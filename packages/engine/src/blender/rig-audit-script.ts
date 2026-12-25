/** Deterministic, in-memory-only Blender inspection. No add-on or network is required. */
export const RigAuditChecklist = [
  'armatures_and_bones',
  'constraints_and_drivers',
  'deformation_weights',
  'shape_keys_and_actions',
  'deterministic_pose_probes',
  'pose_restoration',
] as const;

export function rigAuditPythonSource(): string {
  return String.raw`import json
import math
import bpy
from mathutils import Quaternion

SENTINEL = "ONSET_BLENDER_JSON:"


def finite_matrix(matrix):
    return all(math.isfinite(value) for row in matrix for value in row)


def matrix_delta(a, b):
    deltas = [abs(a[i][j] - b[i][j]) for i in range(4) for j in range(4)]
    return max(deltas) if all(math.isfinite(value) for value in deltas) else math.nan


def round_float(value, digits):
    number = float(value)
    return round(number, digits) if math.isfinite(number) else None


def round_vec(values):
    return [round_float(value, 6) for value in values]


POSE_CHANNELS = ("location", "rotation_euler", "rotation_quaternion", "rotation_axis_angle", "scale")


def save_pose_channels(pose_bone):
    saved = {name: getattr(pose_bone, name).copy() for name in POSE_CHANNELS}
    saved["rotation_mode"] = pose_bone.rotation_mode
    saved["matrix_basis"] = pose_bone.matrix_basis.copy()
    return saved


def restore_pose_channels(pose_bone, saved):
    pose_bone.rotation_mode = saved["rotation_mode"]
    for name in POSE_CHANNELS:
        setattr(pose_bone, name, saved[name])


def pose_restored(pose_bone, saved):
    channels_match = all(
        abs(current - original) < 0.000001
        for name in POSE_CHANNELS
        for current, original in zip(getattr(pose_bone, name), saved[name])
    )
    return (
        pose_bone.rotation_mode == saved["rotation_mode"] and channels_match
        and matrix_delta(pose_bone.matrix_basis, saved["matrix_basis"]) < 0.000001
    )


def probe_rotation(pose_bone):
    if pose_bone.rotation_mode == "QUATERNION":
        pose_bone.rotation_quaternion = Quaternion((1, 0, 0), 0.01) @ pose_bone.rotation_quaternion
    elif pose_bone.rotation_mode == "AXIS_ANGLE":
        axis_angle = pose_bone.rotation_axis_angle.copy()
        axis_angle[0] += 0.01
        pose_bone.rotation_axis_angle = axis_angle
    else:
        pose_bone.rotation_euler.x += 0.01


armatures = sorted((obj for obj in bpy.context.scene.objects if obj.type == "ARMATURE"), key=lambda obj: obj.name)
report = []
for obj in armatures:
    bones = []
    for bone in sorted(obj.data.bones, key=lambda item: item.name):
        bones.append({
            "name": bone.name,
            "parent": bone.parent.name if bone.parent else None,
            "head": round_vec(bone.head_local),
            "tail": round_vec(bone.tail_local),
            "deform": bool(bone.use_deform),
            "connected": bool(bone.use_connect),
        })
    constraints = []
    for pose_bone in sorted(obj.pose.bones, key=lambda item: item.name):
        for constraint in sorted(pose_bone.constraints, key=lambda item: item.name):
            constraints.append({
                "bone": pose_bone.name,
                "name": constraint.name,
                "type": constraint.type,
                "enabled": not constraint.mute,
                "influence": round_float(constraint.influence, 6),
            })
    drivers = []
    animation = obj.animation_data
    if animation:
        for curve in sorted(animation.drivers, key=lambda item: (item.data_path, item.array_index)):
            drivers.append({
                "path": curve.data_path,
                "index": curve.array_index,
                "valid": bool(curve.driver.is_valid),
                "expression": curve.driver.expression,
                "variables": sorted(variable.name for variable in curve.driver.variables),
            })
    meshes = sorted(
        (child for child in bpy.context.scene.objects
         if child.type == "MESH" and any(mod.type == "ARMATURE" and mod.object == obj for mod in child.modifiers)),
        key=lambda child: child.name,
    )
    deformation = []
    known = {bone.name for bone in obj.data.bones}
    deform_bones = {bone.name for bone in obj.data.bones if bone.use_deform}
    for mesh in meshes:
        used = {group.index for vertex in mesh.data.vertices for group in vertex.groups if group.weight > 0.000001}
        missing = sorted({group.name for group in mesh.vertex_groups if group.index in used and group.name not in known})
        deform_groups = {group.index for group in mesh.vertex_groups if group.name in deform_bones}
        unweighted = sum(
            1 for vertex in mesh.data.vertices
            if sum(group.weight for group in vertex.groups if group.index in deform_groups) < 0.000001
        )
        deformation.append({
            "mesh": mesh.name,
            "vertices": len(mesh.data.vertices),
            "groups": len(mesh.vertex_groups),
            "missing_bones": missing,
            "unweighted_vertices": unweighted,
        })
    shape_keys = []
    actions = []
    for mesh in meshes:
        if mesh.data.shape_keys:
            shape_keys.append({
                "mesh": mesh.name,
                "keys": sorted(key.name for key in mesh.data.shape_keys.key_blocks),
            })
    for action in bpy.data.actions:
        users = []
        for candidate in [obj, *meshes]:
            if candidate.animation_data and candidate.animation_data.action == action:
                users.append(candidate.name)
        if users:
            actions.append({"name": action.name, "users": sorted(users), "frame_range": round_vec(action.frame_range)})

    probes = []
    original_frame = bpy.context.scene.frame_current
    original_subframe = bpy.context.scene.frame_subframe
    saved = {}
    issues = []
    try:
        for pose_bone in obj.pose.bones:
            saved[pose_bone.name] = save_pose_channels(pose_bone)
        for pose_bone in sorted(obj.pose.bones, key=lambda item: item.name):
            before = pose_bone.matrix.copy()
            if not finite_matrix(before):
                issues.append("non_finite_rest_matrix:" + pose_bone.name)
                continue
            probe_rotation(pose_bone)
            bpy.context.view_layer.update()
            after = pose_bone.matrix.copy()
            delta = matrix_delta(before, after)
            probes.append({"bone": pose_bone.name, "matrix_delta": round_float(delta, 8), "finite": finite_matrix(after)})
            if not finite_matrix(after):
                issues.append("non_finite_probe_matrix:" + pose_bone.name)
            restore_pose_channels(pose_bone, saved[pose_bone.name])
            bpy.context.view_layer.update()
        bpy.context.scene.frame_set(original_frame, subframe=original_subframe)
        bpy.context.view_layer.update()
    finally:
        for pose_bone in obj.pose.bones:
            restore_pose_channels(pose_bone, saved[pose_bone.name])
        bpy.context.scene.frame_set(original_frame, subframe=original_subframe)
        bpy.context.view_layer.update()
    report.append({
        "name": obj.name,
        "bones": bones,
        "constraints": constraints,
        "drivers": drivers,
        "deformation": deformation,
        "shape_keys": shape_keys,
        "actions": actions,
        "probes": probes,
        "issues": issues,
        "restored": all(pose_restored(pose, saved[pose.name]) for pose in obj.pose.bones),
    })

print(SENTINEL + json.dumps({
    "ok": True,
    "kind": "rig_audit",
    "blend": bpy.data.filepath,
    "armatures": report,
    "read_only": True,
    "saved": False,
}, sort_keys=True, separators=(",", ":"), allow_nan=False), flush=True)
`;
}
