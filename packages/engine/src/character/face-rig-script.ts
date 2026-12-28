/**
 * Deterministic Blender 5.x talking-head Shape Key rig builder script generator.
 * Inspired by MIT face-3d-skill; no upstream code or assets are copied.
 */
import { marshal } from '../gojson';
import type { FaceRigBlueprint } from './types';

/** Generate a deterministic Blender 5.x talking-head Shape Key rig builder script. */
export function generateFaceRigBlenderScript(bp: FaceRigBlueprint): string {
  const payload = marshal(
    {
      subject_name: bp.subject_name,
      blender_target: bp.blender_target,
      shape_keys: [...bp.arkit_blendshapes, ...bp.visemes].map((k) => ({ name: k.name, category: k.category })),
      guess_manifest: bp.guess_manifest,
      output_blend: bp.exports.blend?.output_blend ?? `${bp.subject_name}-face-rig.blend`,
      output_glb: bp.exports.blend?.output_glb ?? `${bp.subject_name}-face-rig.glb`,
    },
    { escapeHTML: false },
  );
  return [
    '# Generated deterministically by OnSet (@onset/engine/character).',
    '# Inspired by MIT face-3d-skill; zero third-party binaries or GPL code.',
    'import json, os',
    'import bpy',
    `CONFIG = json.loads(${marshal(payload, { escapeHTML: false })})`,
    'def deform_key(obj, key_block, name):',
    '    low = name.lower()',
    '    for v in key_block.data:',
    '        x, y, z = v.co.x, v.co.y, v.co.z',
    '        if "jawopen" in low or name in ("viseme_aa", "viseme_O"):',
    '            if z < -0.02 and y < 0.0: v.co.z -= 0.025',
    '        elif "blink" in low:',
    '            side = 1.0 if "left" in low else -1.0',
    '            if x * side > 0.01 and 0.01 < z < 0.06 and y < -0.02: v.co.z -= 0.012',
    '        elif "smile" in low:',
    '            side = 1.0 if "left" in low else -1.0',
    '            if x * side > 0.01 and -0.06 < z < -0.01 and y < -0.02: v.co.z += 0.008',
    '        elif "pucker" in low or "funnel" in low or name in ("viseme_U", "viseme_O"):',
    '            if abs(x) < 0.05 and -0.06 < z < -0.01 and y < -0.02: v.co.x *= 0.78; v.co.y -= 0.01',
    '        elif "brow" in low and "up" in low:',
    '            if z > 0.05 and y < -0.02: v.co.z += 0.01',
    'def main(out_dir="."):',
    '    os.makedirs(out_dir, exist_ok=True)',
    '    bpy.ops.wm.read_factory_settings(use_empty=True)',
    '    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=20, radius=0.11, location=(0, 0, 0))',
    '    head = bpy.context.active_object',
    '    head.name = CONFIG["subject_name"] + "_head_mesh"',
    '    head.scale = (0.86, 1.05, 1.18)',
    '    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)',
    '    head["onset_guess_manifest"] = json.dumps(CONFIG["guess_manifest"], sort_keys=True)',
    '    head.shape_key_add(name="Basis", from_mix=False)',
    '    for sk in CONFIG["shape_keys"]:',
    '        kb = head.shape_key_add(name=sk["name"], from_mix=False)',
    '        deform_key(head, kb, sk["name"])',
    '    blend_path = os.path.join(out_dir, CONFIG["output_blend"])',
    '    glb_path = os.path.join(out_dir, CONFIG["output_glb"])',
    '    bpy.ops.wm.save_as_mainfile(filepath=blend_path)',
    '    bpy.ops.export_scene.gltf(filepath=glb_path, export_format="GLB", export_yup=True, export_morph=True, export_morph_normal=True)',
    '    print("ONSET_FACE_RIG_JSON:" + json.dumps({"ok": True, "subject": CONFIG["subject_name"], "shape_keys": len(CONFIG["shape_keys"]), "blend": blend_path, "glb": glb_path}, sort_keys=True))',
    'if __name__ == "__main__":',
    '    main(os.environ.get("ONSET_OUT_DIR", "."))',
    '',
  ].join('\n');
}
