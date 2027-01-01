/**
 * Clean-room read-only Blender Python for a pre-render camera clearance audit.
 * Workflow inspired by MIT ardianryan/explainer-video-rules; no source copied.
 * The runner always launches this script with --disable-autoexec and never saves the .blend.
 */
export function cameraClearanceHint(
  camera: string,
  occluder: string,
  hitDistanceM: number,
  minClearanceM: number,
  frame: number,
): string {
  const pullback = Math.max(0, minClearanceM - hitDistanceM);
  return `Pull ${camera} back ${pullback.toFixed(3)} m along its view axis, or move ${occluder} out of the ${minClearanceM.toFixed(1)} m clearance before frame ${frame}.`;
}

export function cameraRaycastAuditPythonSource(): string {
  return String.raw`import bpy
import json
import sys
from mathutils import Vector

SENTINEL = "ONSET_BLENDER_JSON:"


def emit(payload):
    print(SENTINEL + json.dumps(payload, ensure_ascii=True, sort_keys=True), flush=True)


def argv_after_dd():
    if "--" in sys.argv:
        return sys.argv[sys.argv.index("--") + 1 :]
    return []


def parse_args(argv):
    min_clearance = 2.0
    ignore_raw = ""
    frames_raw = ""
    i = 0
    while i < len(argv):
        token = argv[i]
        if token == "--min-clearance-m" and i + 1 < len(argv):
            min_clearance = float(argv[i + 1])
            i += 2
        elif token == "--ignore-names" and i + 1 < len(argv):
            ignore_raw = argv[i + 1]
            i += 2
        elif token == "--frames" and i + 1 < len(argv):
            frames_raw = argv[i + 1]
            i += 2
        else:
            i += 1
    if not (min_clearance > 0.0):
        raise RuntimeError("min clearance must be positive")
    ignore = {name.strip() for name in ignore_raw.split(",") if name.strip()}
    frames = None
    if frames_raw.strip():
        frames = sorted({int(part.strip()) for part in frames_raw.split(",") if part.strip()})
    return min_clearance, ignore, frames


def cut_frames(scene):
    frames = []
    for marker in scene.timeline_markers:
        if "CUT TO" in marker.name.upper():
            frames.append(int(marker.frame))
    return sorted(set(frames))


def sample_frames(scene, override):
    if override:
        return list(override)
    cuts = cut_frames(scene)
    if cuts:
        return cuts
    start = int(scene.frame_start)
    end = int(scene.frame_end)
    if end < start:
        end = start
    mid = start + (end - start) // 2
    return sorted({start, mid, end})


def activate(scene):
    window = bpy.context.window
    if window is not None and window.scene != scene:
        window.scene = scene


def view_direction(camera, origin):
    direction = camera.matrix_world.to_3x3() @ Vector((0.0, 0.0, -1.0))
    for constraint in camera.constraints:
        target = getattr(constraint, "target", None)
        if constraint.type in {"TRACK_TO", "DAMPED_TRACK", "LOCKED_TRACK"} and target is not None:
            direction = target.matrix_world.translation - origin
            break
    if direction.length <= 1e-8:
        return Vector((0.0, 0.0, -1.0))
    return direction.normalized()


def audit():
    min_clearance, ignore, frame_override = parse_args(argv_after_dd())
    findings = []
    total = 0
    cameras = []
    seen = set()
    for scene in bpy.data.scenes:
        for obj in scene.objects:
            key = (scene.name, obj.name)
            if obj.type == "CAMERA" and key not in seen:
                seen.add(key)
                cameras.append((scene, obj))
    cameras.sort(key=lambda item: (item[0].name, item[1].name))
    for scene, camera in cameras:
        activate(scene)
        for frame in sample_frames(scene, frame_override):
            scene.frame_set(int(frame))
            depsgraph = bpy.context.evaluated_depsgraph_get()
            evaluated = camera.evaluated_get(depsgraph)
            origin = evaluated.matrix_world.translation.copy()
            direction = view_direction(evaluated, origin)
            total += 1
            hit, location, _normal, _index, obj, _matrix = scene.ray_cast(
                depsgraph,
                origin + direction * 0.001,
                direction,
                distance=max(0.0, min_clearance),
            )
            if not hit or obj is None or obj.type != "MESH":
                continue
            if obj.hide_render or obj.name in ignore or obj.name == camera.name:
                continue
            distance = round((location - origin).length, 6)
            if distance >= min_clearance:
                continue
            pullback = max(0.0, min_clearance - distance)
            findings.append(
                {
                    "scene": scene.name,
                    "camera": camera.name,
                    "frame": int(frame),
                    "occluder": obj.name,
                    "hitDistance": distance,
                    "hint": "Pull %s back %.3f m along its view axis, or move %s out of the %.1f m clearance before frame %d."
                    % (camera.name, pullback, obj.name, min_clearance, int(frame)),
                }
            )
    findings.sort(key=lambda item: (item["scene"], item["camera"], item["frame"], item["occluder"]))
    return {
        "ok": True,
        "totalChecked": total,
        "blockedCount": len(findings),
        "findings": findings,
        "minClearanceM": min_clearance,
        "readOnly": True,
    }


try:
    emit(audit())
except Exception as exc:
    emit({"ok": False, "error": str(exc)})
    raise
`;
}
