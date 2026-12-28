/**
 * 2D front-view illustration -> parametric 3D humanoid character rig blueprint,
 * validator, and 4-view/action-pose QA manifest.
 * Inspired by MIT Tammi3D; no upstream code or assets are copied.
 */
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { type HumanoidBoneName, HumanoidBoneNames, humanoidBoneAliases, type Vec3 } from '../motion';
import { generateCharacterRigBlenderScript, inspectConceptImage } from './image-to-rig-script';
import { buildCharacterQaManifest, r4, validateHumanoidRig, vec4 } from './rig-qa';
import {
  type CharacterConceptInput,
  type CharacterExportTarget,
  CharacterExportTargets,
  CharacterQaViews,
  type CharacterRigBlueprint,
  type CharacterStyle,
  CharacterStyles,
  type ClothAnchorGroupSpec,
  type RigBoneSpec,
  type RigExportContract,
  type RigValidationReport,
  type SilhouetteProportions,
} from './types';

export { buildCharacterQaManifest, generateCharacterRigBlenderScript, inspectConceptImage, validateHumanoidRig };

const prop = (
  h: number,
  hd: number,
  sh: number,
  hp: number,
  ar: number,
  lg: number,
  dp: number,
): SilhouetteProportions => ({
  height_m: h,
  head_to_body_ratio: hd,
  shoulder_width_ratio: sh,
  hip_width_ratio: hp,
  arm_span_ratio: ar,
  leg_length_ratio: lg,
  depth_ratio: dp,
});

export const DefaultStyleProportions: Readonly<Record<CharacterStyle, SilhouetteProportions>> = {
  stylized: prop(1.7, 0.14, 0.26, 0.2, 1.0, 0.47, 0.16),
  voxel: prop(1.4, 0.26, 0.34, 0.24, 1.04, 0.38, 0.24),
  anime: prop(1.65, 0.17, 0.23, 0.2, 0.98, 0.49, 0.14),
};

const StyleSet = new Set<string>(CharacterStyles);
const ExportTargetSet = new Set<string>(CharacterExportTargets);
const DefaultBlenderTarget = '5.0';

export function isCharacterStyle(value: string): value is CharacterStyle {
  return StyleSet.has(value);
}

export function isCharacterExportTarget(value: string): value is CharacterExportTarget {
  return ExportTargetSet.has(value);
}

const ProportionBounds: Readonly<Record<keyof SilhouetteProportions, [number, number]>> = {
  height_m: [0.3, 3.5],
  head_to_body_ratio: [0.08, 0.45],
  shoulder_width_ratio: [0.12, 0.45],
  hip_width_ratio: [0.1, 0.4],
  arm_span_ratio: [0.6, 1.35],
  leg_length_ratio: [0.25, 0.65],
  depth_ratio: [0.06, 0.35],
};

/** Merge style defaults with caller overrides and enforce finite anatomical bounds. */
export function resolveProportions(
  style: CharacterStyle,
  overrides?: Partial<SilhouetteProportions>,
): SilhouetteProportions {
  const merged: SilhouetteProportions = { ...DefaultStyleProportions[style] };
  if (overrides) {
    for (const key of Object.keys(ProportionBounds) as Array<keyof SilhouetteProportions>) {
      if (overrides[key] !== undefined) merged[key] = overrides[key]!;
    }
  }
  for (const [key, [min, max]] of Object.entries(ProportionBounds) as Array<
    [keyof SilhouetteProportions, [number, number]]
  >) {
    const val = merged[key];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
      throw new Error(`proportion "${key}" must be finite within [${min}, ${max}], got ${String(val)}`);
    }
    merged[key] = r4(val);
  }
  return merged;
}

/** Build the canonical 21-bone humanoid rig in Y-up meters (feet at y=0, +X left, +Z toe forward). */
export function buildHumanoidRigBones(p: SilhouetteProportions): RigBoneSpec[] {
  const h = p.height_m;
  const hipsY = h * p.leg_length_ratio;
  const ankleY = h * 0.05;
  const kneeY = hipsY * 0.52;
  const hipX = h * (p.hip_width_ratio * 0.5);
  const shoulderY = h * (1 - p.head_to_body_ratio - 0.05);
  const neckY = h * (1 - p.head_to_body_ratio);
  const spineY = hipsY + (shoulderY - hipsY) * 0.32;
  const chestY = hipsY + (shoulderY - hipsY) * 0.65;
  const sX = h * (p.shoulder_width_ratio * 0.5);
  const cX = h * Math.min(0.055, p.shoulder_width_ratio * 0.25);
  const arm = Math.max(0.09 * h, h * p.arm_span_ratio * 0.5 - sX);
  const eX = sX + arm * 0.44;
  const wX = sX + arm * 0.8;
  const hX = sX + arm;
  const footZ = h * 0.08;
  const toeZ = h * 0.14;

  const rows: Array<[HumanoidBoneName, HumanoidBoneName | null, Vec3, Vec3, boolean]> = [
    ['Hips', null, vec4(0, hipsY, 0), vec4(0, spineY, 0), false],
    ['Spine', 'Hips', vec4(0, spineY, 0), vec4(0, chestY, 0), true],
    ['Chest', 'Spine', vec4(0, chestY, 0), vec4(0, shoulderY, 0), true],
    ['Neck', 'Chest', vec4(0, shoulderY, 0), vec4(0, neckY, 0), true],
    ['Head', 'Neck', vec4(0, neckY, 0), vec4(0, h, 0), true],
  ];
  for (const [side, s] of [
    ['Left', 1],
    ['Right', -1],
  ] as const) {
    rows.push(
      [`${side}Shoulder`, 'Chest', vec4(s * cX, shoulderY, 0), vec4(s * sX, shoulderY, 0), false],
      [`${side}UpperArm`, `${side}Shoulder`, vec4(s * sX, shoulderY, 0), vec4(s * eX, shoulderY, 0), true],
      [`${side}LowerArm`, `${side}UpperArm`, vec4(s * eX, shoulderY, 0), vec4(s * wX, shoulderY, 0), true],
      [`${side}Hand`, `${side}LowerArm`, vec4(s * wX, shoulderY, 0), vec4(s * hX, shoulderY, 0), true],
      [`${side}UpperLeg`, 'Hips', vec4(s * hipX, hipsY, 0), vec4(s * hipX, kneeY, 0), false],
      [`${side}LowerLeg`, `${side}UpperLeg`, vec4(s * hipX, kneeY, 0), vec4(s * hipX, ankleY, 0), true],
      [`${side}Foot`, `${side}LowerLeg`, vec4(s * hipX, ankleY, 0), vec4(s * hipX, 0, footZ), true],
      [`${side}Toe`, `${side}Foot`, vec4(s * hipX, 0, footZ), vec4(s * hipX, 0, toeZ), true],
    );
  }
  const byName = new Map(rows.map((row) => [row[0], row]));
  return HumanoidBoneNames.map((name) => {
    const [, parent, head, tail, connected] = byName.get(name)!;
    return { name, parent, head, tail, roll_rad: 0, deform: true, connected, aliases: humanoidBoneAliases(name) };
  });
}

