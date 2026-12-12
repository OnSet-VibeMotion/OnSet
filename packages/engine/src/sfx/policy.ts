/**
 * SFX 许可证合规策略与规范 ID 解析校验。
 */
import {
  DefaultSfxLicense,
  type ParsedSfxId,
  SfxLicenseError,
  type SfxLicenseFilter,
  type SfxLicenseShort,
} from './types';

const ProviderIdRe = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PrefixRe = /^[a-z][a-z0-9]{0,15}$/;

/** 将许可证 URL 或文本严格规整为受控标签；非商用优先识别，无法确认时一律标 Unknown。 */
export function normalizeLicenseShort(raw: string): SfxLicenseShort {
  const lower = raw.trim().toLowerCase();
  if (!lower) return 'Unknown';
  if (lower.includes('by-nc') || lower.includes('noncommercial') || lower === 'cc-by-nc' || lower === 'nc') {
    return 'CC-BY-NC';
  }
  if (lower.includes('sampling+')) return 'Sampling+';
  if (
    lower.includes('publicdomain/zero') ||
    lower.includes('zero/1.0') ||
    lower.includes('creative commons 0') ||
    lower === 'cc0' ||
    lower === 'cc-0'
  ) {
    return 'CC0';
  }
  if (lower.includes('/licenses/by/') || lower.includes('attribution') || lower === 'cc-by' || lower === 'by') {
    return 'CC-BY';
  }
  return 'Unknown';
}

/** 解析并校验严格许可证过滤参数：默认 cc0，仅允许 cc0 / by / cc0,by。 */
export function parseLicenseFilter(raw?: string): SfxLicenseFilter {
  if (!raw || raw.trim() === '') return DefaultSfxLicense;
  const parts = raw
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return DefaultSfxLicense;

  let hasCc0 = false;
  let hasBy = false;
  for (const part of parts) {
    if (part === 'cc0' || part === 'cc-0' || part === 'creative commons 0') {
      hasCc0 = true;
    } else if (part === 'by' || part === 'cc-by' || part === 'ccby' || part === 'attribution') {
      hasBy = true;
    } else {
      throw new SfxLicenseError(
        `不支持或非商用的许可证过滤值「${raw}」：仅允许 cc0（默认，公有领域）、by（CC-BY 署名）或 cc0,by。`,
      );
    }
  }
  if (hasCc0 && hasBy) return 'cc0,by';
  return hasBy ? 'by' : 'cc0';
}

/** 检索阶段严格许可证判定：cc0 仅放行 CC0；by 放行 CC-BY；cc0,by 放行 CC0 与 CC-BY。 */
export function isLicenseAllowedForSearch(license: SfxLicenseShort, filter: SfxLicenseFilter): boolean {
  if (filter === 'cc0') return license === 'CC0';
  if (filter === 'by') return license === 'CC-BY';
  return license === 'CC0' || license === 'CC-BY';
}

/** 下载阶段严格许可证判定：cc0 严禁静默下载 CC-BY/NC/Unknown；by 允许 CC-BY 与更宽松的 CC0。 */
export function isLicenseAllowedForDownload(license: SfxLicenseShort, filter: SfxLicenseFilter): boolean {
  if (filter === 'cc0') return license === 'CC0';
  return license === 'CC0' || license === 'CC-BY';
}

/** 构造规范归属说明文本。 */
export function formatAttribution(item: {
  name: string;
  author: string;
  license_short: SfxLicenseShort;
  source_url: string;
}): string {
  return `"${item.name}" by ${item.author} (${item.license_short}) - ${item.source_url}`;
}

/** 构造规范化音效 ID（如 fs:12345）。 */
export function canonicalSfxId(prefix: string, providerId: string): string {
  return `${prefix}:${providerId}`;
}

/** 解析并安全校验音效 ID（支持 fs:12345 或纯数字 12345，拒绝路径穿越与非法字符）。 */
export function parseCanonicalSfxId(raw: string): ParsedSfxId {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    throw new Error(`非法音效 ID（禁止空值或路径字符）：${raw}`);
  }
  if (/^\d+$/.test(trimmed)) {
    return {
      provider: 'freesound',
      prefix: 'fs',
      provider_id: trimmed,
      canonical: `fs:${trimmed}`,
      cache_key: `fs-${trimmed}`,
    };
  }
  const colon = trimmed.indexOf(':');
  if (colon <= 0 || colon === trimmed.length - 1) {
    throw new Error(`无效音效 ID 格式「${raw}」：请使用 fs:<数字ID> 或纯数字 Freesound ID`);
  }
  const prefix = trimmed.slice(0, colon).toLowerCase();
  const providerId = trimmed.slice(colon + 1);
  if (!PrefixRe.test(prefix) || !ProviderIdRe.test(providerId)) {
    throw new Error(`无效音效 ID「${raw}」：仅允许字母、数字、连字符与下划线`);
  }
  if (prefix === 'fs' && !/^\d+$/.test(providerId)) {
    throw new Error(`Freesound 音效 ID 必须是正整数，收到：${raw}`);
  }
  const provider = prefix === 'fs' ? 'freesound' : prefix;
  return {
    provider,
    prefix,
    provider_id: providerId,
    canonical: `${prefix}:${providerId}`,
    cache_key: `${prefix}-${providerId.toLowerCase()}`,
  };
}
