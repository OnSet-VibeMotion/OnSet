/**
 * Schemas for clean-room 2D-to-3D character rig and talking-head face rig pipelines.
 * Inspired by MIT Tammi3D and face-3d-skill; no upstream code or assets are copied.
 */
import type { HumanoidBoneName, Vec3 } from '../motion';

export {
  Arkit52Blendshapes,
  type ArkitBlendshapeName,
  type StandardVisemeName,
  StandardVisemes,
} from './shape-keys';

export const CharacterStyles = ['stylized', 'voxel', 'anime'] as const;
export type CharacterStyle = (typeof CharacterStyles)[number];

export const CharacterExportTargets = ['glb', 'vrm', 'blend'] as const;
export type CharacterExportTarget = (typeof CharacterExportTargets)[number];

export const CharacterQaViews = ['front', 'back', 'left', 'right'] as const;
export type CharacterQaView = (typeof CharacterQaViews)[number];

export interface SilhouetteProportions {
  height_m: number;
  head_to_body_ratio: number;
  shoulder_width_ratio: number;
  hip_width_ratio: number;
  arm_span_ratio: number;
  leg_length_ratio: number;
  depth_ratio: number;
}

export interface ConceptImageRef {
  path: string;
  format: string;
  bytes: number;
  width_px?: number;
  height_px?: number;
}

export interface RigBoneSpec {
  name: HumanoidBoneName;
  parent: HumanoidBoneName | null;
  head: Vec3;
  tail: Vec3;
  roll_rad: number;
  deform: boolean;
  connected: boolean;
  aliases: string[];
}

export interface ClothAnchorGroupSpec {
  group_name: string;
  shape: 'rectangular' | 'cape' | 'robe';
  anchor_bones: HumanoidBoneName[];
  pin_threshold: number;
  body_collider_bones: HumanoidBoneName[];
}

export interface RigExportContract {
  target: CharacterExportTarget;
  filename: string;
  up_axis: '+Y' | '+Z';
  forward_axis: '-Z' | '-Y';
  bvh_compatible: true;
  cloth_ready: true;
}

export interface CharacterConceptInput {
  image_path: string;
  character_name?: string;
  style?: CharacterStyle;
  proportions?: Partial<SilhouetteProportions>;
  export_targets?: readonly CharacterExportTarget[];
  cloth_anchors?: readonly ClothAnchorGroupSpec[];
  blender_version?: string;
}

export interface CharacterRigBlueprint {
  schema: 1;
  pipeline: 'image-to-rig';
  blender_target: string;
  character_name: string;
  style: CharacterStyle;
  concept_image: ConceptImageRef;
  proportions: SilhouetteProportions;
  bones: RigBoneSpec[];
  cloth_anchors: ClothAnchorGroupSpec[];
  qa_views: CharacterQaView[];
  exports: RigExportContract[];
  bvh_target_convention: 'ajian-motion-21';
  cloth_sim_convention: 'openClothSim-v1';
}

export interface CharacterQaViewTarget {
  view: CharacterQaView;
  azimuth_deg: number;
  elevation_deg: number;
  camera_position: Vec3;
  look_at: Vec3;
  output_file: string;
  checks: string[];
}

export interface ActionPoseQaItem {
  id: string;
  motion_preset: string;
  bone_rotations_deg: Record<string, Vec3>;
  checks: string[];
  output_file: string;
}

export interface CharacterQaManifest {
  schema: 1;
  character_name: string;
  four_views: CharacterQaViewTarget[];
  action_poses: ActionPoseQaItem[];
  rig_craft_checks: string[];
}

export interface BoneWeightInfluence {
  bone: string;
  weight: number;
}

export interface RigBoneInput {
  name: string;
  parent: string | null;
  head: Vec3;
  tail: Vec3;
  deform?: boolean;
}

export interface BoneWeightValidationInput {
  bones: readonly RigBoneInput[];
  vertex_weights?: readonly (readonly BoneWeightInfluence[])[];
  max_influences?: number;
}

export interface RigValidationReport {
  ok: boolean;
  canonical_mapped: Record<string, HumanoidBoneName>;
  missing_bones: HumanoidBoneName[];
  unknown_weight_bones: string[];
  zero_length_bones: string[];
  unweighted_vertices: number;
  unnormalized_vertices: number;
  over_influenced_vertices: number;
  asymmetry_issues: string[];
  issues: string[];
}

export const FaceRigExportFormats = ['threejs', 'blend'] as const;
export type FaceRigExportFormat = (typeof FaceRigExportFormats)[number];

export interface FaceVideoClipRef {
  role: 'front' | 'side';
  path: string;
  format: string;
  bytes: number;
}

export interface FaceRigInput {
  front_video: string;
  side_video?: string;
  subject_name?: string;
  formats?: readonly FaceRigExportFormat[];
  include_arkit52?: boolean;
  blender_version?: string;
}

export type ShapeKeyCategory = 'viseme' | 'arkit_eye' | 'arkit_brow' | 'arkit_jaw' | 'arkit_mouth' | 'arkit_cheek_nose';

export interface ShapeKeyControllerSpec {
  name: string;
  category: ShapeKeyCategory;
  range: [number, number];
  default_value: number;
  symmetry_pair?: string;
  arkit_driver_weights?: Record<string, number>;
}

export type GuessRegionConfidence = 'inferred_medium' | 'inferred_low' | 'template_fallback';

export interface GuessManifestEntry {
  region: string;
  observed: boolean;
  confidence: GuessRegionConfidence;
  reason: string;
  fallback_strategy: string;
  mitigation_hint: string;
}

export interface GuessManifest {
  schema: 1;
  subject_name: string;
  has_side_video: boolean;
  observed_regions: string[];
  guessed_regions: GuessManifestEntry[];
}

export interface ThreeJsFacePreviewDescriptor {
  schema: 1;
  runtime: 'threejs-offline';
  asset_glb: string;
  mesh_name: string;
  morph_target_dictionary: Record<string, number>;
  viseme_map: Record<string, Record<string, number>>;
  default_camera: { position: Vec3; target: Vec3; fov_deg: number };
  lighting_preset: 'three-point-portrait';
  controls: { orbit: boolean; viseme_tester: boolean; arkit_sliders: boolean };
}

export interface FaceRigBlueprint {
  schema: 1;
  pipeline: 'video-to-face-rig';
  blender_target: string;
  subject_name: string;
  clips: FaceVideoClipRef[];
  formats: FaceRigExportFormat[];
  visemes: ShapeKeyControllerSpec[];
  arkit_blendshapes: ShapeKeyControllerSpec[];
  total_shape_keys: number;
  guess_manifest: GuessManifest;
  exports: {
    threejs?: ThreeJsFacePreviewDescriptor;
    blend?: { script_file: string; output_blend: string; output_glb: string };
  };
}
