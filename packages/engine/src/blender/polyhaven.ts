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
  assertNoSymlinkAncestors,
  assertNotSymlink,
  readBytesBounded,
  readJsonBounded,
  withAllowedResponse,
  withManifestLock,
} from './polyhaven-fetch';
import {
  assertAllowedPolyHavenUrl,
  DefaultPolyHavenMaxBytes,
  DefaultPolyHavenTimeoutMs,
  defaultPolyHavenCacheDir,
  type FetchPolyHavenOptions,
  normalizeAssetType,
  normalizeFormatPref,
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
  sanitizeRelativePath,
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

const apiTypeMap: Record<PolyHavenAssetType, string> = { hdri: 'hdris', texture: 'textures', model: 'models' };
const safeExts = new Set(['.hdr', '.exr', '.glb', '.blend', '.gltf', '.bin', '.jpg', '.jpeg', '.png']);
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
  relativePath?: string;
}

function primaryRelativeName(url: string, format: string): string {
  const base = path.posix.basename(new URL(url).pathname);
  if (base && base !== '.' && base !== '..' && !base.includes('\\') && !base.includes('\0')) return base;
  return `model${extFor(format, url)}`;
}

export async function searchPolyHavenAssets(
  query: string,
  options: SearchPolyHavenOptions = {},
): Promise<PolyHavenSearchResult> {
  const type = normalizeAssetType(options.type ?? 'hdri');
  const limit = options.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new Error('limit must be an integer between 1 and 100');
  const raw = asRec(
    await withAllowedResponse(
      `https://api.polyhaven.com/assets?t=${apiTypeMap[type]}`,
      'application/json',
      options,
      ({ response, finalUrl, signal }) => readJsonBounded(response, signal, finalUrl),
    ),
  );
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

function parseIncludes(entry: Record<string, unknown>, id: string): RemoteCandidate[] {
  if (entry.include === undefined || entry.include === null) return [];
  const inc = asRec(entry.include);
  if (!inc) throw new Error(`Poly Haven model ${id} has invalid include dependency map`);
  const deps: RemoteCandidate[] = [];
  for (const relRaw of Object.keys(inc).sort(compareBytes)) {
    const rel = sanitizeRelativePath(relRaw);
    const dep = asRec(inc[relRaw]);
    if (!dep || typeof dep.url !== 'string') {
      throw new Error(`Poly Haven model ${id} include dependency "${relRaw}" is missing a valid url`);
    }
    assertAllowedPolyHavenUrl(dep.url);
    deps.push({
      role: `include:${rel}`,
      format: path.posix.extname(rel),
      url: dep.url,
      relativePath: rel,
      ...(typeof dep.md5 === 'string' ? { md5: dep.md5 } : {}),
    });
  }
  return deps;
}

function pickFmt(bucket: Record<string, unknown>, order: readonly string[]) {
  for (const format of order) {
    const e = asRec(bucket[format]);
    if (e && typeof e.url === 'string') {
      return {
        format,
        url: e.url,
        ...(typeof e.md5 === 'string' ? { md5: e.md5 } : {}),
        raw: e,
      };
    }
  }
  return null;
}

function selectRemoteFiles(
  doc: Record<string, unknown>,
  id: string,
  type: PolyHavenAssetType,
  res: string,
  pref?: string,
): RemoteCandidate[] {
  if (type === 'hdri') {
    const b = asRec(asRec(doc.hdri)?.[res]);
    const p = b ? pickFmt(b, pref ? [pref, 'hdr', 'exr'] : ['hdr', 'exr']) : null;
    if (!p) throw new Error(`Poly Haven HDRI ${id} has no supported format at ${res}`);
    return [{ role: 'hdri', format: p.format, url: p.url, ...(p.md5 ? { md5: p.md5 } : {}) }];
  }
  if (type === 'model') {
    for (const c of pref ? [pref, 'glb', 'blend', 'gltf'] : ['glb', 'blend', 'gltf']) {
      const b = asRec(asRec(doc[c])?.[res]);
      const p = b ? pickFmt(b, [c]) : null;
      if (!p) continue;
      const deps = parseIncludes(p.raw, id);
      const primaryRel = deps.length > 0 ? primaryRelativeName(p.url, p.format) : undefined;
      if (primaryRel && deps.some((d) => d.relativePath === primaryRel)) {
        throw new Error(`Poly Haven model ${id} include dependency collides with primary file ${primaryRel}`);
      }
      return [
        {
          role: 'model',
          format: p.format,
          url: p.url,
          ...(p.md5 ? { md5: p.md5 } : {}),
          ...(primaryRel ? { relativePath: primaryRel } : {}),
        },
        ...deps,
      ];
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
      return p ? [{ role, format: p.format, url: p.url, ...(p.md5 ? { md5: p.md5 } : {}) }] : [];
    });
  if (out.length === 0) throw new Error(`Poly Haven texture ${id} has no maps at ${res}`);
  return out;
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
  entry.files.every((f) => {
    if (!inside(dir, f.objectPath) || !fs.existsSync(f.objectPath)) return false;
    try {
      assertNoSymlinkAncestors(dir, f.objectPath);
    } catch {
      return false;
    }
    return digest('sha256', fs.readFileSync(f.objectPath)) === f.sha256;
  });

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
  const formatPref = normalizeFormatPref(options.format);
  const maxBytes = options.maxBytes ?? DefaultPolyHavenMaxBytes;
  const { cacheDir, objectsDir, manifestPath } = resolveCachePaths(options.cacheDir || defaultPolyHavenCacheDir());
  const key = formatPref ? `${type}:${assetId}:${resolution}:${formatPref}` : `${type}:${assetId}:${resolution}`;
  const existing = readManifest(manifestPath).entries[key];
  if (!options.force && existing && hitValid(existing, cacheDir))
    return toResult(existing, true, cacheDir, manifestPath);

  const doc = asRec(
    await withAllowedResponse(
      `https://api.polyhaven.com/files/${assetId}`,
      'application/json',
      options,
      ({ response, finalUrl, signal }) => readJsonBounded(response, signal, finalUrl),
    ),
  );
  if (!doc) throw new Error(`Poly Haven files response for ${assetId} must be a JSON object`);
  const candidates = selectRemoteFiles(doc, assetId, type, resolution, formatPref);
  for (const c of candidates) assertAllowedPolyHavenUrl(c.url);
  const isModelBundle = type === 'model' && candidates.some((c) => Boolean(c.relativePath));

  const downloaded: { c: RemoteCandidate; bytes: Uint8Array; sha: string; finalUrl: string }[] = [];
  let totalBytes = 0;
  for (const c of candidates) {
    const remaining = maxBytes - totalBytes;
    const result = await withAllowedResponse(c.url, '*/*', options, async ({ response, finalUrl, signal }) => ({
      bytes: await readBytesBounded(response, Math.max(0, remaining), signal, finalUrl),
      finalUrl,
    }));
    if (c.md5 && digest('md5', result.bytes) !== c.md5.toLowerCase())
      throw new Error(`Poly Haven MD5 checksum mismatch for ${assetId}/${c.role}`);
    totalBytes += result.bytes.byteLength;
    downloaded.push({ c, bytes: result.bytes, sha: digest('sha256', result.bytes), finalUrl: result.finalUrl });
  }

  const sha256 =
    downloaded.length === 1
      ? downloaded[0]!.sha
      : digest('sha256', Buffer.from(downloaded.map((d) => `${d.c.role}:${d.sha}\n`).join(''), 'utf8'));
  const files: PolyHavenCachedFile[] = [];
  const bundleDir = isModelBundle ? path.join(objectsDir, 'bundles', sha256) : undefined;
  for (const d of downloaded) {
    const rel = d.c.relativePath;
    const filename = rel ? rel : `${d.sha}${extFor(d.c.format, d.finalUrl)}`;
    const objectPath = bundleDir && rel ? path.join(bundleDir, ...rel.split('/')) : path.join(objectsDir, filename);
    assertNoSymlinkAncestors(cacheDir, objectPath);
    fs.mkdirSync(path.dirname(objectPath), { recursive: true });
    if (!fs.existsSync(objectPath) || digest('sha256', fs.readFileSync(objectPath)) !== d.sha)
      atomicWrite(objectPath, d.bytes, 0o644);
    files.push({
      role: d.c.role,
      filename,
      ...(rel ? { relativePath: rel } : {}),
      sha256: d.sha,
      bytes: d.bytes.byteLength,
      sourceUrl: d.finalUrl,
      objectPath,
    });
  }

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
  await withManifestLock(`${manifestPath}.lock`, options.signal, () => {
    const latest = readManifest(manifestPath);
    latest.updatedAt = fetchedAt;
    latest.entries[key] = entry;
    atomicWrite(manifestPath, `${marshalIndent(latest, '  ', false)}\n`, 0o644);
  });
  return toResult(entry, false, cacheDir, manifestPath);
}
