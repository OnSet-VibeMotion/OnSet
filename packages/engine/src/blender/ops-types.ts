/**
 * Clean-room type definitions and bounds for declarative Blender JSON ops.
 * Workflow inspired by sixtysevenlf/dsh-blender-plugin (BSD-3-Clause); no source copied.
 */
import type { BlenderDenoisePreset, BlenderDevicePreset } from './device-presets';

export const BlenderOpSchemaVersion = 1;
export const BlenderOpFamilies = [
  'scene',
  'mesh',
  'transform',
  'material',
  'light',
  'camera',
  'modifier',
  'rig',
  'animation',
  'export',
] as const;
export type BlenderOpFamily = (typeof BlenderOpFamilies)[number];
export type Vec3 = [number, number, number];
export type Rgb = [number, number, number];
export type Rgba = [number, number, number, number];

export const MaxOpsPerBatch = 512;
export const MaxSafeDimension = 10_000;
export const MaxSafeCoord = 100_000;
export const MaxNameLength = 63;
export const MaxSubdivLevels = 6;
export const MaxMeshSegments = 256;

export const RenderEngines = ['CYCLES', 'BLENDER_EEVEE', 'BLENDER_WORKBENCH'] as const;
export const Primitives = ['cube', 'uv_sphere', 'cylinder', 'cone', 'plane', 'torus'] as const;
export const LightTypes = ['POINT', 'SUN', 'SPOT', 'AREA'] as const;
export const ModifierTypes = ['BEVEL', 'SUBSURF', 'SOLIDIFY', 'ARRAY', 'MIRROR', 'BOOLEAN'] as const;
export const Axes = ['X', 'Y', 'Z'] as const;
export const BoolOps = ['DIFFERENCE', 'UNION', 'INTERSECT'] as const;
export const BindModes = ['AUTOMATIC', 'EMPTY_GROUPS'] as const;
export const KeyProps = ['location', 'rotation_deg', 'scale'] as const;
export const InterpModes = ['LINEAR', 'BEZIER', 'CONSTANT'] as const;

export interface ArmatureBoneSpec {
  name: string;
  head: Vec3;
  tail: Vec3;
  parent?: string;
  connected?: boolean;
}

export type BlenderOp =
  | { op: 'scene.reset'; clear_default?: boolean }
  | {
      op: 'scene.configure';
      engine?: (typeof RenderEngines)[number];
      resolution?: [number, number];
      fps?: number;
      frame_start?: number;
      frame_end?: number;
      samples?: number;
      transparent?: boolean;
      device?: BlenderDevicePreset;
      denoise?: BlenderDenoisePreset;
    }
  | {
      op: 'mesh.primitive';
      name: string;
      primitive: (typeof Primitives)[number];
      size?: number;
      radius?: number;
      depth?: number;
      segments?: number;
      rings?: number;
      location?: Vec3;
      rotation_deg?: Vec3;
      scale?: Vec3;
    }
  | { op: 'mesh.shade'; target: string; smooth: boolean }
  | { op: 'mesh.delete'; target: string }
  | { op: 'transform.set'; target: string; location?: Vec3; rotation_deg?: Vec3; scale?: Vec3 }
  | { op: 'transform.parent'; child: string; parent: string; keep_transform?: boolean }
  | {
      op: 'material.create_pbr';
      name: string;
      base_color?: Rgba;
      metallic?: number;
      roughness?: number;
      ior?: number;
      emission_color?: Rgba;
      emission_strength?: number;
    }
  | { op: 'material.assign'; target: string; material: string; slot?: number }
  | {
      op: 'light.create';
      name: string;
      light_type: (typeof LightTypes)[number];
      energy?: number;
      color?: Rgb;
      size?: number;
      location?: Vec3;
      rotation_deg?: Vec3;
    }
  | {
      op: 'camera.create';
      name: string;
      lens_mm?: number;
      sensor_width_mm?: number;
      clip_start?: number;
      clip_end?: number;
      location?: Vec3;
      rotation_deg?: Vec3;
      target_point?: Vec3;
      set_active?: boolean;
    }
  | {
      op: 'modifier.add';
      target: string;
      name: string;
      modifier_type: (typeof ModifierTypes)[number];
      width?: number;
      segments?: number;
      levels?: number;
      render_levels?: number;
      thickness?: number;
      count?: number;
      offset?: Vec3;
      axis?: (typeof Axes)[number];
      operation?: (typeof BoolOps)[number];
      object?: string;
      apply?: boolean;
    }
  | { op: 'rig.create_armature'; name: string; bones: ArmatureBoneSpec[]; location?: Vec3 }
  | { op: 'rig.bind_mesh'; mesh: string; armature: string; mode?: (typeof BindModes)[number] }
  | {
      op: 'animation.keyframe';
      target: string;
      frame: number;
      property: (typeof KeyProps)[number];
      value: Vec3;
      interpolation?: (typeof InterpModes)[number];
    }
  | { op: 'export.glb'; path: string; objects?: string[]; apply_modifiers?: boolean }
  | { op: 'export.blend'; path: string };

export interface BlenderOpBatch {
  version: 1;
  name?: string;
  ops: BlenderOp[];
}

export interface BlenderOpDryRunStep {
  index: number;
  op: BlenderOp['op'];
  family: BlenderOpFamily;
  target?: string;
}

export interface BlenderOpDryRunPlan {
  version: 1;
  valid: true;
  batch_name?: string;
  op_count: number;
  families: BlenderOpFamily[];
  steps: BlenderOpDryRunStep[];
  outputs: string[];
}
