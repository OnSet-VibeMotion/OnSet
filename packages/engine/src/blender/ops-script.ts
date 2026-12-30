/**
 * Clean-room deterministic Python compiler for validated BlenderOpBatch JSON.
 * Workflow inspired by sixtysevenlf/dsh-blender-plugin (BSD-3-Clause); no source copied.
 */
import { marshal } from '../gojson';
import {
  type BlenderDenoisePreset,
  type BlenderDevicePreset,
  cyclesDeviceHelperPython,
  parseDenoisePreset,
  parseDevicePreset,
} from './device-presets';
import { type BlenderOpBatch, validateOpBatch } from './ops-contract';

export interface CompileOpScriptOptions {
  mode?: 'standalone' | 'daemon';
  outBlendPath?: string;
  openBlendPath?: string;
  device?: BlenderDevicePreset;
  denoise?: BlenderDenoisePreset;
}

const OpWorkerBody = String.raw`import bmesh
import bpy
import json
import math
import os
import sys
import traceback
from mathutils import Vector

SENTINEL = "ONSET_BLENDER_JSON:"

def _get_obj(name):
    obj = bpy.data.objects.get(name)
    if obj is None:
        raise ValueError("object not found: " + name)
    return obj

def _link_obj(obj):
    bpy.context.scene.collection.objects.link(obj)
    return obj

def _apply_xform(obj, op):
    if "location" in op:
        obj.location = tuple(op["location"])
    if "rotation_deg" in op:
        obj.rotation_euler = tuple(math.radians(v) for v in op["rotation_deg"])
    if "scale" in op:
        obj.scale = tuple(op["scale"])

def _copy_attrs(target, op, spec):
    for key, attr, cast in spec:
        if key in op and hasattr(target, attr):
            setattr(target, attr, cast(op[key]))

def _build_torus(bm, major_r, minor_r, segs, rings):
    verts = []
    for i in range(segs):
        ct, st = math.cos(2.0 * math.pi * i / segs), math.sin(2.0 * math.pi * i / segs)
        verts.append([
            bm.verts.new(((major_r + minor_r * math.cos(2.0 * math.pi * j / rings)) * ct,
                          (major_r + minor_r * math.cos(2.0 * math.pi * j / rings)) * st,
                          minor_r * math.sin(2.0 * math.pi * j / rings)))
            for j in range(rings)
        ])
    for i in range(segs):
        ni = (i + 1) % segs
        for j in range(rings):
            nj = (j + 1) % rings
            bm.faces.new((verts[i][j], verts[ni][j], verts[ni][nj], verts[i][nj]))

def _create_primitive(op):
    prim, size = op["primitive"], float(op.get("size", 2.0))
    radius, depth = float(op.get("radius", size * 0.5)), float(op.get("depth", size))
    segs, rings = int(op.get("segments", 32)), int(op.get("rings", 16))
    bm = bmesh.new()
    try:
        if prim == "cube":
            bmesh.ops.create_cube(bm, size=size)
        elif prim == "plane":
            bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=size * 0.5)
        elif prim == "uv_sphere":
            bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=radius)
        elif prim in ("cylinder", "cone"):
            bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs,
                                  radius1=radius, radius2=(radius if prim == "cylinder" else 0.0), depth=depth)
        elif prim == "torus":
            _build_torus(bm, radius, max(radius * 0.25, 1e-4), segs, rings)
        else:
            raise ValueError("unsupported primitive: " + prim)
        mesh = bpy.data.meshes.new(op["name"])
        bm.to_mesh(mesh)
    finally:
        bm.free()
    obj = _link_obj(bpy.data.objects.new(op["name"], mesh))
    _apply_xform(obj, op)
    return {"name": obj.name, "primitive": prim}

def _set_engine(scene, engine):
    if engine == "BLENDER_EEVEE":
        try:
            scene.render.engine = "BLENDER_EEVEE"
        except TypeError:
            scene.render.engine = "BLENDER_EEVEE_NEXT"
    else:
        scene.render.engine = engine

def _iter_fcurves(action):
    if hasattr(action, "fcurves") and action.fcurves:
        yield from action.fcurves
        return
    for layer in getattr(action, "layers", ()):
        for strip in getattr(layer, "strips", ()):
            for bag in getattr(strip, "channelbags", ()):
                yield from getattr(bag, "fcurves", ())

def _apply_op(op, outputs):
    kind, scene = op["op"], bpy.context.scene
    if kind == "scene.reset":
        bpy.ops.wm.read_factory_settings(use_empty=bool(op.get("clear_default", True)))
        return {"reset": True}
    if kind == "scene.configure":
        if "engine" in op:
            _set_engine(scene, op["engine"])
        if "resolution" in op:
            scene.render.resolution_x, scene.render.resolution_y = int(op["resolution"][0]), int(op["resolution"][1])
            scene.render.resolution_percentage = 100
        if "fps" in op:
            scene.render.fps = int(round(op["fps"]))
            scene.render.fps_base = float(scene.render.fps) / float(op["fps"])
        _copy_attrs(scene, op, (("frame_start", "frame_start", int), ("frame_end", "frame_end", int)))
        if "samples" in op:
            if hasattr(scene, "cycles"):
                scene.cycles.samples = int(op["samples"])
            if hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
                scene.eevee.taa_render_samples = int(op["samples"])
        _copy_attrs(scene.render, op, (("transparent", "film_transparent", bool),))
        if "device" in op or "denoise" in op:
            _onset_configure_cycles_device(op.get("device", "auto"), op.get("denoise", "auto"))
        return {"configured": True}
    if kind == "mesh.primitive":
        return _create_primitive(op)
    if kind == "mesh.shade":
        obj = _get_obj(op["target"])
        if obj.type != "MESH":
            raise ValueError("mesh.shade target must be MESH: " + obj.name)
        smooth = bool(op["smooth"])
        obj.data.polygons.foreach_set("use_smooth", [smooth] * len(obj.data.polygons))
        obj.data.update()
        return {"target": obj.name, "smooth": smooth}
    if kind == "mesh.delete":
        bpy.data.objects.remove(_get_obj(op["target"]), do_unlink=True)
        return {"deleted": op["target"]}
    if kind == "transform.set":
        obj = _get_obj(op["target"])
        _apply_xform(obj, op)
        return {"target": obj.name}
    if kind == "transform.parent":
        child, parent = _get_obj(op["child"]), _get_obj(op["parent"])
        mat = child.matrix_world.copy()
        child.parent = parent
        if bool(op.get("keep_transform", True)):
            child.matrix_parent_inverse = parent.matrix_world.inverted_safe()
            child.matrix_world = mat
        return {"child": child.name, "parent": parent.name}
    if kind == "material.create_pbr":
        mat = bpy.data.materials.get(op["name"]) or bpy.data.materials.new(name=op["name"])
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        if bsdf is None:
            mat.node_tree.nodes.clear()
            bsdf = mat.node_tree.nodes.new(type="ShaderNodeBsdfPrincipled")
            out = mat.node_tree.nodes.new(type="ShaderNodeOutputMaterial")
            mat.node_tree.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
        for key, sock, cast in (("base_color", "Base Color", tuple), ("metallic", "Metallic", float),
                                ("roughness", "Roughness", float), ("ior", "IOR", float),
                                ("emission_strength", "Emission Strength", float)):
            if key in op and sock in bsdf.inputs:
                bsdf.inputs[sock].default_value = cast(op[key])
        if "emission_color" in op:
            em = "Emission Color" if "Emission Color" in bsdf.inputs else ("Emission" if "Emission" in bsdf.inputs else None)
            if em:
                bsdf.inputs[em].default_value = tuple(op["emission_color"])
        return {"material": mat.name}
    if kind == "material.assign":
        obj, mat, slot = _get_obj(op["target"]), bpy.data.materials.get(op["material"]), int(op.get("slot", 0))
        if mat is None:
            raise ValueError("material not found: " + op["material"])
        while len(obj.data.materials) <= slot:
            obj.data.materials.append(None)
        obj.data.materials[slot] = mat
        return {"target": obj.name, "material": mat.name, "slot": slot}
    if kind == "light.create":
        ldata = bpy.data.lights.new(name=op["name"], type=op["light_type"])
        _copy_attrs(ldata, op, (("energy", "energy", float), ("color", "color", tuple), ("size", "size", float), ("size", "shadow_soft_size", float)))
        obj = _link_obj(bpy.data.objects.new(op["name"], ldata))
        _apply_xform(obj, op)
        return {"light": obj.name, "type": op["light_type"]}
    if kind == "camera.create":
        cdata = bpy.data.cameras.new(name=op["name"])
        _copy_attrs(cdata, op, (("lens_mm", "lens", float), ("sensor_width_mm", "sensor_width", float),
                                ("clip_start", "clip_start", float), ("clip_end", "clip_end", float)))
        obj = _link_obj(bpy.data.objects.new(op["name"], cdata))
        _apply_xform(obj, op)
        if "target_point" in op:
            direction = Vector(op["target_point"]) - obj.location
            if direction.length > 1e-6:
                obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        if op.get("set_active", True):
            scene.camera = obj
        return {"camera": obj.name, "active": scene.camera == obj}
    if kind == "modifier.add":
        obj = _get_obj(op["target"])
        mod = obj.modifiers.new(name=op["name"], type=op["modifier_type"])
        _copy_attrs(mod, op, (("width", "width", float), ("segments", "segments", int), ("levels", "levels", int),
                              ("render_levels", "render_levels", int), ("thickness", "thickness", float),
                              ("count", "count", int), ("operation", "operation", str)))
        if "offset" in op and hasattr(mod, "constant_offset_displace"):
            mod.use_constant_offset, mod.use_relative_offset = True, False
            mod.constant_offset_displace = tuple(op["offset"])
        if "axis" in op and hasattr(mod, "use_axis"):
            idx = {"X": 0, "Y": 1, "Z": 2}[op["axis"]]
            mod.use_axis = (idx == 0, idx == 1, idx == 2)
        if "object" in op and hasattr(mod, "object"):
            mod.object = _get_obj(op["object"])
        if op.get("apply", False):
            bpy.ops.object.select_all(action="DESELECT")
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.modifier_apply(modifier=mod.name)
        return {"target": obj.name, "modifier": op["name"]}
    if kind == "rig.create_armature":
        arm_data = bpy.data.armatures.new(op["name"])
        arm_obj = _link_obj(bpy.data.objects.new(op["name"], arm_data))
        _apply_xform(arm_obj, op)
        bpy.ops.object.select_all(action="DESELECT")
        arm_obj.select_set(True)
        bpy.context.view_layer.objects.active = arm_obj
        bpy.ops.object.mode_set(mode="EDIT")
        created = {}
        try:
            for spec in op["bones"]:
                bone = arm_data.edit_bones.new(spec["name"])
                bone.head, bone.tail = tuple(spec["head"]), tuple(spec["tail"])
                created[spec["name"]] = bone
            for spec in op["bones"]:
                if spec.get("parent"):
                    created[spec["name"]].parent = created[spec["parent"]]
                    created[spec["name"]].use_connect = bool(spec.get("connected", False))
        finally:
            bpy.ops.object.mode_set(mode="OBJECT")
        return {"armature": arm_obj.name, "bones": len(op["bones"])}
    if kind == "rig.bind_mesh":
        mesh_obj, arm_obj = _get_obj(op["mesh"]), _get_obj(op["armature"])
        bpy.ops.object.select_all(action="DESELECT")
        mesh_obj.select_set(True)
        arm_obj.select_set(True)
        bpy.context.view_layer.objects.active = arm_obj
        ptype = "ARMATURE_NAME" if op.get("mode") == "EMPTY_GROUPS" else "ARMATURE_AUTO"
        bpy.ops.object.parent_set(type=ptype)
        return {"mesh": mesh_obj.name, "armature": arm_obj.name, "mode": ptype}
    if kind == "animation.keyframe":
        obj, frame, prop = _get_obj(op["target"]), int(op["frame"]), op["property"]
        dp = "rotation_euler" if prop == "rotation_deg" else prop
        setattr(obj, dp, tuple(math.radians(v) for v in op["value"]) if prop == "rotation_deg" else tuple(op["value"]))
        obj.keyframe_insert(data_path=dp, frame=frame)
        if "interpolation" in op and obj.animation_data and obj.animation_data.action:
            for fc in _iter_fcurves(obj.animation_data.action):
                if fc.data_path == dp:
                    for kp in fc.keyframe_points:
                        if int(round(kp.co[0])) == frame:
                            kp.interpolation = op["interpolation"]
        return {"target": obj.name, "frame": frame, "property": prop}
    if kind == "export.glb":
        out_path = os.path.abspath(op["path"])
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        bpy.ops.object.select_all(action="DESELECT")
        names = op.get("objects") or []
        for name in names:
            _get_obj(name).select_set(True)
        bpy.ops.export_scene.gltf(filepath=out_path, export_format="GLB", use_selection=bool(names),
                                  export_yup=True, export_apply=bool(op.get("apply_modifiers", True)))
        outputs.append(out_path)
        return {"exported": out_path}
    if kind == "export.blend":
        out_path = os.path.abspath(op["path"])
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=out_path, check_existing=False)
        outputs.append(out_path)
        return {"exported": out_path}
    raise ValueError("unsupported op: " + str(kind))

def _run_onset_ops(payload):
    if payload.get("open_blend"):
        bpy.ops.wm.open_mainfile(filepath=payload["open_blend"], use_scripts=False)
    steps, outputs = [], []
    for idx, op in enumerate(payload["ops"]):
        try:
            steps.append({"index": idx, "op": op["op"], "detail": _apply_op(op, outputs)})
        except Exception as exc:
            raise RuntimeError(json.dumps({"failed_index": idx, "failed_op": op["op"], "message": str(exc)})) from exc
    if payload.get("device") or payload.get("denoise"):
        _onset_configure_cycles_device(payload.get("device", "auto"), payload.get("denoise", "auto"))
    saved = None
    if payload.get("out_blend"):
        out_blend = os.path.abspath(payload["out_blend"])
        os.makedirs(os.path.dirname(out_blend), exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=out_blend, check_existing=False)
        saved = out_blend
    return {"ok": True, "kind": "blender_ops", "applied": len(steps), "steps": steps, "outputs": outputs, **({"saved": saved} if saved else {})}
`;

