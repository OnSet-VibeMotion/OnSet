/**
 * Pure-Node concept image header probing and deterministic Blender 5.x rig builder script.
 * Inspired by MIT Tammi3D; no upstream code or assets are copied.
 */
import fs from 'node:fs';
import path from 'node:path';
import { marshal } from '../gojson';
import type { CharacterRigBlueprint, ConceptImageRef } from './types';

const SupportedImageExts = new Set(['.png', '.jpg', '.jpeg', '.webp']);

function probePngSize(buf: Buffer): { width_px: number; height_px: number } | undefined {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return undefined;
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  return w > 0 && h > 0 ? { width_px: w, height_px: h } : undefined;
}

function probeJpegSize(buf: Buffer): { width_px: number; height_px: number } | undefined {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return undefined;
  let off = 2;
  while (off + 9 < buf.length) {
    if (buf[off] !== 0xff) {
      off++;
      continue;
    }
    const marker = buf[off + 1]!;
    if (marker === 0xc0 || marker === 0xc2) {
      const h = buf.readUInt16BE(off + 5);
      const w = buf.readUInt16BE(off + 7);
      return w > 0 && h > 0 ? { width_px: w, height_px: h } : undefined;
    }
    const segLen = buf.readUInt16BE(off + 2);
    if (segLen < 2) break;
    off += 2 + segLen;
  }
  return undefined;
}

function probeWebpSize(buf: Buffer): { width_px: number; height_px: number } | undefined {
  if (buf.length < 30 || buf.subarray(0, 4).toString('ascii') !== 'RIFF') return undefined;
  if (buf.subarray(8, 12).toString('ascii') !== 'WEBP') return undefined;
  const tag = buf.subarray(12, 16).toString('ascii');
  if (tag === 'VP8X' && buf.length >= 30) {
    const w = 1 + buf.readUIntLE(24, 3);
    const h = 1 + buf.readUIntLE(27, 3);
    return w > 0 && h > 0 ? { width_px: w, height_px: h } : undefined;
  }
  if (tag === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    return { width_px: (bits & 0x3fff) + 1, height_px: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (tag === 'VP8 ' && buf.length >= 30) {
    const w = buf.readUInt16LE(26) & 0x3fff;
    const h = buf.readUInt16LE(28) & 0x3fff;
    return w > 0 && h > 0 ? { width_px: w, height_px: h } : undefined;
  }
  return undefined;
}

/** Validate a 2D concept illustration file and probe dimensions without external tools. */
export function inspectConceptImage(imagePath: string): ConceptImageRef {
  const trimmed = imagePath.trim();
  if (!trimmed) throw new Error('concept image path is required');
  const resolved = path.resolve(trimmed);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`concept image not found or not a file: ${resolved}`);
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!SupportedImageExts.has(ext)) {
    throw new Error(`unsupported concept image format "${ext || '(none)'}" (expected .png, .jpg, .jpeg, or .webp)`);
  }
  const buf = fs.readFileSync(resolved);
  if (buf.length === 0) throw new Error(`concept image is empty: ${resolved}`);
  const format = ext === '.jpeg' ? 'jpg' : ext.slice(1);
  const dims = format === 'png' ? probePngSize(buf) : format === 'jpg' ? probeJpegSize(buf) : probeWebpSize(buf);
  return { path: resolved, format, bytes: buf.length, ...(dims ?? {}) };
}

