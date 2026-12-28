/**
 * 4-view/5-pose QA manifest generation and humanoid bone/skin-weight validator.
 * Inspired by MIT Tammi3D; no upstream code or assets are copied.
 */
import { formatFixed } from '../gofmt';
import { canonicalHumanoidBoneName, type HumanoidBoneName, HumanoidBoneNames, type Vec3 } from '../motion';
import {
  type ActionPoseQaItem,
  type BoneWeightValidationInput,
  type CharacterQaManifest,
  CharacterQaViews,
  type CharacterQaViewTarget,
  type CharacterRigBlueprint,
  type RigValidationReport,
} from './types';

export const r4 = (v: number): number => {
  const n = Number(formatFixed(v, 4));
  return Object.is(n, -0) ? 0 : n;
};
export const vec4 = (x: number, y: number, z: number): Vec3 => [r4(x), r4(y), r4(z)];

/** Build the 4-view turnaround and 5-pose deformation QA manifest. */
export function buildCharacterQaManifest(bp: CharacterRigBlueprint): CharacterQaManifest {
  const h = bp.proportions.height_m;
  const dist = r4(h * 1.8);
  const targetY = r4(h * 0.5);
  const angles: Readonly<Record<(typeof CharacterQaViews)[number], number>> = {
    front: 0,
    right: 90,
    back: 180,
    left: 270,
  };
  const fourViews: CharacterQaViewTarget[] = CharacterQaViews.map((view) => {
    const rad = (angles[view] * Math.PI) / 180;
    return {
      view,
      azimuth_deg: angles[view],
      elevation_deg: 0,
      camera_position: vec4(Math.sin(rad) * dist, targetY, Math.cos(rad) * dist),
      look_at: vec4(0, targetY, 0),
      output_file: `qa/view_${view}.png`,
      checks: ['silhouette_alignment', 'ground_contact_y0', 'normal_continuity', 'material_coverage'],
    };
  });
  const p = (
    id: string,
    motion_preset: string,
    bone_rotations_deg: Record<string, Vec3>,
    checks: string[],
    output_file: string,
  ): ActionPoseQaItem => ({ id, motion_preset, bone_rotations_deg, checks, output_file });
  const actionPoses: ActionPoseQaItem[] = [
    p('t-pose', 'idle', {}, ['rest_symmetry', 'bind_pose_clean'], 'qa/pose_t_pose.png'),
    p(
      'a-pose',
      'idle',
      { LeftUpperArm: [0, 0, -30], RightUpperArm: [0, 0, 30] },
      ['shoulder_volume', 'armpit_fold'],
      'qa/pose_a_pose.png',
    ),
    p(
      'walk-stride',
      'walk',
      { LeftUpperLeg: [-35, 0, 0], RightUpperLeg: [30, 0, 0], LeftUpperArm: [25, 0, 0], RightUpperArm: [-25, 0, 0] },
      ['hip_twist', 'cloth_skirt_clearance'],
      'qa/pose_walk_stride.png',
    ),
    p(
      'arm-raise-135',
      'wave-hello',
      { LeftUpperArm: [0, 0, 135], RightUpperArm: [0, 0, -135] },
      ['clavicle_follow', 'no_elbow_collapse'],
      'qa/pose_arm_raise.png',
    ),
    p(
      'deep-squat',
      'jump',
      { LeftUpperLeg: [-95, 0, 0], RightUpperLeg: [-95, 0, 0], LeftLowerLeg: [90, 0, 0], RightLowerLeg: [90, 0, 0] },
      ['knee_hinge', 'ankle_ground_pin'],
      'qa/pose_deep_squat.png',
    ),
  ];
  return {
    schema: 1,
    character_name: bp.character_name,
    four_views: fourViews,
    action_poses: actionPoses,
    rig_craft_checks: [
      'all_21_humanoid_bones_present',
      'no_zero_length_bones',
      'bilateral_lr_symmetry_within_1mm',
      'max_4_skin_influences_per_vertex',
      'normalized_skin_weights_sum_1',
      'cloth_pin_groups_present',
    ],
  };
}

