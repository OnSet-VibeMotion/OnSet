/**
 * Clean-room single-machine Blender shot-lock worker script generator.
 * Inspired by NVIDIA NVlabs/nanolize, Apache-2.0.
 * Zero external Python dependencies beyond bpy and the Python standard library.
 */

export const ShotLockCropTags = ['c', 'l', 'r', 's', 'b'] as const;

export function shotLockPythonSource(): string {
  return String.raw`import bpy
import hashlib
import json
import math
import os
import struct
import sys
import time
import zlib
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

SENTINEL = "ONSET_BLENDER_JSON:"
RULES = (
    "resolution_ok",
    "fps_ok",
    "frames_ok",
    "camera_ok",
    "time_ok",
    "not_black",
    "camera_zone_ok",
    "subject_in_frame_ok",
    "dof_ok",
    "lens_ok",
    "no_python_drivers_ok",
    "must_see_ok",
)
FSTOP_FLOORS = {"wide": 2.8, "medium": 2.0, "close": 1.8}

def parse_args(argv):
    opts = {"contract": None, "out": None, "budget_s": 60.0, "rules_only": False}
    i = 0
    while i < len(argv):
        tok = argv[i]
        if tok == "--contract":
            opts["contract"] = argv[i + 1]
            i += 2
        elif tok == "--out":
            opts["out"] = argv[i + 1]
            i += 2
        elif tok == "--budget-s":
            opts["budget_s"] = float(argv[i + 1])
            i += 2
        elif tok == "--rules-only":
            opts["rules_only"] = True
            i += 1
        else:
            i += 1
    if not opts["contract"] or not opts["out"]:
        raise RuntimeError("Missing --contract or --out argument")
    return opts

def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fp:
        for block in iter(lambda: fp.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()

def assert_not_symlink(path):
    if os.path.islink(path):
        raise RuntimeError(f"Refusing symlink path: {path}")

def write_rgb_png(path, width, height, rgb_bytes):
    assert_not_symlink(path)
    def chunk(tag, data):
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)
    stride = width * 3
    raw = bytearray((stride + 1) * height)
    for y in range(height):
        dst = y * (stride + 1)
        raw[dst] = 0
        raw[dst + 1:dst + 1 + stride] = rgb_bytes[y * stride:(y + 1) * stride]
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    payload = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b"")
    parent = os.path.dirname(os.path.abspath(path))
    assert_not_symlink(parent)
    tmp_path = os.path.join(parent, f".{os.path.basename(path)}.{os.getpid()}.tmp")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(tmp_path, flags, 0o644)
    try:
        with os.fdopen(fd, "wb") as fp:
            fp.write(payload)
        assert_not_symlink(path)
        os.replace(tmp_path, path)
    except Exception:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise

def to_byte(val):
    if val <= 0.0:
        return 0
    if val >= 1.0:
        return 255
    return int(round(val * 255.0))

def read_image_stats_and_crop(img_path, centres, crop_size):
    img = bpy.data.images.load(img_path, check_existing=False)
    try:
        w, h = int(img.size[0]), int(img.size[1])
        px = list(img.pixels)
        count = max(w * h, 1)
        total = 0.0
        total_sq = 0.0
        bright = 0
        for i in range(0, len(px), 4):
            y = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]
            total += y
            total_sq += y * y
            if y >= 0.05:
                bright += 1
        mean = total / count
        var = max(total_sq / count - mean * mean, 0.0)
        std = math.sqrt(var)
        bright_share = bright / count
        crops = {}
        for tag, (cx, cy) in centres.items():
            x0 = int(min(max(cx * w - crop_size / 2.0, 0.0), max(w - crop_size, 0)))
            y0 = int(min(max(cy * h - crop_size / 2.0, 0.0), max(h - crop_size, 0)))
            out_rgb = bytearray(crop_size * crop_size * 3)
            for row in range(crop_size):
                src_y = h - 1 - (y0 + row)
                row_off = src_y * w * 4
                dst_off = row * crop_size * 3
                for col in range(crop_size):
                    src_i = row_off + (x0 + col) * 4
                    dst_i = dst_off + col * 3
                    out_rgb[dst_i] = to_byte(px[src_i])
                    out_rgb[dst_i + 1] = to_byte(px[src_i + 1])
                    out_rgb[dst_i + 2] = to_byte(px[src_i + 2])
            crop_name = f"crop_{tag}.png"
            crop_path = os.path.join(os.path.dirname(img_path), crop_name)
            write_rgb_png(crop_path, crop_size, crop_size, out_rgb)
            crops[tag] = {"file": crop_name, "box": [x0, y0, x0 + crop_size, y0 + crop_size]}
        return {"size": [w, h], "mean": round(mean, 6), "std": round(std, 6), "bright_share": round(bright_share, 6)}, crops
    finally:
        bpy.data.images.remove(img)

def bbox_screen_share(sc, cam, obj):
    xs, ys = [], []
    for corner in obj.bound_box:
        pt = obj.matrix_world @ Vector(corner)
        v = world_to_camera_view(sc, cam, pt)
        if v.z <= 0.0:
            continue
        xs.append(min(max(v.x, 0.0), 1.0))
        ys.append(min(max(v.y, 0.0), 1.0))
    if len(xs) < 2:
        return 0.0
    return max(0.0, (max(xs) - min(xs)) * (max(ys) - min(ys)))

def count_scripted_drivers():
    scripted = 0
    seen_ids = set()
    candidates = []
    for attr in ("objects", "cameras", "materials", "node_groups", "lights", "worlds", "shape_keys", "scenes"):
        col = getattr(bpy.data, attr, None)
        if col is not None:
            candidates.extend(col)
    for attr in ("materials", "worlds", "scenes"):
        col = getattr(bpy.data, attr, None)
        if col is not None:
            for block in col:
                nt = getattr(block, "node_tree", None)
                if nt is not None:
                    candidates.append(nt)
    for block in candidates:
        if block is None:
            continue
        ident = getattr(block, "as_pointer", None)
        key = ident() if callable(ident) else id(block)
        if key in seen_ids:
            continue
        seen_ids.add(key)
        ad = getattr(block, "animation_data", None)
        if not ad:
            continue
        for dr in ad.drivers:
            if dr.driver.type == "SCRIPTED" and not dr.driver.is_simple_expression:
                scripted += 1
    return scripted

def main():
    opts = parse_args(sys.argv[sys.argv.index("--") + 1:])
    assert_not_symlink(opts["out"])
    os.makedirs(opts["out"], exist_ok=True)
    assert_not_symlink(opts["out"])
    proof_mid_check = os.path.join(opts["out"], "proof_mid.png")
    assert_not_symlink(proof_mid_check)
    for tag in ("c", "l", "r", "s", "b"):
        assert_not_symlink(os.path.join(opts["out"], f"crop_{tag}.png"))
    with open(opts["contract"], "r", encoding="utf-8") as fp:
        contract = json.load(fp)
    blend_path = bpy.data.filepath
    if not blend_path:
        raise RuntimeError("No .blend file opened")
    blend_sha = sha256_file(blend_path)
    bpy.ops.wm.open_mainfile(filepath=blend_path, use_scripts=False)
    sc = bpy.context.scene
    r = sc.render
    c = getattr(sc, "cycles", None)
    cam = sc.camera
    rx, ry = int(contract["resolution"][0]), int(contract["resolution"][1])
    n = int(contract["frames"])
    target_fps = float(contract["fps"])
    size_tag = str(contract.get("size") or "medium")
    fstop_floor = FSTOP_FLOORS.get(size_tag, 2.0)
    first, mid, last = 1, (1 + n) // 2, n
    sample_frames = sorted({first, mid, last})
    rules = {name: False for name in RULES}
    errors = []
    unmeasured = []
    as_delivered = {
        "frames": [int(sc.frame_start), int(sc.frame_end)],
        "fps": round(float(r.fps) / max(float(r.fps_base), 1e-9), 6),
        "resolution": [int(r.resolution_x), int(r.resolution_y), int(r.resolution_percentage)],
        "camera": cam.name if cam else None,
        "objects": len(sc.objects),
    }
    rules["frames_ok"] = as_delivered["frames"] == [1, n]
    rules["fps_ok"] = abs(as_delivered["fps"] - target_fps) < 1e-3
    rules["resolution_ok"] = as_delivered["resolution"] == [rx, ry, 100]
    rules["camera_ok"] = cam is not None
    scripted = count_scripted_drivers()
    rules["no_python_drivers_ok"] = scripted == 0
    zone = contract.get("camera_zone")
    subject = contract.get("subject")
    lens_mm = contract.get("lens_mm")
    zone_ok = subj_ok = lens_ok = dof_ok = True
    mid_subject_ndc = None
    if cam is not None:
        for f in sample_frames:
            sc.frame_set(f)
            if cam.data.dof.use_dof and cam.data.dof.aperture_fstop < fstop_floor - 1e-6:
                dof_ok = False
            loc = cam.matrix_world.translation
            if zone is not None:
                lo, hi = zone
                for i in range(3):
                    if not (min(lo[i], hi[i]) - 0.3 <= loc[i] <= max(lo[i], hi[i]) + 0.3):
                        zone_ok = False
            if subject is not None:
                v = world_to_camera_view(sc, cam, Vector(subject))
                if f == mid:
                    mid_subject_ndc = [round(v.x, 4), round(1.0 - v.y, 4)]
                if not (v.z > 0.0 and 0.03 <= v.x <= 0.97 and 0.03 <= v.y <= 0.97):
                    subj_ok = False
            if lens_mm is not None:
                if abs(cam.data.lens - float(lens_mm)) > 0.3 * float(lens_mm) + 1e-6:
                    lens_ok = False
    else:
        zone_ok = subj_ok = lens_ok = dof_ok = False
    rules["dof_ok"] = dof_ok
    rules["camera_zone_ok"] = zone_ok
    rules["subject_in_frame_ok"] = subj_ok
    rules["lens_ok"] = lens_ok
    timing = None
    crops = {}
    proofs = {}
    must_see = {}
    if opts["rules_only"]:
        unmeasured = ["time_ok", "not_black", "must_see_ok"]
        for key in unmeasured:
            rules.pop(key, None)
    else:
        sc.frame_start, sc.frame_end = 1, n
        r.fps, r.fps_base = int(round(target_fps)), 1.0
        r.resolution_x, r.resolution_y, r.resolution_percentage = rx, ry, 100
        r.image_settings.file_format = "PNG"
        r.image_settings.color_mode = "RGB"
        r.image_settings.color_depth = "8"
        sc.frame_set(mid)
        if cam is not None and r.engine == "CYCLES" and c is not None:
            keep_limit, keep_adapt, keep_pers = c.time_limit, c.use_adaptive_sampling, r.use_persistent_data
            c.time_limit = 0
            def time_samples(samples):
                c.samples = samples
                c.use_adaptive_sampling = False
                r.use_persistent_data = False
                sc.update_tag()
                t0 = time.time()
                bpy.ops.render.render(write_still=False)
                return time.time() - t0
            warm = time_samples(4)
            t1 = time_samples(16)
            t2 = time_samples(48)
            c.use_adaptive_sampling, r.use_persistent_data, c.time_limit = keep_adapt, keep_pers, keep_limit
            per = max((t2 - t1) / 32.0, 1e-3)
            fixed = max(t1 - 16.0 * per, 0.0)
            reach = int(max(opts["budget_s"] - fixed - 2.0, 0.0) / per)
            timing = {
                "warm_s": round(warm, 4),
                "s16_s": round(t1, 4),
                "s48_s": round(t2, 4),
                "per_sample_s": round(per, 6),
                "fixed_s": round(fixed, 4),
                "budget_s": opts["budget_s"],
                "reach_samples": reach,
                "time_ok": reach >= 64,
            }
            rules["time_ok"] = reach >= 64
        elif cam is not None and r.engine != "CYCLES":
            unmeasured.append("time_ok")
            rules["time_ok"] = False
            errors.append(f"timing: unsupported render engine {r.engine} (only CYCLES is calibrated)")
        else:
            errors.append("timing: missing camera or cycles engine")
        if cam is not None:
            proof_mid = os.path.join(opts["out"], "proof_mid.png")
            r.filepath = proof_mid
            bpy.ops.render.render(write_still=True)
            crop_size = min(960, rx, ry)
            centres = {"c": (0.5, 0.5), "l": (0.2, 0.55), "r": (0.8, 0.55), "b": (0.5, 0.82)}
            sx, sy = mid_subject_ndc if mid_subject_ndc is not None else [0.5, 0.62]
            sx = min(max(sx, 0.0), 1.0)
            sy = min(max(sy, 0.0), 1.0)
            if abs(sx - 0.5) * rx < crop_size * 0.4 and abs(sy - 0.5) * ry < crop_size * 0.4:
                sx = 0.5 + (0.28 if sx <= 0.5 else -0.28)
            centres["s"] = (sx, sy)
            stats, crops = read_image_stats_and_crop(proof_mid, centres, crop_size)
            proofs["proof_mid.png"] = stats
            dark_ok = bool(contract.get("dark_ok"))
            rules["not_black"] = bool(dark_ok or (stats["std"] >= 0.008 and stats["mean"] >= 0.02) or stats["bright_share"] >= 0.002)
            need = [str(k) for k in (contract.get("must_see") or [])]
            if not need:
                rules["must_see_ok"] = True
            else:
                for target in need:
                    upper = target.upper()
                    matches = [o for o in sc.objects if not o.hide_render and hasattr(o, "bound_box") and (o.name == target or o.name.upper().startswith(upper + "_"))]
                    best = 0.0
                    for f in sample_frames:
                        sc.frame_set(f)
                        for obj in matches:
                            best = max(best, bbox_screen_share(sc, cam, obj))
                    must_see[target] = round(best, 6)
                rules["must_see_ok"] = all(v >= 0.001 for v in must_see.values())
    rules_failed = sorted(k for k, v in rules.items() if v is not True)
    payload = {
        "ok": True,
        "kind": "shot_lock",
        "pass": (len(errors) == 0 and len(rules_failed) == 0),
        "blend_sha256": blend_sha,
        "as_delivered": as_delivered,
        "timing": timing,
        "rules": rules,
        "rules_failed": rules_failed,
        "unmeasured": unmeasured,
        "must_see": must_see,
        "python_drivers": scripted,
        "crops": crops,
        "proofs": proofs,
        "errors": errors,
    }
    print(SENTINEL + json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=False), flush=True)

main()
`;
}
