/**
 * CC0 实录音效检索、声学质检与本地缓存引擎的类型、常量与严格许可证卫生策略。
 */
import type { SfxAcousticProfile, Toolchain } from '../mediaprobe';

export const DefaultSfxLicense: SfxLicenseFilter = 'cc0';
export const DefaultSfxLimit = 8;
export const MaxSfxLimit = 50;
export const DefaultSfxMaxBytes = 32 * 1024 * 1024;
export const DefaultSfxSearchTimeoutMs = 15_000;
export const DefaultSfxDownloadTimeoutMs = 30_000;
export const SfxCacheDirEnv = 'ONSET_SFX_CACHE_DIR';
export const SfxCreditsFile = 'sfx-credits.json';
export const SfxCacheAttributionFile = 'attribution.json';
export const SfxCacheIndexFile = 'index.json';
export const FreesoundApiKeyEnv = 'FREESOUND_API_KEY';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type SfxLicenseFilter = 'cc0' | 'by' | 'cc0,by';
export type SfxLicenseShort = 'CC0' | 'CC-BY' | 'CC-BY-NC' | 'Sampling+' | 'Unknown';
export type SfxProviderId = 'freesound' | string;
export type SfxSort =
  | 'score'
  | 'duration_asc'
  | 'duration_desc'
  | 'downloads_desc'
  | 'rating_desc'
  | 'created_desc'
  | 'created_asc';

/** 许可证合规错误：试图检索或下载不符合当前许可策略（默认 cc0）的音效。 */
export class SfxLicenseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SfxLicenseError';
  }
}

/** 离线、超时、代理失败或远端限流错误（永不导致离线构建崩溃）。 */
export class SfxNetworkError extends Error {
  constructor(
    message: string,
    readonly code: 'offline' | 'timeout' | 'rate_limit' | 'auth' | 'http' | 'parse' = 'offline',
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'SfxNetworkError';
  }
}

export interface SfxItem {
  id: string;
  provider: SfxProviderId;
  provider_id: string;
  name: string;
  duration_seconds: number;
  author: string;
  license: string;
  license_short: SfxLicenseShort;
  attribution: string;
  attribution_required: boolean;
  source_url: string;
  preview_url: string;
  preview_hq_mp3?: string;
  preview_hq_ogg?: string;
  preview_lq_mp3?: string;
  download_url?: string;
  tags: string[];
  description: string;
}

export interface AcousticTaxonomyMatch {
  cue: string;
  search_query: string;
  category: string;
  recommended_min_duration?: number;
  recommended_max_duration?: number;
}

export interface ResolvedAcousticQuery {
  original_query: string;
  search_query: string;
  matched?: AcousticTaxonomyMatch;
}

export interface SfxProviderSearchRequest {
  query: string;
  license: SfxLicenseFilter;
  minDuration?: number;
  maxDuration?: number;
  limit: number;
  page: number;
  sort: SfxSort;
  apiKey?: string;
  baseUrl?: string;
  publicBaseUrl?: string;
  env?: Record<string, string | undefined>;
  fetch?: FetchLike;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SfxProviderSearchResponse {
  mode: 'api' | 'public';
  count: number;
  results: SfxItem[];
}

export interface SfxProviderFetchRequest {
  providerId: string;
  apiKey?: string;
  baseUrl?: string;
  publicBaseUrl?: string;
  env?: Record<string, string | undefined>;
  fetch?: FetchLike;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SfxProvider {
  readonly id: SfxProviderId;
  readonly prefix: string;
  search(req: SfxProviderSearchRequest): Promise<SfxProviderSearchResponse>;
  fetchItem(req: SfxProviderFetchRequest): Promise<SfxItem>;
}

export interface SfxCacheIndexEntry {
  item: SfxItem;
  raw_file?: string;
  normalized_file?: string;
  trimmed_normalized_file?: string;
  attribution_file?: string;
  sha256?: string;
  acoustic?: SfxAcousticProfile;
  updated_at: string;
}

export interface SfxCacheIndex {
  version: 1;
  entries: Record<string, SfxCacheIndexEntry>;
}

export interface SfxCacheAttribution {
  version: 1;
  id: string;
  provider: SfxProviderId;
  name: string;
  author: string;
  license: string;
  license_short: SfxLicenseShort;
  attribution_required: boolean;
  attribution: string;
  source_url: string;
  preview_url: string;
  sha256: string;
  cached_at: string;
}

export interface SfxCreditEntry {
  id: string;
  provider: SfxProviderId;
  name: string;
  file: string;
  license: string;
  license_short: SfxLicenseShort;
  author: string;
  source_url: string;
  attribution: string;
  attribution_required: boolean;
  normalized: boolean;
  trimmed_silence: boolean;
  sha256: string;
  duration_seconds: number;
  integrated_lufs: number | null;
  true_peak_dbtp: number | null;
  fetched_at: string;
}

export interface SfxCreditsLedger {
  version: 1;
  entries: SfxCreditEntry[];
}

export interface SfxSearchOptions {
  query: string;
  provider?: SfxProviderId;
  license?: string;
  minDuration?: number;
  maxDuration?: number;
  limit?: number;
  page?: number;
  sort?: SfxSort;
  apiKey?: string;
  baseUrl?: string;
  publicBaseUrl?: string;
  cacheDir?: string;
  env?: Record<string, string | undefined>;
  fetch?: FetchLike;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SfxSearchResult {
  query: string;
  resolved_query: string;
  taxonomy_match?: AcousticTaxonomyMatch;
  provider: SfxProviderId;
  mode: 'api' | 'public';
  license: SfxLicenseFilter;
  min_duration?: number;
  max_duration?: number;
  page: number;
  limit: number;
  count: number;
  results: SfxItem[];
  cache_index_path?: string;
}

export interface SfxGetOptions {
  ids: readonly string[];
  outDir: string;
  license?: string;
  normalize?: boolean;
  trimSilence?: boolean;
  silenceThresholdDb?: number;
  targetLufs?: number;
  ceilingDb?: number;
  name?: string;
  maxBytes?: number;
  apiKey?: string;
  baseUrl?: string;
  publicBaseUrl?: string;
  cacheDir?: string;
  toolchain?: Toolchain;
  env?: Record<string, string | undefined>;
  fetch?: FetchLike;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SfxFetchedItem {
  id: string;
  name: string;
  file: string;
  file_path: string;
  cache_file: string;
  attribution_file: string;
  from_cache: boolean;
  normalized: boolean;
  trimmed_silence: boolean;
  applied_gain_db: number;
  license_short: SfxLicenseShort;
  attribution_required: boolean;
  attribution: string;
  source_url: string;
  author: string;
  sha256: string;
  acoustic?: SfxAcousticProfile;
}

export interface SfxGetResult {
  out_dir: string;
  credits_path: string;
  license_policy: SfxLicenseFilter;
  items: SfxFetchedItem[];
}

export interface ParsedSfxId {
  provider: SfxProviderId;
  prefix: string;
  provider_id: string;
  canonical: string;
  cache_key: string;
}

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
