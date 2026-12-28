/**
 * Validation and disk loader for deterministic offline compact 12-channel PBR packs.
 * Clean-room MIT inspirations: IanCadle/synth-6k, tuzuminami/symplect3d.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  COMPACT_PBR_CHANNELS,
  COMPACT_PBR_SCHEMA_VERSION,
  type CompactPbrBudgetTier,
  type CompactPbrChannelName,
  type CompactPbrChannelSpec,
  type CompactPbrColorSpace,
  type CompactPbrDeclaredTier,
  type CompactPbrEncoding,
  type CompactPbrPackManifest,
  type CompactPbrValidationResult,
  classifyPbrByteBudget,
  compactPbrDigest,
  type LoadedCompactPbrPack,
  ONSET_PBR_PRESETS,
  type OnSetPbrBridgeDescriptor,
  type OnSetPbrChannelBinding,
  type OnSetPbrPresetName,
  PBR_TIER_BUDGET_BYTES,
  parsePbrColor,
  serializeCompactPbrPack,
  toOnSetPbrBridgeDescriptor,
} from './compact-pbr-types';

export type {
  CompactPbrBudgetTier,
  CompactPbrChannelName,
  CompactPbrChannelSpec,
  CompactPbrColorSpace,
  CompactPbrDeclaredTier,
  CompactPbrEncoding,
  CompactPbrPackManifest,
  CompactPbrValidationResult,
  LoadedCompactPbrPack,
  OnSetPbrBridgeDescriptor,
  OnSetPbrChannelBinding,
  OnSetPbrPresetName,
};
export {
  COMPACT_PBR_CHANNELS,
  COMPACT_PBR_SCHEMA_VERSION,
  classifyPbrByteBudget,
  compactPbrDigest,
  ONSET_PBR_PRESETS,
  PBR_TIER_BUDGET_BYTES,
  serializeCompactPbrPack,
  toOnSetPbrBridgeDescriptor,
};

const VALID_ENCODINGS = new Set<CompactPbrEncoding>(['png', 'webp', 'raw_u8', 'raw_u16', 'constant', 'procedural']);
const VALID_COLOR_SPACES = new Set<CompactPbrColorSpace>(['srgb', 'linear']);
const VALID_PRESETS = new Set<string>(ONSET_PBR_PRESETS);
const isPow2 = (n: number): boolean => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

function isSafeRelativeOfflinePath(file: string): boolean {
  if (!file || file.includes('\0') || file.includes('\\') || /^(?:https?:|data:|file:|ftp:)/i.test(file)) return false;
  if (path.posix.isAbsolute(file) || path.win32.isAbsolute(file)) return false;
  return file.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/** Validates a 12-channel offline compact PBR material pack manifest and its byte budget. */
