/**
 * Clean-room metric stage planning inspired by TiElixir/blender-anything and garycaogan/gary-hometown-3d (MIT).
 * MIT attributions: Copyright (c) 2026 BLENDER-ANYTHING contributors; Copyright (c) 2026 Gary (曹淦).
 * Upstream projects: https://github.com/TiElixir/blender-anything and https://github.com/garycaogan/gary-hometown-3d.
 * Independently implemented; no upstream source code was copied.
 */
import { compareBytes } from '../../gojson';
import { finiteTuple, positiveDimension, type Vec3 } from './types';

export type AnchorConfidence = 'measured' | 'inferred' | 'estimated';
export type StageLightType = 'point' | 'area' | 'spot' | 'sun';

export interface StageRoomInput {
  widthM: number;
  depthM: number;
  heightM: number;
}

export interface StageAnchorInput {
  id: string;
  kind: string;
  dimensionM: number;
  toleranceM: number;
  confidence: AnchorConfidence;
  worldPos: Vec3;
  sizeM: Vec3;
}

export interface StageLightInput {
  id: string;
  type: StageLightType;
  worldPos: Vec3;
  colorHex: string;
  energy: number;
}

export interface Stage3dInput {
  room?: StageRoomInput;
  anchors: StageAnchorInput[];
  lights?: StageLightInput[];
}

export interface StageRoomPlan {
  width_m: number;
  depth_m: number;
  height_m: number;
  floor_z_m: 0;
}

export interface StageAnchorPlan {
  id: string;
  kind: string;
  dimension_m: number;
  tolerance_m: number;
  confidence: AnchorConfidence;
  world_pos: Vec3;
  size_m: Vec3;
  bounds_min: Vec3;
  bounds_max: Vec3;
}

export interface StageLightPlan {
  id: string;
  type: StageLightType;
  world_pos: Vec3;
  color_hex: string;
  energy: number;
}

export interface Stage3dPlan {
  schema_version: 1;
  kind: 'onset-mimic-stage3d-plan';
  units: 'meters';
  coordinate_system: 'right-handed-z-up';
  anchor_position: 'center';
  room?: StageRoomPlan;
  anchors: StageAnchorPlan[];
  lights: StageLightPlan[];
  floor_plan: {
    origin: Vec3;
    anchors: Array<Pick<StageAnchorPlan, 'id' | 'world_pos' | 'size_m' | 'bounds_min' | 'bounds_max'>>;
  };
}

export interface Stage3dLightsDocument {
  schema_version: 1;
  kind: 'onset-mimic-stage3d-lights';
  units: 'meters';
  lights: StageLightPlan[];
}

function validId(value: string, label: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value)) {
    throw new Error(`${label} 必须以字母开头，且只含字母、数字、点、下划线或连字符（最多 64 字符）`);
  }
  return value;
}

function roomOf(input: StageRoomInput | undefined): StageRoomPlan | undefined {
  if (!input) return undefined;
  return {
    width_m: positiveDimension(input.widthM, 'room.widthM'),
    depth_m: positiveDimension(input.depthM, 'room.depthM'),
    height_m: positiveDimension(input.heightM, 'room.heightM'),
    floor_z_m: 0,
  };
}

function anchorOf(input: StageAnchorInput): StageAnchorPlan {
  const worldPos = finiteTuple<Vec3>(input.worldPos, 3, `anchor ${input.id} worldPos`);
  const sizeM = finiteTuple<Vec3>(input.sizeM, 3, `anchor ${input.id} sizeM`).map((value, index) =>
    positiveDimension(value, `anchor ${input.id} sizeM[${index}]`),
  ) as Vec3;
  if (!['measured', 'inferred', 'estimated'].includes(input.confidence))
    throw new Error(`anchor ${input.id} confidence 非法`);
  if (!Number.isFinite(input.toleranceM) || input.toleranceM < 0)
    throw new Error(`anchor ${input.id} toleranceM 必须是非负有限数字`);
  const kind = input.kind.trim();
  if (!kind || kind.length > 64) throw new Error(`anchor ${input.id} kind 不能为空且不能超过 64 字符`);
  return {
    id: validId(input.id, `anchor ${input.id} id`),
    kind,
    dimension_m: positiveDimension(input.dimensionM, `anchor ${input.id} dimensionM`),
    tolerance_m: input.toleranceM,
    confidence: input.confidence,
    world_pos: worldPos,
    size_m: sizeM,
    bounds_min: worldPos.map((value, axis) => value - sizeM[axis]! / 2) as Vec3,
    bounds_max: worldPos.map((value, axis) => value + sizeM[axis]! / 2) as Vec3,
  };
}

function lightOf(input: StageLightInput): StageLightPlan {
  if (!['point', 'area', 'spot', 'sun'].includes(input.type))
    throw new Error(`light ${input.id} type 必须是 point/area/spot/sun`);
  if (!/^#[0-9a-fA-F]{6}$/.test(input.colorHex)) throw new Error(`light ${input.id} colorHex 必须是 #rrggbb`);
  return {
    id: validId(input.id, `light ${input.id} id`),
    type: input.type,
    world_pos: finiteTuple<Vec3>(input.worldPos, 3, `light ${input.id} worldPos`),
    color_hex: input.colorHex.toLowerCase(),
    energy: positiveDimension(input.energy, `light ${input.id} energy`),
  };
}

export function buildStage3dPlan(input: Stage3dInput): Stage3dPlan {
  if (!input || !Array.isArray(input.anchors)) throw new Error('stage3d input.anchors 必须是数组');
  const room = roomOf(input.room);
  const anchors = input.anchors.map(anchorOf).sort((a, b) => compareBytes(a.id, b.id));
  const lights = (input.lights ?? []).map(lightOf).sort((a, b) => compareBytes(a.id, b.id));
  const ids = new Set<string>();
  for (const item of [...anchors, ...lights]) {
    if (ids.has(item.id)) throw new Error(`stage3d id 重复：${item.id}`);
    ids.add(item.id);
  }
  return {
    schema_version: 1,
    kind: 'onset-mimic-stage3d-plan',
    units: 'meters',
    coordinate_system: 'right-handed-z-up',
    anchor_position: 'center',
    ...(room ? { room } : {}),
    anchors,
    lights,
    floor_plan: {
      origin: [0, 0, 0],
      anchors: anchors.map((anchor) => ({
        id: anchor.id,
        world_pos: anchor.world_pos,
        size_m: anchor.size_m,
        bounds_min: anchor.bounds_min,
        bounds_max: anchor.bounds_max,
      })),
    },
  };
}

export function stage3dLightsDocument(plan: Stage3dPlan): Stage3dLightsDocument {
  return { schema_version: 1, kind: 'onset-mimic-stage3d-lights', units: 'meters', lights: plan.lights };
}
