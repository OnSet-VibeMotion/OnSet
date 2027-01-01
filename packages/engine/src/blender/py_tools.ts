import {
  type BlenderDenoisePreset,
  type BlenderDevicePreset,
  buildCyclesDevicePrologue,
  cyclesDeviceHelperPython,
} from './device-presets';

export const BuiltinBlenderTools = ['env_report', 'export_glb_qa', 'render_batch'] as const;
export type BuiltinBlenderTool = (typeof BuiltinBlenderTools)[number];

export function isBuiltinBlenderTool(value: string): value is BuiltinBlenderTool {
  return (BuiltinBlenderTools as readonly string[]).includes(value);
}

const PythonTools = String.raw`
import argparse
import json
import math
import os
import sys
import time
import traceback

import bpy
from mathutils import Vector

SENTINEL = "ONSET_BLENDER_JSON:"


def emit(record):
    print(SENTINEL + json.dumps(record, sort_keys=True, separators=(",", ":")), flush=True)


def selected_objects(names):
    objects = list(bpy.context.scene.objects)
    if names:
        by_name = {obj.name: obj for obj in objects}
        missing = [name for name in names if name not in by_name]
        if missing:
            raise ValueError("objects not found: " + ", ".join(missing))
        objects = [by_name[name] for name in names]
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    if objects:
        bpy.context.view_layer.objects.active = objects[0]
    return objects


def mesh_stats(objects):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    triangles = 0
    uv_layers = set()
    materials = set()
    points = []
    mesh_count = 0
    for obj in objects:
        if obj.type != "MESH":
            continue
        mesh_count += 1
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        mesh.calc_loop_triangles()
        triangles += len(mesh.loop_triangles)
        uv_layers.update(layer.name for layer in mesh.uv_layers)
        materials.update(slot.material.name for slot in obj.material_slots if slot.material)
        points.extend(obj.matrix_world @ Vector(corner) for corner in obj.bound_box)
        evaluated.to_mesh_clear()
    bounds = None
    if points:
        bounds = {
            "min": [min(point[i] for point in points) for i in range(3)],
            "max": [max(point[i] for point in points) for i in range(3)],
        }
    return {
        "mesh_count": mesh_count,
        "triangle_count": triangles,
        "uv_layers": sorted(uv_layers),
        "materials": sorted(materials),
        "bounds": bounds,
        "has_uvs": bool(uv_layers),
        "has_materials": bool(materials),
    }


def env_report(argv):
    parser = argparse.ArgumentParser(prog="env_report")
    parser.parse_args(argv)
    report = {
        "ok": True,
        "tool": "env_report",
        "blender_version": bpy.app.version_string,
        "blender_version_tuple": list(bpy.app.version),
        "cycles_devices": [],
        "cycles_backend": None,
    }
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.refresh_devices()
        report["cycles_backend"] = prefs.compute_device_type
        report["cycles_devices"] = [{"name": d.name, "type": d.type, "id": d.id} for d in prefs.devices]
    except Exception as exc:
        report["cycles_warning"] = str(exc)
    return report


def export_glb_qa(argv):
    parser = argparse.ArgumentParser(prog="export_glb_qa")
    parser.add_argument("--out", required=True)
    parser.add_argument("--objects", nargs="*", default=[])
    parser.add_argument("--max-triangles", type=int, default=0)
    args = parser.parse_args(argv)
    output = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(output), exist_ok=True)
    selected_objects(args.objects)
    bpy.ops.export_scene.gltf(
        filepath=output,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
    )
    # Re-import into an empty scene: QA describes the delivered GLB, not source-scene assumptions.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=output)
    report = mesh_stats(list(bpy.context.scene.objects))
    missing_textures = []
    for image in bpy.data.images:
        if image.source == "FILE" and not image.packed_file:
            filename = bpy.path.abspath(image.filepath)
            if filename and not os.path.isfile(filename):
                missing_textures.append(image.filepath)
    issues = []
    warnings = []
    if report["triangle_count"] <= 0:
        issues.append("GLB contains no triangles")
    if not report["bounds"] or not all(math.isfinite(v) for side in report["bounds"].values() for v in side):
        issues.append("GLB bounds are missing or non-finite")
    if not report["has_uvs"]:
        warnings.append("GLB has no UV layers")
    if missing_textures:
        issues.append("missing textures: " + ", ".join(sorted(missing_textures)))
    if args.max_triangles and report["triangle_count"] > args.max_triangles:
        issues.append("triangle budget exceeded: %d > %d" % (report["triangle_count"], args.max_triangles))
    report.update({
        "ok": True,
        "tool": "export_glb_qa",
        "out": output,
        "missing_textures": sorted(missing_textures),
        "issues": issues,
        "warnings": warnings,
        "pass": not issues,
    })
    return report


def frame_numbers(spec):
    frames = set()
    for part in spec.split(","):
        fields = part.strip().split("-")
        start = int(fields[0])
        end = start
        step = 1
        if len(fields) == 2:
            tail = fields[1].split(":")
            end = int(tail[0])
            if len(tail) == 2:
                step = int(tail[1])
        elif len(fields) != 1:
            raise ValueError("invalid frame range: " + part)
        if start < 1 or end < start or step < 1:
            raise ValueError("invalid frame range: " + part)
        frames.update(range(start, end + 1, step))
    return sorted(frames)


def apply_safe_area(camera, area):
    if not area:
        return
    values = [float(value) for value in area.split(",")]
    if len(values) != 4 or any(value < 0 or value >= 0.5 for value in values):
        raise ValueError("safe area requires left,right,top,bottom fractions below 0.5")
    left, right, top, bottom = values
    if left + right >= 0.9 or top + bottom >= 0.9:
        raise ValueError("safe area leaves no usable canvas")
    # Positive lens shift moves the viewed frame, hence the subject, the opposite way.
    camera.data.shift_x += (right - left) * 0.5
    camera.data.shift_y += (top - bottom) * 0.5


def render_batch(argv):
    parser = argparse.ArgumentParser(prog="render_batch")
    parser.add_argument("--out", required=True)
    parser.add_argument("--engine", choices=["CYCLES", "BLENDER_EEVEE", "BLENDER_WORKBENCH"], default="CYCLES")
    parser.add_argument("--preset", choices=["preview", "final", "product"], default="final")
    parser.add_argument("--samples", type=int, default=0)
    parser.add_argument("--res", nargs=2, type=int, required=True, metavar=("W", "H"))
    parser.add_argument("--frames", default="1")
    parser.add_argument("--transparent", action="store_true")
    parser.add_argument("--safe-area", default="")
    parser.add_argument("--device", choices=["auto", "optix", "cuda", "metal", "cpu"], default="auto")
    parser.add_argument("--denoise", choices=["auto", "optix", "oidn", "off"], default="auto")
    parser.add_argument("--vram-profile", choices=["auto", "8gb", "16gb"], default="auto")
    args = parser.parse_args(argv)
    scene = bpy.context.scene
    if not scene.camera:
        raise ValueError("render requires an active scene camera")
    scene.render.engine = args.engine
    scene.render.resolution_x, scene.render.resolution_y = args.res
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA" if args.transparent else "RGB"
    scene.render.film_transparent = args.transparent
    samples = args.samples or {"preview": 16, "final": 128, "product": 192}[args.preset]
    if samples < 1:
        raise ValueError("samples must be positive")
    cycles_device = None
    vram_profile = None
    if args.engine == "CYCLES":
        scene.cycles.samples = samples
        cycles_device = _onset_configure_cycles_device(args.device, args.denoise)
        vram_profile = _onset_apply_vram_profile(args.vram_profile)
    elif hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
        scene.eevee.taa_render_samples = samples
    apply_safe_area(scene.camera, args.safe_area)
    output_dir = os.path.abspath(args.out)
    os.makedirs(output_dir, exist_ok=True)
    outputs = []
    started = time.perf_counter()
    for number in frame_numbers(args.frames):
        scene.frame_set(number)
        filename = os.path.join(output_dir, "frame-%06d.png" % number)
        scene.render.filepath = filename
        frame_started = time.perf_counter()
        bpy.ops.render.render(write_still=True)
        elapsed = time.perf_counter() - frame_started
        outputs.append({"frame": number, "path": filename, "sec_per_image": elapsed})
    report = {
        "ok": True,
        "tool": "render_batch",
        "engine": args.engine,
        "preset": args.preset,
        "samples": samples,
        "resolution": list(args.res),
        "transparent": args.transparent,
        "outputs": outputs,
        "frame_numbers": [item["frame"] for item in outputs],
        "elapsed_seconds": time.perf_counter() - started,
    }
    if cycles_device is not None:
        report["cycles_device"] = cycles_device
    if vram_profile is not None:
        report["vram_profile"] = vram_profile
    return report


TOOLS = {"env_report": env_report, "export_glb_qa": export_glb_qa, "render_batch": render_batch}


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(prog="onset-blender")
    parser.add_argument("--tool", choices=sorted(TOOLS), required=True)
    parser.add_argument("--empty", action="store_true")
    parser.add_argument("--save", default="")
    parser.add_argument("--device", default="")
    parser.add_argument("--denoise", default="")
    args, rest = parser.parse_known_args(argv)
    if args.empty:
        bpy.ops.wm.read_factory_settings(use_empty=True)
    if args.tool == "render_batch":
        if args.device and not any(a == "--device" or a.startswith("--device=") for a in rest):
            rest = ["--device", args.device] + rest
        if args.denoise and not any(a == "--denoise" or a.startswith("--denoise=") for a in rest):
            rest = ["--denoise", args.denoise] + rest
    elif args.device or args.denoise:
        _onset_configure_cycles_device(args.device or "auto", args.denoise or "auto")
    result = TOOLS[args.tool](rest)
    if args.save:
        saved = os.path.abspath(args.save)
        os.makedirs(os.path.dirname(saved), exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=saved)
        result["saved"] = saved
    emit(result)


try:
    main()
except Exception as exc:
    emit({"ok": False, "error": str(exc), "traceback": traceback.format_exc()})
    sys.exit(1)
`;

export function builtinPythonSource(): string {
  return `${cyclesDeviceHelperPython()}\n${PythonTools.trim()}\n`;
}

export function userPythonSource(
  script: string,
  save?: string,
  empty = false,
  preset?: { device?: BlenderDevicePreset; denoise?: BlenderDenoisePreset },
): string {
  const devicePrologue =
    preset?.device || preset?.denoise
      ? buildCyclesDevicePrologue({ device: preset.device ?? 'auto', denoise: preset.denoise ?? 'auto' })
      : '';
  const source = `import runpy\nimport bpy\nimport json\n${empty ? 'bpy.ops.wm.read_factory_settings(use_empty=True)\n' : ''}${devicePrologue}runpy.run_path(${JSON.stringify(script)}, run_name="__main__")\n`;
  if (!save) return source;
  return `${source}saved = ${JSON.stringify(save)}\nbpy.ops.wm.save_as_mainfile(filepath=saved)\nprint("ONSET_BLENDER_JSON:" + json.dumps({"ok": True, "saved": saved}), flush=True)\n`;
}