/** Default openClothSim-compatible pin vertex groups and capsule collider anchors. */
export function defaultClothAnchorGroups(): ClothAnchorGroupSpec[] {
  const mk = (
    group_name: string,
    shape: ClothAnchorGroupSpec['shape'],
    anchor_bones: HumanoidBoneName[],
    body_collider_bones: HumanoidBoneName[],
  ): ClothAnchorGroupSpec => ({ group_name, shape, anchor_bones, pin_threshold: 0.75, body_collider_bones });
  return [
    mk('cloth_pin_cape', 'cape', ['Chest', 'LeftShoulder', 'RightShoulder'], ['Spine', 'Chest', 'Hips']),
    mk(
      'cloth_pin_skirt',
      'robe',
      ['Hips', 'Spine'],
      ['Hips', 'LeftUpperLeg', 'RightUpperLeg', 'LeftLowerLeg', 'RightLowerLeg'],
    ),
  ];
}

function sanitizeName(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'character'
  );
}

function buildExportContracts(name: string, targets: readonly CharacterExportTarget[]): RigExportContract[] {
  return targets.map((target) => ({
    target,
    filename: `${name}.${target}`,
    up_axis: target === 'blend' ? '+Z' : '+Y',
    forward_axis: target === 'blend' ? '-Y' : '-Z',
    bvh_compatible: true,
    cloth_ready: true,
  }));
}

/** Build a validated parametric character rig blueprint from a 2D front-view concept image. */
export function buildCharacterRigBlueprint(input: CharacterConceptInput): CharacterRigBlueprint {
  const style = input.style ?? 'stylized';
  if (!isCharacterStyle(style)) {
    throw new Error(`unsupported character style "${String(style)}" (expected: ${CharacterStyles.join(', ')})`);
  }
  const targets =
    input.export_targets && input.export_targets.length > 0 ? [...input.export_targets] : [...CharacterExportTargets];
  for (const t of targets) {
    if (!isCharacterExportTarget(t)) {
      throw new Error(`unsupported export target "${String(t)}" (expected: ${CharacterExportTargets.join(', ')})`);
    }
  }
  const conceptImage = inspectConceptImage(input.image_path);
  const proportions = resolveProportions(style, input.proportions);
  const baseName = input.character_name?.trim() || path.basename(conceptImage.path, path.extname(conceptImage.path));
  const characterName = sanitizeName(baseName);
  return {
    schema: 1,
    pipeline: 'image-to-rig',
    blender_target: input.blender_version?.trim() || DefaultBlenderTarget,
    character_name: characterName,
    style,
    concept_image: conceptImage,
    proportions,
    bones: buildHumanoidRigBones(proportions),
    cloth_anchors: input.cloth_anchors ? input.cloth_anchors.map((c) => ({ ...c })) : defaultClothAnchorGroups(),
    qa_views: [...CharacterQaViews],
    exports: buildExportContracts(characterName, targets),
    bvh_target_convention: 'ajian-motion-21',
    cloth_sim_convention: 'openClothSim-v1',
  };
}

export interface CharacterRigArtifactPaths {
  blueprint_path: string;
  qa_manifest_path: string;
  validation_path: string;
  script_path: string;
  validation: RigValidationReport;
}

/** Write all pure-Node character rig blueprint, QA manifest, validation report, and Blender script artifacts. */
export function writeCharacterRigArtifacts(bp: CharacterRigBlueprint, outDir: string): CharacterRigArtifactPaths {
  const dir = path.resolve(outDir);
  const qa = buildCharacterQaManifest(bp);
  const validation = validateHumanoidRig({ bones: bp.bones });
  const script = generateCharacterRigBlenderScript(bp);
  const blueprint_path = path.join(dir, 'character-rig.blueprint.json');
  const qa_manifest_path = path.join(dir, 'character-qa-manifest.json');
  const validation_path = path.join(dir, 'validation-report.json');
  const script_path = path.join(dir, 'build_character_rig.py');
  atomicWrite(blueprint_path, marshalIndent(bp) + '\n');
  atomicWrite(qa_manifest_path, marshalIndent(qa) + '\n');
  atomicWrite(validation_path, marshalIndent(validation) + '\n');
  atomicWrite(script_path, script);
  return { blueprint_path, qa_manifest_path, validation_path, script_path, validation };
}
