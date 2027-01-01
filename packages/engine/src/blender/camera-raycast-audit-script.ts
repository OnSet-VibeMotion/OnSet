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
import math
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


def _sub(left, right):
    return (left[0] - right[0], left[1] - right[1], left[2] - right[2])


def _length(vector):
    return math.sqrt(vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2])


def _add_scaled(point, direction, scale):
    return (
        point[0] + direction[0] * scale,
        point[1] + direction[1] * scale,
        point[2] + direction[2] * scale,
    )


def blocking_hit(ray_cast, origin, direction, min_clearance, ignore, camera_name):
    cursor = _add_scaled(origin, direction, 0.001)
    for _step in range(64):
        traveled = _length(_sub(cursor, origin))
        remaining = min_clearance - traveled
        if remaining <= 1e-5:
            return None
        hit, location, obj = ray_cast(cursor, direction, remaining)
        if not hit or obj is None:
            return None
        distance = _length(_sub(location, origin))
        skip = (
            getattr(obj, "type", "") != "MESH"
            or bool(getattr(obj, "hide_render", False))
            or obj.name in ignore
            or obj.name == camera_name
        )
        if skip:
            advanced = _add_scaled(location, direction, 0.001)
            if _length(_sub(advanced, origin)) <= traveled + 1e-6:
                advanced = _add_scaled(advanced, direction, 0.001)
            cursor = advanced
            continue
        if distance >= min_clearance:
            return None
        return obj, round(distance, 6)
    return None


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
            origin_tuple = (origin.x, origin.y, origin.z)
            direction_tuple = (direction.x, direction.y, direction.z)

            def ray_cast(cursor, ray_direction, distance):
                hit, location, _normal, _index, obj, _matrix = scene.ray_cast(
                    depsgraph,
                    Vector(cursor),
                    Vector(ray_direction),
                    distance=max(0.0, distance),
                )
                if not hit or location is None:
                    return False, (0.0, 0.0, 0.0), None
                return True, (location.x, location.y, location.z), obj

            found = blocking_hit(ray_cast, origin_tuple, direction_tuple, min_clearance, ignore, camera.name)
            if found is None:
                continue
            obj, distance = found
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
