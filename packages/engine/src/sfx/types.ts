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
  /** 按完整处理配置键（normalize/trim/targetLufs/ceilingDb/silenceThresholdDb）隔离的缓存 WAV 相对路径。 */
  processed_files?: Record<string, string>;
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

export {
  canonicalSfxId,
  formatAttribution,
  isLicenseAllowedForDownload,
  isLicenseAllowedForSearch,
  normalizeLicenseShort,
  parseCanonicalSfxId,
  parseLicenseFilter,
} from './policy';
