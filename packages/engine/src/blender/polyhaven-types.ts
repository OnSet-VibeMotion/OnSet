/** Shared types, constants, and URL/argument guards for the Poly Haven CC0 client. */
import os from 'node:os';
import path from 'node:path';

export const PolyHavenUserAgent = 'OnSet-VibeMotion/1.0 (https://github.com/OnSet-VibeMotion/OnSet)';
export const PolyHavenAllowedHosts: ReadonlySet<string> = new Set(['api.polyhaven.com', 'dl.polyhaven.org']);
export const DefaultPolyHavenTimeoutMs = 30_000;
export const DefaultPolyHavenMaxBytes = 512 * 1024 * 1024;

export type PolyHavenAssetType = 'hdri' | 'texture' | 'model';
export type PolyHavenFetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface PolyHavenAssetSummary {
  id: string;
  name: string;
  type: PolyHavenAssetType;
  categories: string[];
  tags: string[];
  downloadCount: number;
  license: 'CC0-1.0';
  pageUrl: string;
}

export interface PolyHavenSearchResult {
  query: string;
  type: PolyHavenAssetType;
  totalMatched: number;
  items: PolyHavenAssetSummary[];
}

export interface PolyHavenCachedFile {
  role: string;
  filename: string;
  relativePath?: string;
  sha256: string;
  bytes: number;
  sourceUrl: string;
  objectPath: string;
}

export interface PolyHavenManifestEntry {
  key: string;
  id: string;
  type: PolyHavenAssetType;
  resolution: string;
  license: 'CC0-1.0';
  sha256: string;
  sourceUrl: string;
  fetchedAt: string;
  files: PolyHavenCachedFile[];
}

export interface PolyHavenFetchedAsset {
  ok: true;
  cached: boolean;
  id: string;
  type: PolyHavenAssetType;
  resolution: string;
  license: 'CC0-1.0';
  sha256: string;
  sourceUrl: string;
  fetchedAt: string;
  cacheDir: string;
  manifestPath: string;
  primaryFile: string;
  files: PolyHavenCachedFile[];
}

export interface SearchPolyHavenOptions {
  type?: PolyHavenAssetType | string;
  limit?: number;
  timeoutMs?: number;
  userAgent?: string;
  fetchFn?: PolyHavenFetchFn;
  signal?: AbortSignal;
}

export interface FetchPolyHavenOptions extends Omit<SearchPolyHavenOptions, 'limit'> {
  type: PolyHavenAssetType | string;
  resolution?: string;
  format?: string;
  cacheDir?: string;
  force?: boolean;
  maxBytes?: number;
  now?: () => Date;
}

export function assertAllowedPolyHavenUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch (err) {
    throw new Error(`Invalid Poly Haven URL: ${raw}`, { cause: err });
  }
  if (url.protocol !== 'https:') throw new Error(`Poly Haven URL must use HTTPS: ${raw}`);
  if (url.username || url.password) throw new Error(`Poly Haven URL must not embed credentials: ${raw}`);
  if (!PolyHavenAllowedHosts.has(url.hostname.toLowerCase())) {
    throw new Error(`Poly Haven URL host is not allowlisted: ${url.hostname}`);
  }
  return url;
}

export function validateAssetId(id: string): string {
  const trimmed = id.trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(trimmed)) throw new Error(`Invalid Poly Haven asset id: ${id}`);
  return trimmed;
}

export function normalizeAssetType(raw: string): PolyHavenAssetType {
  const low = raw.trim().toLowerCase();
  if (low === 'hdri' || low === 'hdris') return 'hdri';
  if (low === 'texture' || low === 'textures') return 'texture';
  if (low === 'model' || low === 'models') return 'model';
  throw new Error(`Unsupported Poly Haven asset type: ${raw} (expected hdri | texture | model)`);
}

export function normalizeResolution(raw?: string): string {
  const value = (raw ?? '2k').trim().toLowerCase();
  if (!/^(1k|2k|4k|8k|16k)$/.test(value)) throw new Error(`Unsupported Poly Haven resolution: ${raw}`);
  return value;
}

export function defaultPolyHavenCacheDir(env: Record<string, string | undefined> = process.env): string {
  return path.join(env.HOME || env.USERPROFILE || os.homedir(), '.onset', 'cache', 'polyhaven');
}

export function normalizeFormatPref(raw?: string): string | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.trim().toLowerCase().replace(/^\./, '');
  if (!cleaned) return undefined;
  if (!/^[a-z0-9]{1,16}$/.test(cleaned)) throw new Error(`Unsupported Poly Haven format: ${raw}`);
  return cleaned;
}

export function sanitizeRelativePath(raw: string): string {
  if (!raw || raw.includes('\0') || raw.includes('\\') || raw.endsWith('/')) {
    throw new Error(`Unsafe Poly Haven relative dependency path: ${raw}`);
  }
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) {
    throw new Error(`Absolute Poly Haven relative dependency path rejected: ${raw}`);
  }
  const parts = raw.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new Error(`Unsafe Poly Haven relative dependency path: ${raw}`);
    }
  }
  return parts.join('/');
}
