/**
 * Deterministic headless Cycles bake for separated daylight and electric lightmaps.
 * Clean-room approach inspired by MIT/Apache-2.0 Leonxlnx/this-house-doesnt-exist and
 * google/three-live; no upstream source is copied. The runner uses --disable-autoexec
 * and this script never saves the .blend.
 */
export const DualLightmapSnippetFile = 'three-lightmap-snippet.js';
export const DualLightmapScriptFile = 'dual-lightmap-bake.py';
export const DualLightmapManifestFile = 'lightmaps.json';
export const DualLightmapUvSuffix = '__onset-lightmap-uv.json';

/** Insert the electric lightmap at the indirect-light site shipped by Three.js r187. */
export function injectDualLightmapFragment(fragmentShader: string): string {
  let source = String(fragmentShader);
  const uniformAnchor = '#include <lightmap_pars_fragment>';
  if (source.includes(uniformAnchor)) {
    source = source.replace(
      uniformAnchor,
      `${uniformAnchor}\nuniform sampler2D lightMapElectricMap;\nuniform float lightMapElectricIntensity;`,
    );
  }
  const mapsAnchor = '#include <lights_fragment_maps>';
  const electric = [
    '#if defined( RE_IndirectDiffuse )',
    '#ifdef USE_LIGHTMAP',
    '\tvec4 onsetElectricTexel = texture2D(lightMapElectricMap, vLightMapUv);',
    '\tirradiance += onsetElectricTexel.rgb * lightMapElectricIntensity;',
    '#endif',
    '#endif',
  ].join('\n');
  if (source.includes(mapsAnchor)) {
    source = source.replace(mapsAnchor, `${mapsAnchor}\n${electric}`);
  }
  const basicAnchor = 'reflectedLight.indirectDiffuse += lightMapTexel.rgb * lightMapIntensity * RECIPROCAL_PI;';
  if (source.includes(basicAnchor)) {
    source = source.replace(
      basicAnchor,
      `${basicAnchor}\n\tvec4 onsetElectricTexel = texture2D(lightMapElectricMap, vLightMapUv);\n\treflectedLight.indirectDiffuse += onsetElectricTexel.rgb * lightMapElectricIntensity * RECIPROCAL_PI;`,
    );
  }
  return source;
}

export function dualLightmapThreeSnippet(): string {
  return `/**
 * Mix a Cycles daylight lightmap with a switchable electric lightmap.
 * daylight feeds material.lightMap. electric is added at the built-in
 * lights_fragment_maps indirect term (Three.js r187 has no lightmap_fragment chunk).
 * Apply the exported OnsetLightmap UV JSON to channel 1 before rendering.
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
    shader.fragmentShader = injectDualLightmapFragment(shader.fragmentShader);
  };
  return material;
}
${injectDualLightmapFragment.toString()}
`;
}

export function dualLightmapPythonSource(): string {
  return String.raw`import bpy
import json
import os
import sys

SENTINEL = "ONSET_BLENDER_JSON:"
UV_NAME = "OnsetLightmap"
UV_SUFFIX = "__onset-lightmap-uv.json"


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


def unique_stems(names):
    used = {}
    stems = {}
    for name in sorted(names):
        base = safe_name(name)
        stem = base
        n = 2
        while stem in used:
            stem = "%s__%d" % (base, n)
            n += 1
        used[stem] = name
        stems[name] = stem
    return stems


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


def materials_for_bake(obj):
    materials = []
    if len(obj.material_slots) == 0:
        material = bpy.data.materials.new(name="OnsetLightmapBake")
        obj.data.materials.append(material)
        materials.append(material)
    else:
        for slot in obj.material_slots:
            material = slot.material
            if material is None:
                material = bpy.data.materials.new(name="OnsetLightmapBake")
                slot.material = material
            if material not in materials:
                materials.append(material)
    for material in materials:
        material.use_nodes = True
    return materials


def assign_target_image(materials, image):
    for material in materials:
        tree = material.node_tree
        node = tree.nodes.new("ShaderNodeTexImage")
        for other in tree.nodes:
            other.select = False
        node.image = image
        node.select = True
        tree.nodes.active = node


def ensure_uv(obj):
    mesh = obj.data
    created = mesh.uv_layers.get(UV_NAME) is None
    if created:
        mesh.uv_layers.new(name=UV_NAME)
    layer = mesh.uv_layers[UV_NAME]
    mesh.uv_layers.active = layer
    if hasattr(layer, "active_render"):
        layer.active_render = True
    if not created:
        return
    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    try:
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(angle_limit=1.15192, island_margin=0.02)
    finally:
        if bpy.context.object is not None and bpy.context.object.mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")


def export_uv(obj, out_dir, stem):
    mesh = obj.data
    layer = mesh.uv_layers.get(UV_NAME)
    if layer is None:
        raise RuntimeError("missing %s UV on %s" % (UV_NAME, obj.name))
    loops = []
    for loop in mesh.loops:
        uv = layer.data[loop.index].uv
        loops.append([round(float(uv.x), 6), round(float(uv.y), 6)])
    filename = stem + UV_SUFFIX
    payload = {"mesh": obj.name, "uvLayer": UV_NAME, "channel": 1, "loops": loops}
    with open(os.path.join(out_dir, filename), "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=True, sort_keys=True, separators=(",", ":"))
    return filename


def configure_bake(scene):
    bake = getattr(getattr(scene, "render", None), "bake", None)
    if bake is None:
        return
    if hasattr(bake, "use_selected_to_active"):
        bake.use_selected_to_active = False
    if hasattr(bake, "target"):
        bake.target = "IMAGE_TEXTURES"
    if hasattr(bake, "save_mode"):
        bake.save_mode = "INTERNAL"


def bake_mesh(obj, image_name, filepath, resolution, margin):
    image = bpy.data.images.new(image_name, width=resolution, height=resolution, alpha=False, float_buffer=False)
    image.colorspace_settings.name = "Non-Color"
    materials = materials_for_bake(obj)
    assign_target_image(materials, image)
    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(
        type="DIFFUSE",
        pass_filter={"DIRECT", "INDIRECT"},
        margin=margin,
        use_clear=True,
        use_selected_to_active=False,
        target="IMAGE_TEXTURES",
        save_mode="INTERNAL",
    )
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
    configure_bake(scene)
    daylight, electric, saved, world_saved = snapshot_lights(scene)
    meshes = sorted((obj for obj in scene.objects if obj.type == "MESH"), key=lambda obj: obj.name)
    stems = unique_stems([obj.name for obj in meshes])
    baked = []
    try:
        for obj in meshes:
            stem = stems[obj.name]
            ensure_uv(obj)
            entry = {"mesh": obj.name, "uv": export_uv(obj, out, stem)}
            for role in ("daylight", "electric"):
                apply_pass(daylight, electric, world_saved, saved, role)
                filename = "%s__%s.png" % (stem, role)
                entry[role] = bake_mesh(
                    obj,
                    "%s_%s" % (stem, role),
                    os.path.join(out, filename),
                    resolution,
                    margin,
                )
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
