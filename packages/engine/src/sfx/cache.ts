/**
 * 跨项目复用的本地 SFX 缓存层：
 * - 检索索引：<dataDir>/cache/sfx/index.json（按规范 ID 如 fs:12345 建索引）；
 * - 音频与归属缓存：<dataDir>/cache/sfx/files/<safeId>/raw.<ext>、normalized-48k.wav、attribution.json；
 * - 全量使用 fsutil.atomicWrite 与 gojson 确定性序列化，严格拒绝符号链接越界写入。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataDir } from '../envutil';
import { atomicWrite } from '../fsutil';
import { compareBytes, marshalIndent, sortedKeys } from '../gojson';
import {
  type SfxCacheAttribution,
  SfxCacheAttributionFile,
  SfxCacheDirEnv,
  type SfxCacheIndex,
  type SfxCacheIndexEntry,
  SfxCacheIndexFile,
  type SfxItem,
} from './types';

export const AllowedSfxExts = new Set(['.wav', '.mp3', '.ogg', '.flac', '.aif', '.aiff', '.m4a']);

function lstatIfPresent(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** 解析 SFX 缓存根目录（显式 cacheDir > ONSET_SFX_CACHE_DIR > <dataDir>/cache/sfx > 临时兜底目录）。 */
export function resolveSfxCacheDir(opts: { cacheDir?: string; env?: Record<string, string | undefined> } = {}): string {
  if (opts.cacheDir && opts.cacheDir.trim() !== '') return path.resolve(opts.cacheDir.trim());
  const env = opts.env ?? process.env;
  const override = (env[SfxCacheDirEnv] ?? '').trim();
  if (override !== '') return path.resolve(override);
  const data = dataDir(env);
  if (data !== '') return path.join(data, 'cache', 'sfx');
  return path.join(os.tmpdir(), 'onset-sfx-cache');
}

export function cacheIndexPath(cacheDir: string): string {
  return path.join(cacheDir, SfxCacheIndexFile);
}

export function cacheFilesDir(cacheDir: string): string {
  return path.join(cacheDir, 'files');
}

function assertNotSymlink(target: string, expectDir: boolean): void {
  const st = lstatIfPresent(target);
  if (!st) return;
  if (st.isSymbolicLink()) throw new Error(`音效缓存路径不允许是符号链接：${target}`);
  if (expectDir ? !st.isDirectory() : !st.isFile()) {
    throw new Error(`音效缓存路径类型不符：${target}`);
  }
}

/** 校验并确保 <cacheDir>/files/<cacheKey> 安全存在（不含符号链接）。 */
export function ensureSafeCacheItemDir(cacheDir: string, cacheKey: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,80}$/.test(cacheKey)) {
    throw new Error(`非法缓存键：${cacheKey}`);
  }
  assertNotSymlink(cacheDir, true);
  const filesRoot = cacheFilesDir(cacheDir);
  assertNotSymlink(filesRoot, true);
  const itemDir = path.join(filesRoot, cacheKey);
  assertNotSymlink(itemDir, true);
  fs.mkdirSync(itemDir, { recursive: true });
  return itemDir;
}

/** 确认候选缓存文件安全位于 cacheDir 内且不是符号链接。 */
export function isSafeFileInside(rootDir: string, candidateAbs: string): boolean {
  const rel = path.relative(rootDir, candidateAbs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep).filter(Boolean);
  let cur = rootDir;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    const st = lstatIfPresent(cur);
    if (!st || st.isSymbolicLink()) return false;
    if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) return false;
  }
  return true;
}

/** 读取 <cacheDir>/index.json；不存在时返回空索引。 */
export function readSfxCacheIndex(cacheDir: string): SfxCacheIndex {
  assertNotSymlink(cacheDir, true);
  const file = cacheIndexPath(cacheDir);
  assertNotSymlink(file, false);
  if (!fs.existsSync(file)) return { version: 1, entries: {} };
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SfxCacheIndex>;
  const rawEntries = parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {};
  const ordered: Record<string, SfxCacheIndexEntry> = {};
  for (const key of Object.keys(rawEntries).sort(compareBytes)) {
    const val = rawEntries[key];
    if (val && typeof val === 'object' && val.item) ordered[key] = val;
  }
  return { version: 1, entries: ordered };
}

/** 原子写出 <cacheDir>/index.json（键按字节序排列）。 */
export function writeSfxCacheIndex(cacheDir: string, index: SfxCacheIndex): string {
  assertNotSymlink(cacheDir, true);
  fs.mkdirSync(cacheDir, { recursive: true });
  const file = cacheIndexPath(cacheDir);
  assertNotSymlink(file, false);
  const normalized: SfxCacheIndex = {
    version: 1,
    entries: sortedKeys(index.entries),
  };
  atomicWrite(file, `${marshalIndent(normalized, '  ', false)}\n`, 0o644);
  return file;
}

/** 将检索结果合并写入本地缓存索引（保留已有本地文件路径与声学指标）。 */
export function upsertSearchItemsInCache(cacheDir: string, items: readonly SfxItem[]): string {
  const index = readSfxCacheIndex(cacheDir);
  const now = new Date().toISOString();
  for (const item of items) {
    const prev = index.entries[item.id];
    index.entries[item.id] = {
      ...(prev ?? {}),
      item,
      updated_at: now,
    };
  }
  return writeSfxCacheIndex(cacheDir, index);
}

/** 原子写出单条缓存音效旁的 attribution.json。 */
export function writeCacheAttribution(
  cacheDir: string,
  cacheKey: string,
  item: SfxItem,
  sha256: string,
): { absPath: string; relPath: string } {
  const itemDir = ensureSafeCacheItemDir(cacheDir, cacheKey);
  const absPath = path.join(itemDir, SfxCacheAttributionFile);
  assertNotSymlink(absPath, false);
  const doc: SfxCacheAttribution = {
    version: 1,
    id: item.id,
    provider: item.provider,
    name: item.name,
    author: item.author,
    license: item.license,
    license_short: item.license_short,
    attribution_required: item.attribution_required,
    attribution: item.attribution,
    source_url: item.source_url,
    preview_url: item.preview_url,
    sha256,
    cached_at: new Date().toISOString(),
  };
  atomicWrite(absPath, `${marshalIndent(doc, '  ', false)}\n`, 0o644);
  return {
    absPath,
    relPath: path.relative(cacheDir, absPath).split(path.sep).join('/'),
  };
}

/** 检测音频魔数以决定安全扩展名。 */
export function detectAudioExt(buf: Buffer, fallbackExt = '.mp3'): string {
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return '.wav';
  }
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'OggS') return '.ogg';
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'fLaC') return '.flac';
  const clean = fallbackExt.toLowerCase();
  return AllowedSfxExts.has(clean) ? clean : '.mp3';
}

export function sha256OfBuffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
