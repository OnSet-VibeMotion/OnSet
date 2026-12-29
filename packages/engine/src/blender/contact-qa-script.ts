/**
 * Clean-room read-only Blender Python script for thin-wall multi-contact gap/overlap QA.
 * Workflow inspired by sixtysevenlf/dsh-blender-plugin (BSD-3-Clause); no source copied.
 */
export function contactQaPythonSource(): string {
  return String.raw`import bmesh
import bpy
import hashlib
import json
import math
import sys
from mathutils import Vector
from mathutils.bvhtree import BVHTree

SENTINEL = "ONSET_BLENDER_JSON:"
MAX_SAMPLES = 4096


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fp:
        for block in iter(lambda: fp.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def parse_args(argv):
    spec_path = None
    i = 0
    while i < len(argv):
        if argv[i] == "--spec" and i + 1 < len(argv):
            spec_path = argv[i + 1]
            i += 2
        else:
            i += 1
    if not spec_path:
        raise RuntimeError("Missing --spec argument")
    return spec_path


def build_world_mesh(obj, depsgraph, scale_mm):
    eval_obj = obj.evaluated_get(depsgraph)
    mesh = eval_obj.to_mesh()
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        bm.transform(obj.matrix_world)
        for v in bm.verts:
            v.co *= scale_mm
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        bm.verts.ensure_lookup_table()
        bm.faces.ensure_lookup_table()
        bm.normal_update()
        bvh = BVHTree.FromBMesh(bm, epsilon=0.0)
        verts = [v.co.copy() for v in bm.verts]
        faces = [(f.calc_center_median(), f.normal.copy()) for f in bm.faces if f.normal.length > 1e-8]
        return bvh, verts, faces
    finally:
        bm.free()
        eval_obj.to_mesh_clear()


def stride_pick(items, limit=MAX_SAMPLES):
    if len(items) <= limit:
        return items
    step = max(len(items) // limit, 1)
    return items[::step][:limit]


def point_inside(bvh, point, normal):
    hits = 0
    direction = Vector((1.0, 0.0, 0.0))
    origin = point + direction * 1e-4
    for _ in range(32):
        hit = bvh.ray_cast(origin, direction)
        if hit[0] is None:
            break
        hits += 1
        origin = hit[0] + direction * 1e-4
    if hits % 2 == 1:
        return True
    nearest = bvh.find_nearest(point)
    if nearest[0] is not None and nearest[1] is not None:
        return (point - nearest[0]).dot(nearest[1]) < -1e-4
    return False


def min_surface_pair(verts_a, faces_a, bvh_b, verts_b, faces_b, bvh_a):
    best_dist = math.inf
    best_a = None
    best_b = None
    best_dir = Vector((0.0, 0.0, 1.0))
    best_overlap = 0.0
    samples_a = stride_pick(verts_a + [c for c, _ in faces_a])
    for pt in samples_a:
        loc, nrm, _, dist = bvh_b.find_nearest(pt)
        if loc is None:
            continue
        if dist < best_dist:
            best_dist = dist
            best_a = pt
            best_b = loc
            delta = pt - loc
            best_dir = delta.normalized() if delta.length > 1e-6 else (nrm.normalized() if nrm and nrm.length > 1e-6 else best_dir)
        if nrm is not None and (pt - loc).dot(nrm) < -1e-4 and point_inside(bvh_b, pt, nrm):
            if dist > best_overlap:
                best_overlap = dist
    samples_b = stride_pick(verts_b + [c for c, _ in faces_b])
    for pt in samples_b:
        loc, nrm, _, dist = bvh_a.find_nearest(pt)
        if loc is None:
            continue
        if dist < best_dist:
            best_dist = dist
            best_a = loc
            best_b = pt
            delta = loc - pt
            best_dir = delta.normalized() if delta.length > 1e-6 else (-nrm.normalized() if nrm and nrm.length > 1e-6 else best_dir)
        if nrm is not None and (pt - loc).dot(nrm) < -1e-4 and point_inside(bvh_a, pt, nrm):
            if dist > best_overlap:
                best_overlap = dist
    return best_dist, best_overlap, best_a, best_b, best_dir


def measure_wall_thickness(bvh, faces, threshold):
    min_t = math.inf
    thin = 0
    sampled = stride_pick(faces)
    for center, normal in sampled:
        inward = -normal.normalized()
        origin = center + inward * 1e-3
        hit = bvh.ray_cast(origin, inward)
        if hit[0] is None:
            continue
        t = (hit[0] - center).length
        if t < 1e-4:
            continue
        if t < min_t:
            min_t = t
        if threshold is not None and t < threshold:
            thin += 1
    return (None if math.isinf(min_t) else round(float(min_t), 4)), thin


def vec_list(vec):
    return [round(float(vec[0]), 4), round(float(vec[1]), 4), round(float(vec[2]), 4)] if vec is not None else None


def main():
    spec_path = parse_args(sys.argv[sys.argv.index("--") + 1:])
    with open(spec_path, "r", encoding="utf-8") as fp:
        spec = json.load(fp)
    blend_path = bpy.data.filepath
    if not blend_path:
        raise RuntimeError("No .blend file opened")
    blend_sha = sha256_file(blend_path)
    scene = bpy.context.scene
    scale_mm = float(scene.unit_settings.scale_length or 1.0) * 1000.0
    depsgraph = bpy.context.evaluated_depsgraph_get()
    cache = {}

    def get_geom(name):
        if name not in cache:
            obj = bpy.data.objects.get(name)
            if obj is None or obj.type != "MESH":
                cache[name] = None
            else:
                cache[name] = build_world_mesh(obj, depsgraph, scale_mm)
        return cache[name]

    results = []
    for pair in spec.get("contactPairs", []):
        name_a = pair["a"]
        name_b = pair["b"]
        ga = get_geom(name_a)
        gb = get_geom(name_b)
        if ga is None or gb is None:
            missing = []
            if ga is None:
                missing.append(name_a)
            if gb is None:
                missing.append(name_b)
            results.append({"a": name_a, "b": name_b, "mode": pair["mode"], "missing": missing})
            continue
        bvh_a, va, fa = ga
        bvh_b, vb, fb = gb
        overlap_pairs = len(bvh_a.overlap(bvh_b))
        min_dist, overlap_depth, pa, pb, sep = min_surface_pair(va, fa, bvh_b, vb, fb, bvh_a)
        entry = {
            "a": name_a,
            "b": name_b,
            "mode": pair["mode"],
            "min_distance_mm": 0.0 if math.isinf(min_dist) else round(float(min_dist), 4),
            "overlap_triangle_pairs": int(overlap_pairs),
            "overlap_depth_mm": round(float(overlap_depth), 4),
            "closest_point_a_mm": vec_list(pa),
            "closest_point_b_mm": vec_list(pb),
            "separation_dir": vec_list(sep),
        }
        if pair["mode"] == "thin_wall" or pair.get("minThicknessMm") is not None:
            thresh = pair.get("minThicknessMm")
            ta, thin_a = measure_wall_thickness(bvh_a, fa, thresh)
            tb, thin_b = measure_wall_thickness(bvh_b, fb, thresh)
            vals = [v for v in (ta, tb) if v is not None]
            entry["min_wall_thickness_a_mm"] = ta
            entry["min_wall_thickness_b_mm"] = tb
            entry["min_wall_thickness_mm"] = min(vals) if vals else None
            entry["thin_face_count"] = int(thin_a + thin_b)
        results.append(entry)

    payload = {
        "ok": True,
        "kind": "contact_qa",
        "blend": blend_path,
        "blend_sha256": blend_sha,
        "unit_scale_mm": round(scale_mm, 6),
        "read_only": True,
        "pairs": results,
    }
    print(SENTINEL + json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=False), flush=True)


main()
`;
}
