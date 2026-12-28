/**
 * Types, constants, byte-budget classifier, canonical digest, and OnSet
 * pbr-materials.js bridge descriptor for compact 12-channel offline PBR packs.
 * Clean-room MIT inspirations: IanCadle/synth-6k, tuzuminami/symplect3d.
 */
import crypto from 'node:crypto';
import { marshal, marshalIndent, sortedKeys } from '../gojson';

export const COMPACT_PBR_SCHEMA_VERSION = 1;
export const COMPACT_PBR_CHANNELS = [
  'albedo',
  'normal',
  'roughness',
  'metallic',
  'ao',
  'height',
  'emissive',
  'anisotropy',
  'cutout_sdf',
  'sheen',
  'clearcoat',
  'subsurface',
] as const;
export type CompactPbrChannelName = (typeof COMPACT_PBR_CHANNELS)[number];

export const PBR_TIER_BUDGET_BYTES = Object.freeze({
  micro: 5 * 1024,
  standard: 126 * 1024,
  hero: 523 * 1024,
});
export type CompactPbrDeclaredTier = keyof typeof PBR_TIER_BUDGET_BYTES;
export type CompactPbrBudgetTier = CompactPbrDeclaredTier | 'over_budget';

export const ONSET_PBR_PRESETS = [
  'brushed-metal',
  'anodized-aluminum',
  'matte-ceramic',
  'frosted-glass',
  'warm-wood',
  'concrete',
  'paper-grain',
  'fabric',
  'emissive-accent',
] as const;
export type OnSetPbrPresetName = (typeof ONSET_PBR_PRESETS)[number];
export type CompactPbrEncoding = 'png' | 'webp' | 'raw_u8' | 'raw_u16' | 'constant' | 'procedural';
export type CompactPbrColorSpace = 'srgb' | 'linear';

export interface CompactPbrChannelSpec {
  encoding: CompactPbrEncoding;
  bytes: number;
  color_space: CompactPbrColorSpace;
  file?: string;
  value?: number | string | readonly [number, number, number];
  scale?: number;
}

export interface CompactPbrPackManifest {
  schema_version: 1;
  id: string;
  name: string;
  seed: number | string;
  resolution: number;
  budget_tier: CompactPbrDeclaredTier;
  base_preset?: OnSetPbrPresetName;
  repeat?: readonly [number, number];
  channels: Record<CompactPbrChannelName, CompactPbrChannelSpec>;
}

export interface CompactPbrValidationResult {
  valid: boolean;
  totalBytes: number;
  classifiedTier: CompactPbrBudgetTier;
  declaredTier: CompactPbrDeclaredTier | null;
  digest: string;
  errors: string[];
  warnings: string[];
  manifest: CompactPbrPackManifest | null;
}

export interface OnSetPbrChannelBinding {
  channel: CompactPbrChannelName;
  slot: string;
  colorSpace: 'srgb' | 'linear';
  encoding: CompactPbrEncoding;
  bytes: number;
  file?: string;
  scale?: number;
}

export interface OnSetPbrBridgeDescriptor {
  runtimeModule: 'assets/runtime/stage/pbr-materials.js';
  preset: OnSetPbrPresetName;
  createPBRMaterialOverrides: {
    color: string;
    metalness: number;
    roughness: number;
    textureSize: number;
    seed: number | string;
    repeat: [number, number];
    proceduralAlbedo: boolean;
    microAO: boolean;
    anisotropy: number;
    clearcoat: number;
    sheen: number;
    emissive?: string;
    emissiveIntensity?: number;
    alphaTest?: number;
    thickness?: number;
  };
  channelBindings: OnSetPbrChannelBinding[];
}

export interface LoadedCompactPbrPack {
  manifestPath: string;
  manifest: CompactPbrPackManifest;
  validation: CompactPbrValidationResult;
  diskBytes: number;
  bridge: OnSetPbrBridgeDescriptor;
}

export const clampPbr = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Classifies total pack byte size against 5 KiB / 126 KiB / 523 KiB offline budgets. */
export function classifyPbrByteBudget(totalBytes: number): CompactPbrBudgetTier {
  if (!Number.isFinite(totalBytes) || totalBytes < 0) return 'over_budget';
  if (totalBytes <= PBR_TIER_BUDGET_BYTES.micro) return 'micro';
  if (totalBytes <= PBR_TIER_BUDGET_BYTES.standard) return 'standard';
  if (totalBytes <= PBR_TIER_BUDGET_BYTES.hero) return 'hero';
  return 'over_budget';
}

export function parsePbrColor(val: unknown): [number, number, number] {
  if (Array.isArray(val) && val.length === 3 && val.every((x) => typeof x === 'number' && Number.isFinite(x))) {
    const s = Math.max(val[0]!, val[1]!, val[2]!) > 1 ? 1 / 255 : 1;
    return [clampPbr(val[0]! * s, 0, 1), clampPbr(val[1]! * s, 0, 1), clampPbr(val[2]! * s, 0, 1)];
  }
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) {
    const h = val.trim().slice(1);
    return [
      Number.parseInt(h.slice(0, 2), 16) / 255,
      Number.parseInt(h.slice(2, 4), 16) / 255,
      Number.parseInt(h.slice(4, 6), 16) / 255,
    ];
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    const c = clampPbr(val, 0, 1);
    return [c, c, c];
  }
  return [0.72, 0.72, 0.72];
}