export function validateCompactPbrPack(raw: unknown): CompactPbrValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      valid: false,
      totalBytes: 0,
      classifiedTier: 'over_budget',
      declaredTier: null,
      digest: '',
      errors: ['PBR 材质包清单必须是 JSON 对象'],
      warnings,
      manifest: null,
    };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema_version !== COMPACT_PBR_SCHEMA_VERSION) {
    errors.push(`schema_version 必须为 ${COMPACT_PBR_SCHEMA_VERSION}`);
  }
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!id) errors.push('缺少有效的 id');
  if (!name) errors.push('缺少有效的 name');
  const seed =
    typeof obj.seed === 'number' && Number.isFinite(obj.seed)
      ? obj.seed
      : typeof obj.seed === 'string' && obj.seed.length > 0
        ? obj.seed
        : null;
  if (seed === null) errors.push('seed 必须是有限数字或非空字符串');
  const resolution = typeof obj.resolution === 'number' ? obj.resolution : NaN;
  if (!isPow2(resolution) || resolution < 8 || resolution > 2048) {
    errors.push('resolution 必须是 [8, 2048] 范围内的 2 的幂');
  }
  const declaredTier =
    typeof obj.budget_tier === 'string' && Object.hasOwn(PBR_TIER_BUDGET_BYTES, obj.budget_tier)
      ? (obj.budget_tier as CompactPbrDeclaredTier)
      : null;
  if (!declaredTier) errors.push('budget_tier 必须为 micro | standard | hero');
  let basePreset: OnSetPbrPresetName | undefined;
  if (obj.base_preset !== undefined) {
    if (typeof obj.base_preset !== 'string' || !VALID_PRESETS.has(obj.base_preset)) {
      errors.push(`未知 base_preset：${String(obj.base_preset)}`);
    } else {
      basePreset = obj.base_preset as OnSetPbrPresetName;
    }
  }
  let repeat: [number, number] | undefined;
  if (obj.repeat !== undefined) {
    if (
      !Array.isArray(obj.repeat) ||
      obj.repeat.length !== 2 ||
      !obj.repeat.every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0)
    ) {
      errors.push('repeat 必须是包含 2 个正有限数字的数组');
    } else {
      repeat = [obj.repeat[0] as number, obj.repeat[1] as number];
    }
  }
  const rawCh =
    obj.channels && typeof obj.channels === 'object' && !Array.isArray(obj.channels)
      ? (obj.channels as Record<string, unknown>)
      : null;
  const channels = {} as Record<CompactPbrChannelName, CompactPbrChannelSpec>;
  let totalBytes = 0;
  if (!rawCh) {
    errors.push('缺少 channels 对象（必须包含全部 12 通道）');
  } else {
    for (const ch of COMPACT_PBR_CHANNELS) {
      const entry = rawCh[ch];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        errors.push(`缺少通道 ${ch}`);
        continue;
      }
      const s = entry as Record<string, unknown>;
      const encoding = s.encoding as CompactPbrEncoding;
      const colorSpace = s.color_space as CompactPbrColorSpace;
      const bytes = typeof s.bytes === 'number' && Number.isInteger(s.bytes) && s.bytes >= 0 ? s.bytes : -1;
      if (!VALID_ENCODINGS.has(encoding)) errors.push(`通道 ${ch} 的 encoding 无效：${String(s.encoding)}`);
      if (!VALID_COLOR_SPACES.has(colorSpace)) errors.push(`通道 ${ch} 的 color_space 无效：${String(s.color_space)}`);
      if (bytes < 0) errors.push(`通道 ${ch} 的 bytes 必须是非负整数`);
      else totalBytes += bytes;
      let file: string | undefined;
      if (s.file !== undefined) {
        if (typeof s.file !== 'string' || !isSafeRelativeOfflinePath(s.file)) {
          errors.push(`通道 ${ch} 的 file 必须是安全的离线相对路径：${String(s.file)}`);
        } else {
          file = s.file;
        }
      } else if (encoding !== 'constant' && encoding !== 'procedural') {
        errors.push(`通道 ${ch} 使用 ${encoding} 编码时必须提供离线相对 file 路径`);
      }
      channels[ch] = {
        encoding,
        bytes: Math.max(0, bytes),
        color_space: colorSpace,
        ...(file !== undefined ? { file } : {}),
        ...(s.value !== undefined ? { value: s.value as CompactPbrChannelSpec['value'] } : {}),
        ...(typeof s.scale === 'number' && Number.isFinite(s.scale) ? { scale: s.scale } : {}),
      };
    }
    if (channels.albedo?.value !== undefined) {
      const rgb = parsePbrColor(channels.albedo.value);
      if (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.92) {
        warnings.push('albedo 亮度超过 0.92，桥接时将钳制至 <= 0.92');
      }
    }
    if (channels.roughness && typeof channels.roughness.value === 'number' && channels.roughness.value < 0.04) {
      warnings.push('roughness 低于 0.04，桥接时将钳制至 >= 0.04');
    }
  }
  const classifiedTier = classifyPbrByteBudget(totalBytes);
  if (classifiedTier === 'over_budget') {
    errors.push(`总字节数 ${totalBytes} 超过 hero 上限 ${PBR_TIER_BUDGET_BYTES.hero} B`);
  }
  if (declaredTier && totalBytes > PBR_TIER_BUDGET_BYTES[declaredTier]) {
    errors.push(`总字节数 ${totalBytes} 超过声明档位 ${declaredTier} 上限 ${PBR_TIER_BUDGET_BYTES[declaredTier]} B`);
  }
  const manifest: CompactPbrPackManifest | null =
    errors.length === 0 && seed !== null && declaredTier
      ? {
          schema_version: 1,
          id,
          name,
          seed,
          resolution,
          budget_tier: declaredTier,
          ...(basePreset ? { base_preset: basePreset } : {}),
          ...(repeat ? { repeat } : {}),
          channels,
        }
      : null;
  return {
    valid: errors.length === 0,
    totalBytes,
    classifiedTier,
    declaredTier,
    digest: manifest ? compactPbrDigest(manifest) : '',
    errors,
    warnings,
    manifest,
  };
}

/** Loads a compact PBR pack manifest from disk, verifying offline file containment and actual byte budgets. */
export function loadCompactPbrPack(manifestPath: string): LoadedCompactPbrPack {
  const resolvedPath = path.resolve(manifestPath);
  const rootDir = fs.realpathSync(path.dirname(resolvedPath));
  const validation = validateCompactPbrPack(JSON.parse(fs.readFileSync(resolvedPath, 'utf8')) as unknown);
  if (!validation.valid || !validation.manifest) {
    throw new Error(`Compact PBR pack validation failed: ${validation.errors.join('; ')}`);
  }
  const manifest = validation.manifest;
  let diskBytes = 0;
  for (const ch of COMPACT_PBR_CHANNELS) {
    const file = manifest.channels[ch].file;
    if (!file) continue;
    const candidate = path.resolve(rootDir, file);
    if (!fs.existsSync(candidate)) throw new Error(`PBR channel "${ch}" missing file: ${file}`);
    const real = fs.realpathSync(candidate);
    if (real !== rootDir && !real.startsWith(rootDir + path.sep)) {
      throw new Error(`PBR channel "${ch}" escapes pack directory: ${file}`);
    }
    const stat = fs.statSync(real);
    if (!stat.isFile()) throw new Error(`PBR channel "${ch}" is not a regular file: ${file}`);
    diskBytes += stat.size;
  }
  if (diskBytes > PBR_TIER_BUDGET_BYTES[manifest.budget_tier]) {
    throw new Error(
      `Compact PBR pack actual disk bytes ${diskBytes} exceed ${manifest.budget_tier} budget ${PBR_TIER_BUDGET_BYTES[manifest.budget_tier]}`,
    );
  }
  return {
    manifestPath: resolvedPath,
    manifest,
    validation,
    diskBytes,
    bridge: toOnSetPbrBridgeDescriptor(manifest),
  };
}