/** Generate a deterministic Blender 5.x script that constructs, skins, checks, and exports the rig. */
export function generateCharacterRigBlenderScript(bp: CharacterRigBlueprint): string {
  const payload = marshal(
    {
      name: bp.character_name,
      style: bp.style,
      blender_target: bp.blender_target,
      proportions: bp.proportions,
      bones: bp.bones.map((b) => ({
        name: b.name,
        parent: b.parent,
        head: b.head,
        tail: b.tail,
        connected: b.connected,
      })),
      cloth_anchors: bp.cloth_anchors,
      exports: bp.exports,
      qa_views: bp.qa_views,
    },
    { escapeHTML: false },
  );
  return [
    '# Generated deterministically by OnSet (@onset/engine/character).',
    '# Inspired by MIT Tammi3D; zero third-party binaries or GPL code.',
    'import json, math, os',
    'import bpy',
    `CONFIG = json.loads(${marshal(payload, { escapeHTML: false })})`,
    'def yup_to_zup(v): return (v[0], -v[2], v[1])',
    'def clear_scene():',
    '    bpy.ops.wm.read_factory_settings(use_empty=True)',
    'def build_character_mesh():',
    '    h = CONFIG["proportions"]["height_m"]',
    '    sw = h * CONFIG["proportions"]["shoulder_width_ratio"]',
    '    dp = h * CONFIG["proportions"]["depth_ratio"]',
    '    seg = 6 if CONFIG["style"] == "voxel" else 16',
    '    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg, ring_count=max(4, seg // 2), radius=h * 0.14, location=(0, 0, h * 0.52))',
    '    mesh_obj = bpy.context.active_object',
    '    mesh_obj.name = CONFIG["name"] + "_mesh"',
    '    mesh_obj.scale = (sw / max(0.01, h * 0.28), dp / max(0.01, h * 0.28), 3.1)',
    '    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)',
    '    return mesh_obj',
    'def build_armature():',
    '    arm_data = bpy.data.armatures.new(CONFIG["name"] + "_rig_data")',
    '    arm_obj = bpy.data.objects.new(CONFIG["name"] + "_rig", arm_data)',
    '    bpy.context.collection.objects.link(arm_obj)',
    '    bpy.context.view_layer.objects.active = arm_obj',
    '    bpy.ops.object.mode_set(mode="EDIT")',
    '    created = {}',
    '    for b in CONFIG["bones"]:',
    '        eb = arm_data.edit_bones.new(b["name"])',
    '        eb.head = yup_to_zup(b["head"])',
    '        eb.tail = yup_to_zup(b["tail"])',
    '        eb.use_deform = True',
    '        if b["parent"] and b["parent"] in created:',
    '            eb.parent = created[b["parent"]]',
    '            eb.use_connect = bool(b["connected"])',
    '        created[b["name"]] = eb',
    '    bpy.ops.object.mode_set(mode="OBJECT")',
    '    return arm_obj',
    'def assign_weights_and_cloth(mesh_obj, arm_obj):',
    '    bone_heads = {b["name"]: yup_to_zup(b["head"]) for b in CONFIG["bones"]}',
    '    for name in bone_heads: mesh_obj.vertex_groups.new(name=name)',
    '    for idx, v in enumerate(mesh_obj.data.vertices):',
    '        co = v.co',
    '        dists = sorted(((math.dist(co, h), n) for n, h in bone_heads.items()), key=lambda x: x[0])[:4]',
    '        inv = [(1.0 / max(1e-4, d), n) for d, n in dists]',
    '        total = sum(w for w, _ in inv)',
    '        for w, n in inv: mesh_obj.vertex_groups[n].add([idx], w / total, "REPLACE")',
    '    for ca in CONFIG["cloth_anchors"]:',
    '        vg = mesh_obj.vertex_groups.new(name=ca["group_name"])',
    '        anchors = set(ca["anchor_bones"])',
    '        for idx, v in enumerate(mesh_obj.data.vertices):',
    '            score = sum(g.weight for g in v.groups if mesh_obj.vertex_groups[g.group].name in anchors)',
    '            if score >= ca["pin_threshold"]: vg.add([idx], min(1.0, score), "REPLACE")',
    '    mod = mesh_obj.modifiers.new(name="Armature", type="ARMATURE")',
    '    mod.object = arm_obj',
    '    mesh_obj.parent = arm_obj',
    'def main(out_dir="."):',
    '    os.makedirs(out_dir, exist_ok=True)',
    '    clear_scene()',
    '    mesh_obj = build_character_mesh()',
    '    arm_obj = build_armature()',
    '    assign_weights_and_cloth(mesh_obj, arm_obj)',
    '    exported = []',
    '    for exp in CONFIG["exports"]:',
    '        dst = os.path.join(out_dir, exp["filename"])',
    '        if exp["target"] == "blend": bpy.ops.wm.save_as_mainfile(filepath=dst)',
    '        elif exp["target"] in ("glb", "vrm"): bpy.ops.export_scene.gltf(filepath=dst, export_format="GLB", export_yup=True)',
    '        exported.append(dst)',
    '    print("ONSET_CHARACTER_RIG_JSON:" + json.dumps({"ok": True, "name": CONFIG["name"], "bones": len(CONFIG["bones"]), "exports": exported}, sort_keys=True))',
    'if __name__ == "__main__":',
    '    main(os.environ.get("ONSET_OUT_DIR", "."))',
    '',
  ].join('\n');
}