const rgbHex = (rgb: readonly [number, number, number], maxCh = 1): string =>
  '#' +
  rgb
    .map((c) =>
      Math.round(clampPbr(c, 0, maxCh) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');

function scalarValue(spec: CompactPbrChannelSpec, fallback = 0): number {
  if (typeof spec.value === 'number' && Number.isFinite(spec.value)) return spec.value;
  if (Array.isArray(spec.value) && spec.value.length === 3) {
    return (Number(spec.value[0]) + Number(spec.value[1]) + Number(spec.value[2])) / 3;
  }
  return fallback;
}

function canonicalizeManifest(m: CompactPbrPackManifest): Record<string, unknown> {
  const channels: Record<string, Record<string, unknown>> = {};
  for (const ch of COMPACT_PBR_CHANNELS) {
    const s = m.channels[ch];
    channels[ch] = sortedKeys({
      bytes: s.bytes,
      color_space: s.color_space,
      encoding: s.encoding,
      ...(s.file !== undefined ? { file: s.file } : {}),
      ...(s.scale !== undefined ? { scale: s.scale } : {}),
      ...(s.value !== undefined ? { value: s.value } : {}),
    });
  }
  return sortedKeys({
    ...(m.base_preset ? { base_preset: m.base_preset } : {}),
    budget_tier: m.budget_tier,
    channels,
    id: m.id,
    name: m.name,
    ...(m.repeat ? { repeat: [...m.repeat] } : {}),
    resolution: m.resolution,
    schema_version: m.schema_version,
    seed: m.seed,
  });
}

export const compactPbrDigest = (manifest: CompactPbrPackManifest): string =>
  crypto
    .createHash('sha256')
    .update(marshal(canonicalizeManifest(manifest)))
    .digest('hex');

export const serializeCompactPbrPack = (manifest: CompactPbrPackManifest): string =>
  marshalIndent(canonicalizeManifest(manifest)) + '\n';

const CHANNEL_SLOT_MAP: Record<CompactPbrChannelName, string> = {
  albedo: 'map',
  normal: 'normalMap',
  roughness: 'roughnessMap',
  metallic: 'metalnessMap',
  ao: 'aoMap',
  height: 'displacementMap',
  emissive: 'emissiveMap',
  anisotropy: 'anisotropyMap',
  cutout_sdf: 'alphaMap',
  sheen: 'sheenRoughnessMap',
  clearcoat: 'clearcoatMap',
  subsurface: 'thicknessMap',
};

function inferPreset(m: CompactPbrPackManifest): OnSetPbrPresetName {
  if (m.base_preset) return m.base_preset;
  if (scalarValue(m.channels.emissive) > 0.1 || m.channels.emissive.bytes > 0) return 'emissive-accent';
  if (scalarValue(m.channels.metallic) > 0.6) {
    return scalarValue(m.channels.clearcoat) > 0.15 ? 'anodized-aluminum' : 'brushed-metal';
  }
  if (scalarValue(m.channels.sheen) > 0.3) return 'fabric';
  return scalarValue(m.channels.roughness, 0.6) > 0.85 ? 'concrete' : 'matte-ceramic';
}

/** Builds a bridge descriptor compatible with assets/runtime/stage/pbr-materials.js createPBRMaterial(). */
export function toOnSetPbrBridgeDescriptor(manifest: CompactPbrPackManifest): OnSetPbrBridgeDescriptor {
  const emissiveVal = scalarValue(manifest.channels.emissive);
  const cutoutVal = scalarValue(manifest.channels.cutout_sdf);
  const subsurfVal = scalarValue(manifest.channels.subsurface);
  return {
    runtimeModule: 'assets/runtime/stage/pbr-materials.js',
    preset: inferPreset(manifest),
    createPBRMaterialOverrides: {
      color: rgbHex(parsePbrColor(manifest.channels.albedo.value), 0.92),
      metalness: clampPbr(scalarValue(manifest.channels.metallic, 0), 0, 1),
      roughness: clampPbr(scalarValue(manifest.channels.roughness, 0.6), 0.04, 1),
      textureSize: Math.round(clampPbr(manifest.resolution, 8, 512)),
      seed: manifest.seed,
      repeat: manifest.repeat ? [manifest.repeat[0], manifest.repeat[1]] : [1, 1],
      proceduralAlbedo: manifest.channels.albedo.encoding === 'procedural',
      microAO: manifest.channels.ao.encoding !== 'constant',
      anisotropy: clampPbr(scalarValue(manifest.channels.anisotropy, 0), 0, 1),
      clearcoat: clampPbr(scalarValue(manifest.channels.clearcoat, 0), 0, 1),
      sheen: clampPbr(scalarValue(manifest.channels.sheen, 0), 0, 1),
      ...(emissiveVal > 0 && typeof manifest.channels.emissive.value === 'string'
        ? { emissive: manifest.channels.emissive.value, emissiveIntensity: clampPbr(emissiveVal, 0, 4) }
        : {}),
      ...(cutoutVal > 0 ? { alphaTest: clampPbr(cutoutVal, 0, 1) } : {}),
      ...(subsurfVal > 0 ? { thickness: clampPbr(subsurfVal, 0, 4) } : {}),
    },
    channelBindings: COMPACT_PBR_CHANNELS.map((ch) => {
      const s = manifest.channels[ch];
      return {
        channel: ch,
        slot: CHANNEL_SLOT_MAP[ch],
        colorSpace: s.color_space,
        encoding: s.encoding,
        bytes: s.bytes,
        ...(s.file !== undefined ? { file: s.file } : {}),
        ...(s.scale !== undefined ? { scale: s.scale } : {}),
      };
    }),
  };
}
