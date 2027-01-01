/**
 * Offline SimReady budget search, GLB v2 + SHA-256 checks, path-guarded cache, and
 * CC BY 4.0 attribution. Clean-room; NVIDIA binaries are not downloaded or bundled.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { compareBytes, marshalIndent } from '../gojson';
import { type AssetLibraryEntry, addAsset } from './asset-library';
import { validateGlbBuffer } from './image-to-3d-helpers';
import { absolutePath, existingFile, inside, safePath } from './paths';
import {
  builtinSimReadyIndex,
  MaxSimReadyGlbBytes,
  SimReadyAssetIdPattern,
  type SimReadyAssetRecord,
  SimReadyCredit,
  SimReadyCreditUrl,
  type SimReadyIndex,
  SimReadyIndexFormat,
  SimReadyLicense,
  type SimReadySearchHit,
  type SimReadySearchQuery,
  SimReadyWarehouseCount,
} from './simready-types';

export {
  builtinSimReadyIndex,
  MaxSimReadyGlbBytes,
  SimReadyAssetIdPattern,
  SimReadyCredit,
  SimReadyLicense,
  SimReadyWarehouseCount,
} from './simready-types';

export interface SimReadyVerification {
  valid: boolean;
  version?: number;
  byteLength: number;
  sha256: string;
  path: string;
  reason?: string;
}

export interface SimReadyCacheResult {
  assetId: string;
  cachePath: string;
  sha256: string;
  bytes: number;
}

export interface SimReadyAttributionPaths {
  markdownPath: string;
  jsonPath: string;
}

export interface SimReadyCatalogResult {
  ok: boolean;
  warehouseCount: typeof SimReadyWarehouseCount;
  license: typeof SimReadyLicense;
  indexed: number;
  matches: SimReadySearchHit[];
  verification?: SimReadyVerification;
  cache?: SimReadyCacheResult;
  attributions?: SimReadyAttributionPaths;
  libraryEntry?: AssetLibraryEntry;
}

export interface SimReadyCatalogOptions extends SimReadySearchQuery {
  indexPath?: string;
  verifyPath?: string;
  expectedSha256?: string;
  cacheDir?: string;
  sourcePath?: string;
  assetId?: string;
  attributionsPath?: string;
  ingest?: boolean;
  libDir?: string;
  name?: string;
}

function finiteLimit(value: number | undefined, label: string, max: number): number | undefined {
  if (value === undefined || value === 0) return undefined;
  if (!Number.isFinite(value) || value < 0) throw new Error(`${label} 必须是非负数`);
  if (value > max) throw new Error(`${label} 超出上限 ${max}`);
  return value;
}

export function assertCatalogRelativePath(value: string): string {
  const trimmed = value.trim().replaceAll('\\', '/');
  safePath(trimmed, '目录项路径');
  if (path.posix.isAbsolute(trimmed) || path.win32.isAbsolute(value.trim()) || trimmed.startsWith('/')) {
    throw new Error(`目录项路径必须是相对路径：${value}`);
  }
  return trimmed;
}

export function assertSimReadyAssetId(value: string): string {
  const id = value.trim();
  if (!SimReadyAssetIdPattern.test(id)) throw new Error(`asset id 非法：${value}`);
  return id;
}

function asAsset(value: unknown, index: number): SimReadyAssetRecord {
  const row = value as Record<string, unknown>;
  if (!row || typeof row !== 'object') throw new Error(`索引资产 ${index} 不是对象`);
  const id = assertSimReadyAssetId(String(row.id ?? ''));
  const name = String(row.name ?? '').trim();
  const category = String(row.category ?? '').trim();
  const triangles = Number(row.triangles);
  const bytes = Number(row.bytes);
  const relativePath = assertCatalogRelativePath(String(row.relativePath ?? ''));
  const tags = Array.isArray(row.tags) ? row.tags.map(String) : [];
  if (!name || !category) throw new Error(`索引资产 ${id} 缺少 name 或 category`);
  if (!Number.isSafeInteger(triangles) || triangles < 0) throw new Error(`索引资产 ${id} 的 triangles 无效`);
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error(`索引资产 ${id} 的 bytes 无效`);
  const sha256 = row.sha256 === undefined ? undefined : String(row.sha256).trim().toLowerCase();
  if (sha256 !== undefined && !/^[a-f0-9]{64}$/.test(sha256)) throw new Error(`索引资产 ${id} 的 sha256 无效`);
  return { id, name, category, triangles, bytes, relativePath, tags, ...(sha256 ? { sha256 } : {}) };
}

export function loadSimReadyIndex(filePath: string): SimReadyIndex {
  const file = existingFile(filePath, 'index', '.json');
  const stat = fs.statSync(file);
  if (stat.size > 20 * 1024 * 1024) throw new Error('SimReady 索引超过 20MB');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  if (parsed.format !== SimReadyIndexFormat) throw new Error(`索引 format 必须是 ${SimReadyIndexFormat}`);
  if (!Array.isArray(parsed.assets)) throw new Error('索引 assets 必须是数组');
  const assets = parsed.assets.map(asAsset);
  const ids = new Set(assets.map((asset) => asset.id));
  if (ids.size !== assets.length) throw new Error('索引 asset id 必须唯一');
  return { format: SimReadyIndexFormat, warehouseCount: SimReadyWarehouseCount, license: SimReadyLicense, assets };
}

export function searchSimReadyAssets(
  assets: readonly SimReadyAssetRecord[],
  query: SimReadySearchQuery = {},
): SimReadySearchHit[] {
  const maxTriangles = finiteLimit(query.maxTriangles, '--max-triangles', 50_000_000);
  const maxMb = finiteLimit(query.maxMb, '--max-mb', 2048);
  const limit = query.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('--limit 必须是 1..500 的整数');
  const tokens = (query.query ?? '')
    .toLowerCase()
    .split(/[\t\n\f\r ]+/)
    .filter(Boolean);
  const category = query.category?.trim().toLowerCase();
  const hits = assets
    .filter((asset) => {
      if (category && asset.category.toLowerCase() !== category) return false;
      if (maxTriangles !== undefined && asset.triangles > maxTriangles) return false;
      if (maxMb !== undefined && asset.bytes > maxMb * 1024 * 1024) return false;
      if (tokens.length === 0) return true;
      const hay = [asset.id, asset.name, asset.category, asset.relativePath, ...asset.tags].join(' ').toLowerCase();
      return tokens.every((token) => hay.includes(token));
    })
    .map((asset) => ({ ...asset, tags: [...asset.tags], megabytes: asset.bytes / (1024 * 1024) }))
    .sort((a, b) => compareBytes(a.id, b.id));
  return hits.slice(0, limit);
}

export function verifySimReadyGlb(filePath: string, expectedSha256?: string): SimReadyVerification {
  const expected = expectedSha256?.trim().toLowerCase();
  if (expected && !/^[a-f0-9]{64}$/.test(expected)) throw new Error('--expected-sha256 必须是 64 位十六进制');
  const file = existingFile(filePath, 'glb', '.glb');
  const stat = fs.statSync(file);
  if (stat.size > MaxSimReadyGlbBytes) throw new Error(`GLB 超过 ${MaxSimReadyGlbBytes} 字节：${file}`);
  const bytes = fs.readFileSync(file);
  const glb = validateGlbBuffer(bytes);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const shaOk = !expected || expected === sha256;
  const valid = glb.valid && shaOk;
  return {
    valid,
    ...(glb.version !== undefined ? { version: glb.version } : {}),
    byteLength: bytes.byteLength,
    sha256,
    path: file,
    ...(!valid ? { reason: !glb.valid ? (glb.reason ?? 'GLB 校验失败') : `SHA-256 不匹配：${sha256}` } : {}),
  };
}

export function cacheSimReadyGlb(sourceFile: string, cacheDir: string, assetId: string): SimReadyCacheResult {
  const id = assertSimReadyAssetId(assetId);
  const verification = verifySimReadyGlb(sourceFile);
  if (!verification.valid) throw new Error(verification.reason ?? 'GLB 校验失败');
  const root = absolutePath(cacheDir, '--cache-dir');
  fs.mkdirSync(root, { recursive: true });
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error(`缓存目录不能是符号链接：${root}`);
  const realRoot = fs.realpathSync(root);
  const dest = path.resolve(realRoot, `${id}.glb`);
  if (!inside(realRoot, dest)) throw new Error(`缓存路径越出目录：${dest}`);
  if (fs.lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`缓存目标不能是符号链接：${dest}`);
  }
  fs.copyFileSync(verification.path, dest);
  const cached = verifySimReadyGlb(dest);
  if (!cached.valid || cached.sha256 !== verification.sha256) throw new Error('写入缓存后的 GLB 校验失败');
  return { assetId: id, cachePath: dest, sha256: cached.sha256, bytes: cached.byteLength };
}

export function renderSimReadyAttributions(assets: readonly SimReadyAssetRecord[]): {
  markdown: string;
  json: unknown;
} {
  const rows = [...assets].sort((a, b) => compareBytes(a.id, b.id));
  const lines = [
    '# ATTRIBUTIONS',
    '',
    `Selected assets are recorded for the NVIDIA SimReady warehouse (${SimReadyWarehouseCount} GLB files, ${SimReadyLicense}).`,
    'OnSet does not redistribute those binaries. Keep this notice with any cached or ingested GLB.',
    '',
    `| id | name | category | triangles | license |`,
    `| --- | --- | --- | --- | --- |`,
    ...rows.map(
      (asset) => `| ${asset.id} | ${asset.name} | ${asset.category} | ${asset.triangles} | ${SimReadyLicense} |`,
    ),
    '',
    `Credit: ${SimReadyCredit}, licensed ${SimReadyLicense}. ${SimReadyCreditUrl}`,
    '',
  ];
  return {
    markdown: `${lines.join('\n')}\n`,
    json: {
      license: SimReadyLicense,
      warehouseCount: SimReadyWarehouseCount,
      credit: SimReadyCredit,
      url: SimReadyCreditUrl,
      assets: rows.map((asset) => ({
        id: asset.id,
        name: asset.name,
        category: asset.category,
        triangles: asset.triangles,
        bytes: asset.bytes,
        relativePath: asset.relativePath,
        license: SimReadyLicense,
      })),
    },
  };
}

export function writeSimReadyAttributions(
  target: string,
  assets: readonly SimReadyAssetRecord[],
): SimReadyAttributionPaths {
  const resolved = absolutePath(target, '--attributions');
  const asDirectory =
    target.endsWith('/') ||
    target.endsWith(path.sep) ||
    (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory());
  const markdownPath = asDirectory
    ? path.join(resolved, 'ATTRIBUTIONS.md')
    : resolved.toLowerCase().endsWith('.md')
      ? resolved
      : `${resolved}.md`;
  const jsonPath = asDirectory ? path.join(resolved, 'attributions.json') : markdownPath.replace(/\.md$/i, '.json');
  fs.mkdirSync(path.dirname(markdownPath), { recursive: true });
  const rendered = renderSimReadyAttributions(assets);
  atomicWrite(markdownPath, rendered.markdown, 0o644);
  atomicWrite(jsonPath, `${marshalIndent(rendered.json)}\n`, 0o644);
  return { markdownPath, jsonPath };
}

function defaultAssetId(file: string): string {
  const base = path
    .basename(file, path.extname(file))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 81);
  return assertSimReadyAssetId(base);
}

export function runSimReadyCatalog(options: SimReadyCatalogOptions = {}): SimReadyCatalogResult {
  const index = options.indexPath ? loadSimReadyIndex(options.indexPath) : builtinSimReadyIndex();
  const matches = searchSimReadyAssets(index.assets, options);
  let verification: SimReadyVerification | undefined;
  let cache: SimReadyCacheResult | undefined;
  const verifyTarget = options.verifyPath || options.sourcePath;
  if (options.verifyPath || options.expectedSha256) {
    if (!verifyTarget) throw new Error('校验 SHA-256 时需要 --verify 或 --source');
    verification = verifySimReadyGlb(verifyTarget, options.expectedSha256);
  }
  if (options.cacheDir) {
    if (!options.sourcePath) throw new Error('--cache-dir 需要同时提供 --source');
    const sourceFile = absolutePath(options.sourcePath, 'glb');
    const sourceCheck =
      verification?.path === sourceFile ? verification : verifySimReadyGlb(sourceFile, options.expectedSha256);
    verification = sourceCheck;
    if (sourceCheck.valid) {
      cache = cacheSimReadyGlb(
        options.sourcePath,
        options.cacheDir,
        options.assetId || defaultAssetId(options.sourcePath),
      );
      verification = verifySimReadyGlb(cache.cachePath, options.expectedSha256);
    }
  }
  const credited = new Map<string, SimReadyAssetRecord>();
  for (const hit of matches) credited.set(hit.id, hit);
  if ((options.assetId || cache) && verification?.valid) {
    const id = cache?.assetId || options.assetId || defaultAssetId(verification.path);
    if (!credited.has(id)) {
      const known = index.assets.find((asset) => asset.id === id);
      credited.set(
        id,
        known ?? {
          id,
          name: options.name?.trim() || id,
          category: 'simready',
          triangles: 0,
          bytes: verification.byteLength,
          relativePath: path.basename(verification.path),
          tags: ['simready'],
        },
      );
    }
  }
  const attributions = options.attributionsPath
    ? writeSimReadyAttributions(options.attributionsPath, [...credited.values()])
    : undefined;
  let libraryEntry: AssetLibraryEntry | undefined;
  const verificationFailed = verification !== undefined && !verification.valid;
  if (options.ingest && !verificationFailed) {
    const file = cache?.cachePath || options.sourcePath || options.verifyPath;
    if (!file) throw new Error('--ingest 需要 --source、--verify 或已缓存的 GLB');
    const checked = verification?.path === absolutePath(file, 'glb') ? verification : verifySimReadyGlb(file);
    if (!checked.valid) throw new Error(checked.reason ?? '拒绝入库未通过校验的 GLB');
    const id = options.assetId || cache?.assetId;
    const known = id ? index.assets.find((asset) => asset.id === id) : undefined;
    libraryEntry = addAsset(checked.path, {
      name: options.name?.trim() || known?.name || path.basename(checked.path, '.glb'),
      category: known?.category || 'simready',
      license: SimReadyLicense,
      tags: ['simready', 'cc-by-4.0', ...(known?.tags ?? [])],
      ...(known ? { polyCount: known.triangles } : {}),
      workDir: options.libDir || '.',
      metadata: { source: 'simready', sha256: checked.sha256, license: SimReadyLicense },
    });
  }
  return {
    ok: !verificationFailed,
    warehouseCount: SimReadyWarehouseCount,
    license: SimReadyLicense,
    indexed: index.assets.length,
    matches,
    ...(verification ? { verification } : {}),
    ...(cache ? { cache } : {}),
    ...(attributions ? { attributions } : {}),
    ...(libraryEntry ? { libraryEntry } : {}),
  };
}
