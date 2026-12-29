/**
 * Clean-room Poly Haven CC0 public API client and content-addressed local cache.
 * Fetches CC0-1.0 assets strictly from https://api.polyhaven.com and https://dl.polyhaven.org.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { compareBytes, marshalIndent } from '../gojson';
import { absolutePath, inside } from './paths';
import {
  assertAllowedPolyHavenUrl,
  DefaultPolyHavenMaxBytes,
  DefaultPolyHavenTimeoutMs,
  defaultPolyHavenCacheDir,
  type FetchPolyHavenOptions,
  normalizeAssetType,
  normalizeResolution,
  PolyHavenAllowedHosts,
  type PolyHavenAssetSummary,
  type PolyHavenAssetType,
  type PolyHavenCachedFile,
  type PolyHavenFetchedAsset,
  type PolyHavenFetchFn,
  type PolyHavenManifestEntry,
  type PolyHavenSearchResult,
  PolyHavenUserAgent,
  type SearchPolyHavenOptions,
  validateAssetId,
} from './polyhaven-types';

export {
  assertAllowedPolyHavenUrl,
  DefaultPolyHavenMaxBytes,
  DefaultPolyHavenTimeoutMs,
  defaultPolyHavenCacheDir,
  type FetchPolyHavenOptions,
  normalizeAssetType,
  normalizeResolution,
  PolyHavenAllowedHosts,
  type PolyHavenAssetSummary,
  type PolyHavenAssetType,
  type PolyHavenCachedFile,
  type PolyHavenFetchedAsset,
  type PolyHavenFetchFn,
  type PolyHavenManifestEntry,
  type PolyHavenSearchResult,
  PolyHavenUserAgent,
  type SearchPolyHavenOptions,
  validateAssetId,
};

const MaxRedirects = 3;
const apiTypeMap: Record<PolyHavenAssetType, string> = { hdri: 'hdris', texture: 'textures', model: 'models' };
const safeExts = new Set(['.hdr', '.exr', '.glb', '.blend', '.gltf', '.jpg', '.jpeg', '.png']);
const skipTexKeys = new Set(['blend', 'gltf', 'glb', 'mtlx', 'usd']);
const asRec = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const digest = (algo: 'sha256' | 'md5', b: Uint8Array) => crypto.createHash(algo).update(b).digest('hex');

interface ManifestDoc {
  version: 1;
  license: 'CC0-1.0';
  updatedAt: string;
  entries: Record<string, PolyHavenManifestEntry>;
}
interface RemoteCandidate {
  role: string;
  format: string;
  url: string;
  md5?: string;
}

async function fetchAllowed(
  rawUrl: string,
  accept: string,
  opts: Pick<SearchPolyHavenOptions, 'fetchFn' | 'timeoutMs' | 'userAgent' | 'signal'>,
) {
  const impl = opts.fetchFn ?? ((input, init) => fetch(input, init));
  const ms = opts.timeoutMs ?? DefaultPolyHavenTimeoutMs;
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(opts.signal?.reason);
  if (opts.signal?.aborted) ctrl.abort(opts.signal.reason);
  else opts.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(new Error(`Poly Haven request timed out after ${ms}ms`)), ms);
  try {
    let url = assertAllowedPolyHavenUrl(rawUrl).toString();
    for (let i = 0; i <= MaxRedirects; i++) {
      const response = await impl(url, {
        method: 'GET',
        redirect: 'manual',
        signal: ctrl.signal,
        headers: { 'User-Agent': opts.userAgent ?? PolyHavenUserAgent, Accept: accept },
      });
      if (response.url) assertAllowedPolyHavenUrl(response.url);
      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location');
        if (!loc || i === MaxRedirects) throw new Error(`Invalid or excessive Poly Haven redirect: ${url}`);
        url = assertAllowedPolyHavenUrl(new URL(loc, url).toString()).toString();
        continue;
      }
      if (!response.ok) throw new Error(`Poly Haven HTTP ${response.status} for ${url}`);
      return { response, finalUrl: response.url || url };
    }
    throw new Error(`Poly Haven redirect limit exceeded: ${rawUrl}`);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

export async function searchPolyHavenAssets(
  query: string,
  options: SearchPolyHavenOptions = {},
): Promise<PolyHavenSearchResult> {
  const type = normalizeAssetType(options.type ?? 'hdri');
  const limit = options.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new Error('limit must be an integer between 1 and 100');
  const { response } = await fetchAllowed(
    `https://api.polyhaven.com/assets?t=${apiTypeMap[type]}`,
    'application/json',
    options,
  );
  const raw = asRec(await response.json());
  if (!raw) throw new Error('Poly Haven assets response must be a JSON object');
  const tokens = query
    .toLowerCase()
    .split(/[\t\n\f\r ]+/)
    .filter(Boolean);
  const scored: { summary: PolyHavenAssetSummary; score: number }[] = [];
  for (const [id, value] of Object.entries(raw)) {
    const rec = asRec(value);
    if (!rec) continue;
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : id;
    const cats = Array.isArray(rec.categories) ? rec.categories.filter((x): x is string => typeof x === 'string') : [];
    const tags = Array.isArray(rec.tags) ? rec.tags.filter((x): x is string => typeof x === 'string') : [];
    const dl = typeof rec.download_count === 'number' && Number.isFinite(rec.download_count) ? rec.download_count : 0;
    const fields: [string, number][] = [
      [id.toLowerCase(), 4],
      [name.toLowerCase(), 3],
      [cats.join(' ').toLowerCase(), 2],
      [tags.join(' ').toLowerCase(), 2],
    ];
    const score =
      tokens.length === 0
        ? 1
        : tokens.reduce((sum, t) => sum + fields.reduce((acc, [s, w]) => acc + (s.includes(t) ? w : 0), 0), 0);
    if (score === 0) continue;
    scored.push({
      score,
      summary: {
        id,
        name,
        type,
        categories: cats,
        tags,
        downloadCount: dl,
        license: 'CC0-1.0',
        pageUrl: `https://polyhaven.com/a/${encodeURIComponent(id)}`,
      },
    });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.summary.downloadCount - a.summary.downloadCount ||
      compareBytes(a.summary.id, b.summary.id),
  );
  return { query, type, totalMatched: scored.length, items: scored.slice(0, limit).map((r) => r.summary) };
}

function pickFmt(bucket: Record<string, unknown>, order: readonly string[]) {
  for (const format of order) {
    const e = asRec(bucket[format]);
    if (e && typeof e.url === 'string')
      return { format, url: e.url, ...(typeof e.md5 === 'string' ? { md5: e.md5 } : {}) };
  }
  return null;
}

function selectRemoteFiles(
  doc: Record<string, unknown>,
  id: string,
  type: PolyHavenAssetType,
  res: string,
  fmt?: string,
): RemoteCandidate[] {
  const pref = fmt?.trim().toLowerCase();
  if (type === 'hdri') {
    const b = asRec(asRec(doc.hdri)?.[res]);
    const p = b ? pickFmt(b, pref ? [pref, 'hdr', 'exr'] : ['hdr', 'exr']) : null;
    if (!p) throw new Error(`Poly Haven HDRI ${id} has no supported format at ${res}`);
    return [{ role: 'hdri', ...p }];
  }
  if (type === 'model') {
    for (const c of pref ? [pref, 'glb', 'blend', 'gltf'] : ['glb', 'blend', 'gltf']) {
      const b = asRec(asRec(doc[c])?.[res]);
      const p = b ? pickFmt(b, [c]) : null;
      if (p) return [{ role: 'model', ...p }];
    }
    throw new Error(`Poly Haven model ${id} has no supported format at ${res}`);
  }
  const order = pref ? [pref, 'jpg', 'png', 'exr'] : ['jpg', 'png', 'exr'];
  const out = Object.keys(doc)
    .filter((k) => !skipTexKeys.has(k.toLowerCase()))
    .sort(compareBytes)
    .flatMap((role) => {
      const b = asRec(asRec(doc[role])?.[res]);
      const p = b ? pickFmt(b, order) : null;
      return p ? [{ role, ...p }] : [];
    });
  if (out.length === 0) throw new Error(`Poly Haven texture ${id} has no maps at ${res}`);
  return out;
}

function assertNotSymlink(file: string, label: string): void {
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())
    throw new Error(`${label} cannot be a symlink: ${file}`);
}

function resolveCachePaths(rawDir: string) {
  const req = absolutePath(rawDir, 'cacheDir');
  assertNotSymlink(req, 'cacheDir');
  fs.mkdirSync(req, { recursive: true });
  const cacheDir = fs.realpathSync(req);
  const objectsDir = path.join(cacheDir, 'objects');
  assertNotSymlink(objectsDir, 'objectsDir');
  fs.mkdirSync(objectsDir, { recursive: true });
  if (!inside(cacheDir, fs.realpathSync(objectsDir))) throw new Error('Poly Haven objects dir escaped cacheDir');
  const manifestPath = path.join(cacheDir, 'manifest.json');
  assertNotSymlink(manifestPath, 'manifest');
  return { cacheDir, objectsDir, manifestPath };
}

function readManifest(file: string): ManifestDoc {
  if (!fs.existsSync(file)) return { version: 1, license: 'CC0-1.0', updatedAt: '', entries: {} };
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ManifestDoc>;
  if (!parsed || parsed.version !== 1 || !asRec(parsed.entries))
    throw new Error(`Invalid Poly Haven cache manifest: ${file}`);
  return { version: 1, license: 'CC0-1.0', updatedAt: String(parsed.updatedAt ?? ''), entries: { ...parsed.entries } };
}

function extFor(format: string, url: string): string {
  const a = format ? `.${format.replace(/^\./, '').toLowerCase()}` : '';
  if (safeExts.has(a)) return a;
  const b = path.extname(new URL(url).pathname).toLowerCase();
  return safeExts.has(b) ? b : '.bin';
}

const hitValid = (entry: PolyHavenManifestEntry, dir: string) =>
  entry.files.length > 0 &&
  entry.files.every(
    (f) =>
      inside(dir, f.objectPath) &&
      fs.existsSync(f.objectPath) &&
      !fs.lstatSync(f.objectPath).isSymbolicLink() &&
      digest('sha256', fs.readFileSync(f.objectPath)) === f.sha256,
  );

const toResult = (
  entry: PolyHavenManifestEntry,
  cached: boolean,
  cacheDir: string,
  manifestPath: string,
): PolyHavenFetchedAsset => ({
  ok: true,
  cached,
  id: entry.id,
  type: entry.type,
  resolution: entry.resolution,
  license: 'CC0-1.0',
  sha256: entry.sha256,
  sourceUrl: entry.sourceUrl,
  fetchedAt: entry.fetchedAt,
  cacheDir,
  manifestPath,
  primaryFile: entry.files[0]!.objectPath,
  files: entry.files.map((x) => ({ ...x })),
});

export async function fetchPolyHavenAsset(id: string, options: FetchPolyHavenOptions): Promise<PolyHavenFetchedAsset> {
  const assetId = validateAssetId(id);
  const type = normalizeAssetType(options.type);
  const resolution = normalizeResolution(options.resolution);
  const maxBytes = options.maxBytes ?? DefaultPolyHavenMaxBytes;
  const { cacheDir, objectsDir, manifestPath } = resolveCachePaths(options.cacheDir || defaultPolyHavenCacheDir());
  const manifest = readManifest(manifestPath);
  const key = `${type}:${assetId}:${resolution}`;
  const existing = manifest.entries[key];
  if (!options.force && existing && hitValid(existing, cacheDir))
    return toResult(existing, true, cacheDir, manifestPath);

  const { response: metaResp } = await fetchAllowed(
    `https://api.polyhaven.com/files/${assetId}`,
    'application/json',
    options,
  );
  const doc = asRec(await metaResp.json());
  if (!doc) throw new Error(`Poly Haven files response for ${assetId} must be a JSON object`);
  const candidates = selectRemoteFiles(doc, assetId, type, resolution, options.format);
  for (const c of candidates) assertAllowedPolyHavenUrl(c.url);
  const files: PolyHavenCachedFile[] = [];
  for (const c of candidates) {
    const { response, finalUrl } = await fetchAllowed(c.url, '*/*', options);
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > maxBytes)
      throw new Error(`Poly Haven download exceeds maxBytes: ${finalUrl}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error(`Poly Haven download exceeds maxBytes: ${finalUrl}`);
    if (c.md5 && digest('md5', bytes) !== c.md5.toLowerCase())
      throw new Error(`Poly Haven MD5 checksum mismatch for ${assetId}/${c.role}`);
    const sha = digest('sha256', bytes);
    const filename = `${sha}${extFor(c.format, finalUrl)}`;
    const objectPath = path.join(objectsDir, filename);
    if (!fs.existsSync(objectPath) || digest('sha256', fs.readFileSync(objectPath)) !== sha)
      atomicWrite(objectPath, bytes, 0o644);
    files.push({ role: c.role, filename, sha256: sha, bytes: bytes.byteLength, sourceUrl: finalUrl, objectPath });
  }
  const sha256 =
    files.length === 1
      ? files[0]!.sha256
      : digest('sha256', Buffer.from(files.map((f) => `${f.role}:${f.sha256}\n`).join(''), 'utf8'));
  const fetchedAt = (options.now ?? (() => new Date()))().toISOString();
  const entry: PolyHavenManifestEntry = {
    key,
    id: assetId,
    type,
    resolution,
    license: 'CC0-1.0',
    sha256,
    sourceUrl: files[0]!.sourceUrl,
    fetchedAt,
    files,
  };
  manifest.updatedAt = fetchedAt;
  manifest.entries[key] = entry;
  atomicWrite(manifestPath, `${marshalIndent(manifest, '  ', false)}\n`, 0o644);
  return toResult(entry, false, cacheDir, manifestPath);
}
