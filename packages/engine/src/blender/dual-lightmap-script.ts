/**
 * Deterministic headless Cycles bake for separated daylight and electric lightmaps.
 * Clean-room approach inspired by MIT/Apache-2.0 Leonxlnx/this-house-doesnt-exist and
 * google/three-live; no upstream source is copied. The runner uses --disable-autoexec
 * and this script never saves the .blend.
 */
export const DualLightmapSnippetFile = 'three-lightmap-snippet.js';
export const DualLightmapScriptFile = 'dual-lightmap-bake.py';
export const DualLightmapManifestFile = 'lightmaps.json';

export function dualLightmapThreeSnippet(): string {
  return `/**
 * Mix a Cycles daylight lightmap with a switchable electric lightmap.
 * Put OnsetLightmap on the second UV channel. daylight feeds material.lightMap;
 * electric feeds material.userData.lightMapElectric and a small onBeforeCompile add.
 */
export function applyDualLightmaps(material, daylight, electric, daylightIntensity, electricIntensity) {
  const dayScale = daylightIntensity == null ? 1 : daylightIntensity;
  const electricScale = electricIntensity == null ? 1 : electricIntensity;
  daylight.channel = 1;
  if (daylight.colorSpace !== undefined && typeof THREE !== "undefined") {
    daylight.colorSpace = THREE.LinearSRGBColorSpace;
  }
  material.lightMap = daylight;
  material.lightMapIntensity = dayScale;
  material.userData.lightMapElectric = electric;
  material.userData.lightMapElectricIntensity = electricScale;
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = function onBeforeCompile(shader, renderer) {
    if (previous) previous(shader, renderer);
    shader.uniforms.lightMapElectricMap = { value: electric };
    shader.uniforms.lightMapElectricIntensity = { value: electricScale };
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <lightmap_pars_fragment>",
        "#include <lightmap_pars_fragment>\\nuniform sampler2D lightMapElectricMap;\\nuniform float lightMapElectricIntensity;"
      )
      .replace(
        "#include <lightmap_fragment>",
        "#include <lightmap_fragment>\\n#ifdef USE_LIGHTMAP\\n  vec4 onsetElectricTexel = texture2D(lightMapElectricMap, vLightMapUv);\\n  reflectedLight.indirectDiffuse += PI * onsetElectricTexel.rgb * lightMapElectricIntensity;\\n#endif"
      );
  };
  return material;
}
`;
}