export function compileOpBatchScript(batch: BlenderOpBatch, options: CompileOpScriptOptions = {}): string {
  const validated = validateOpBatch(batch);
  const mode = options.mode ?? 'standalone';
  const device = options.device !== undefined ? parseDevicePreset(options.device) : undefined;
  const denoise = options.denoise !== undefined ? parseDenoisePreset(options.denoise) : undefined;
  const payload = {
    version: validated.version,
    ops: validated.ops,
    ...(options.outBlendPath ? { out_blend: options.outBlendPath } : {}),
    ...(mode === 'daemon' && options.openBlendPath ? { open_blend: options.openBlendPath } : {}),
    ...(device !== undefined ? { device } : {}),
    ...(denoise !== undefined ? { denoise } : {}),
  };
  const payloadLiteral = JSON.stringify(marshal(payload, { escapeHTML: false }));
  const trailer =
    mode === 'daemon'
      ? `result = _run_onset_ops(json.loads(${payloadLiteral}))\n`
      : [
          'try:',
          `    _res = _run_onset_ops(json.loads(${payloadLiteral}))`,
          '    print(SENTINEL + json.dumps(_res, sort_keys=True, separators=(",", ":"), allow_nan=False), flush=True)',
          'except Exception as _exc:',
          '    _err = {"ok": False, "kind": "blender_ops", "error": str(_exc)}',
          '    try:',
          '        _p = json.loads(str(_exc))',
          '        if isinstance(_p, dict):',
          '            _err.update({"error": _p.get("message", str(_exc)), "failed_index": _p.get("failed_index"), "failed_op": _p.get("failed_op")})',
          '    except Exception:',
          '        pass',
          '    _err["traceback"] = traceback.format_exc(limit=6)',
          '    print(SENTINEL + json.dumps(_err, sort_keys=True, separators=(",", ":"), allow_nan=False), flush=True)',
          '    sys.exit(1)',
          '',
        ].join('\n');
  return `${OpWorkerBody}\n${cyclesDeviceHelperPython()}\n${trailer}`;
}