/** Validate humanoid bone naming (Mixamo/VRM/Rigify aliases), length, symmetry, and skin weights. */
export function validateHumanoidRig(input: BoneWeightValidationInput): RigValidationReport {
  const canonicalMapped: Record<string, HumanoidBoneName> = {};
  const byCanonical = new Map<HumanoidBoneName, { head: Vec3; tail: Vec3 }>();
  const zeroLengthBones: string[] = [];
  const issues: string[] = [];
  for (const bone of input.bones) {
    const canon = canonicalHumanoidBoneName(bone.name);
    if (canon) {
      canonicalMapped[bone.name] = canon;
      byCanonical.set(canon, { head: bone.head, tail: bone.tail });
    }
    const len = Math.hypot(bone.tail[0] - bone.head[0], bone.tail[1] - bone.head[1], bone.tail[2] - bone.head[2]);
    if (!Number.isFinite(len) || len < 1e-4) zeroLengthBones.push(bone.name);
  }
  const missingBones = HumanoidBoneNames.filter((name) => !byCanonical.has(name));
  const asymmetryIssues: string[] = [];
  for (const name of HumanoidBoneNames) {
    if (!name.startsWith('Left')) continue;
    const mirror = `Right${name.slice(4)}` as HumanoidBoneName;
    const left = byCanonical.get(name);
    const right = byCanonical.get(mirror);
    if (!left || !right) continue;
    const delta = Math.max(
      Math.abs(left.head[0] + right.head[0]),
      Math.abs(left.head[1] - right.head[1]),
      Math.abs(left.head[2] - right.head[2]),
      Math.abs(left.tail[0] + right.tail[0]),
      Math.abs(left.tail[1] - right.tail[1]),
      Math.abs(left.tail[2] - right.tail[2]),
    );
    if (delta > 1e-3) asymmetryIssues.push(`${name}/${mirror}: delta=${formatFixed(delta, 4)}m`);
  }
  const maxInf = input.max_influences ?? 4;
  const unknownWeightSet = new Set<string>();
  let unweighted = 0;
  let unnormalized = 0;
  let overInfluenced = 0;
  for (const influences of input.vertex_weights ?? []) {
    const active = influences.filter((i) => Number.isFinite(i.weight) && i.weight > 1e-6);
    for (const inf of active) if (!canonicalHumanoidBoneName(inf.bone)) unknownWeightSet.add(inf.bone);
    if (active.length > maxInf) overInfluenced++;
    const sum = active.reduce((acc, i) => acc + i.weight, 0);
    if (sum < 1e-6) unweighted++;
    else if (Math.abs(sum - 1) > 1e-3) unnormalized++;
  }
  const unknownWeightBones = [...unknownWeightSet].sort();
  const pushIf = (cond: boolean, msg: string) => {
    if (cond) issues.push(msg);
  };
  pushIf(missingBones.length > 0, `missing bones: ${missingBones.join(', ')}`);
  pushIf(zeroLengthBones.length > 0, `zero-length bones: ${zeroLengthBones.join(', ')}`);
  pushIf(asymmetryIssues.length > 0, `asymmetry: ${asymmetryIssues.join('; ')}`);
  pushIf(unknownWeightBones.length > 0, `unknown weight bones: ${unknownWeightBones.join(', ')}`);
  pushIf(unweighted > 0, `unweighted vertices: ${unweighted}`);
  pushIf(unnormalized > 0, `unnormalized vertices: ${unnormalized}`);
  pushIf(overInfluenced > 0, `vertices exceeding ${maxInf} influences: ${overInfluenced}`);
  return {
    ok: issues.length === 0,
    canonical_mapped: canonicalMapped,
    missing_bones: missingBones,
    unknown_weight_bones: unknownWeightBones,
    zero_length_bones: zeroLengthBones,
    unweighted_vertices: unweighted,
    unnormalized_vertices: unnormalized,
    over_influenced_vertices: overInfluenced,
    asymmetry_issues: asymmetryIssues,
    issues,
  };
}