export function dualLightmapPythonSource(): string {
  return String.raw`import bpy
import json
import os
import sys

SENTINEL = "ONSET_BLENDER_JSON:"
UV_NAME = "OnsetLightmap"


def emit(payload):
    print(SENTINEL + json.dumps(payload, ensure_ascii=True, sort_keys=True), flush=True)


def argv_after_dd():
    if "--" in sys.argv:
        return sys.argv[sys.argv.index("--") + 1 :]
    return []


def parse_args(argv):
    out = None
    resolution = 1024
    margin = 4
    i = 0
    while i < len(argv):
        token = argv[i]
        if token == "--out" and i + 1 < len(argv):
            out = argv[i + 1]
            i += 2
        elif token == "--resolution" and i + 1 < len(argv):
            resolution = int(argv[i + 1])
            i += 2
        elif token == "--margin" and i + 1 < len(argv):
            margin = int(argv[i + 1])
            i += 2
        else:
            i += 1
    if not out:
        raise RuntimeError("missing --out")
    return os.path.abspath(out), resolution, margin


def light_role(obj):
    name = obj.name.lower()
    if any(token in name for token in ("electric", "lamp", "practical", "bulb", "emissive")):
        return "electric"
    if any(token in name for token in ("day", "sun", "sky", "hdri", "window")):
        return "daylight"
    kind = getattr(obj.data, "type", "")
    if kind == "SUN":
        return "daylight"
    if kind in {"POINT", "SPOT", "AREA"}:
        return "electric"
    return "daylight"


def safe_name(name):
    cleaned = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in name).strip("_")
    return cleaned or "mesh"


def snapshot_lights(scene):
    daylight = []
    electric = []
    saved = []
    for obj in scene.objects:
        if obj.type != "LIGHT":
            continue
        role = light_role(obj)
        (daylight if role == "daylight" else electric).append(obj)
        saved.append((obj, obj.hide_render, float(obj.data.energy)))
    world_saved = []
    world = scene.world
    if world is not None and world.use_nodes and world.node_tree:
        for node in world.node_tree.nodes:
            if node.type != "BACKGROUND":
                continue
            socket = node.inputs.get("Strength")
            if socket is not None:
                world_saved.append((socket, socket.default_value))
    return daylight, electric, saved, world_saved


def apply_pass(daylight, electric, world_saved, saved, role):
    energies = {obj: energy for obj, _hidden, energy in saved}
    for obj in daylight:
        active = role == "daylight"
        obj.hide_render = not active
        obj.data.energy = energies[obj] if active else 0.0
    for obj in electric:
        active = role == "electric"
        obj.hide_render = not active
        obj.data.energy = energies[obj] if active else 0.0
    for socket, original in world_saved:
        socket.default_value = original if role == "daylight" else 0.0


def restore(saved, world_saved):
    for obj, hidden, energy in saved:
        obj.hide_render = hidden
        obj.data.energy = energy
    for socket, original in world_saved:
        socket.default_value = original


def prepare_material(obj):
    if obj.material_slots and obj.material_slots[0].material:
        material = obj.material_slots[0].material
    else:
        material = bpy.data.materials.new(name="OnsetLightmapBake")
        if obj.material_slots:
            obj.material_slots[0].material = material
        else:
            obj.data.materials.append(material)
    material.use_nodes = True
    return material


def ensure_uv(obj):
    mesh = obj.data
    created = mesh.uv_layers.get(UV_NAME) is None
    if created:
        mesh.uv_layers.new(name=UV_NAME)
    mesh.uv_layers.active = mesh.uv_layers[UV_NAME]
    if not created:
        return
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.uv.smart_project(angle_limit=1.15192, island_margin=0.02)


def bake_mesh(obj, image_name, filepath, resolution, margin):
    image = bpy.data.images.new(image_name, width=resolution, height=resolution, alpha=False, float_buffer=False)
    image.colorspace_settings.name = "Non-Color"
    material = prepare_material(obj)
    ensure_uv(obj)
    node = material.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    node.select = True
    material.node_tree.nodes.active = node
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, margin=margin, use_clear=True)
    image.filepath_raw = filepath
    image.file_format = "PNG"
    image.save()
    return os.path.basename(filepath)


def bake():
    out, resolution, margin = parse_args(argv_after_dd())
    os.makedirs(out, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    if hasattr(scene, "cycles"):
        scene.cycles.samples = 32
    daylight, electric, saved, world_saved = snapshot_lights(scene)
    meshes = sorted((obj for obj in scene.objects if obj.type == "MESH"), key=lambda obj: obj.name)
    baked = []
    try:
        for obj in meshes:
            entry = {"mesh": obj.name}
            for role in ("daylight", "electric"):
                apply_pass(daylight, electric, world_saved, saved, role)
                filename = "%s__%s.png" % (safe_name(obj.name), role)
                entry[role] = bake_mesh(obj, "%s_%s" % (safe_name(obj.name), role), os.path.join(out, filename), resolution, margin)
            baked.append(entry)
    finally:
        restore(saved, world_saved)
    return {
        "ok": True,
        "readOnly": True,
        "resolution": resolution,
        "margin": margin,
        "daylightLights": sorted(obj.name for obj in daylight),
        "electricLights": sorted(obj.name for obj in electric),
        "baked": baked,
    }


try:
    emit(bake())
except Exception as exc:
    emit({"ok": False, "error": str(exc)})
    raise
`;
}
