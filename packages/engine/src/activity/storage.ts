/**
 * 活动账本的磁盘存储层：严格路径包含与符号链接逃逸守卫、内容寻址 SHA-256 Blob 池、
 * 二进制/超大文件安全截断、manifest 原子读写。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { type ActivityManifest, ActivityPathError, MAX_SNAPSHOT_BYTES } from './types';

const ACTIVITY_REL_DIR = path.join('.onset', 'activity');
const BLOBS_SUBDIR = 'blobs';
const MANIFEST_FILE = 'manifest.json';
const SHA256_RE = /^[0-9a-f]{64}$/;
const ENTRY_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  '.mp4',
  '.mov',
  '.webm',
  '.mkv',
  '.m4v',
  '.wav',
  '.mp3',
  '.m4a',
  '.aac',
  '.flac',
  '.ogg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.psd',
  '.wasm',
]);

export interface ResolvedProjectFile {
  projectRoot: string;
  relPath: string;
  absPath: string;
}

export interface BlobInspection {
  sha?: string;
  text?: string;
  binary?: boolean;
  oversized?: boolean;
  skippedReason?: string;
}

export function isValidEntryId(id: string): boolean {
  return ENTRY_ID_RE.test(id);
}

export function isValidSha(sha: string | undefined): sha is string {
  return typeof sha === 'string' && SHA256_RE.test(sha);
}

export function sha256Hex(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function canonicalProjectRoot(projectDir: string): string {
  if (!projectDir || !projectDir.trim()) {
    throw new ActivityPathError('项目目录不能为空');
  }
  const abs = path.resolve(projectDir);
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch (err) {
    throw new ActivityPathError(`项目目录不存在或无法访问：${projectDir}`, { cause: err });
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new ActivityPathError(`项目路径必须是目录：${projectDir}`);
  }
  return real;
}

export function activityDir(projectDir: string): string {
  return path.join(canonicalProjectRoot(projectDir), ACTIVITY_REL_DIR);
}

function blobsDir(projectRoot: string): string {
  return path.join(projectRoot, ACTIVITY_REL_DIR, BLOBS_SUBDIR);
}

function manifestPath(projectRoot: string): string {
  return path.join(projectRoot, ACTIVITY_REL_DIR, MANIFEST_FILE);
}

function isWithinRoot(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep);
}

/**
 * 校验相对路径严格落在 projectDir 内部，并逐层检查已存在的父目录与目标文件，
 * 拒绝任何路径穿越（`..`、绝对路径、NUL、`.onset/activity`）或指向项目外的符号链接。
 */
export function resolveProjectFile(projectDir: string, rawRelPath: string): ResolvedProjectFile {
  const projectRoot = canonicalProjectRoot(projectDir);
  if (typeof rawRelPath !== 'string' || rawRelPath.trim() === '') {
    throw new ActivityPathError('文件路径不能为空');
  }
  if (rawRelPath.includes('\0')) {
    throw new ActivityPathError(`文件路径包含非法字符：${rawRelPath}`);
  }
  if (
    path.isAbsolute(rawRelPath) ||
    /^[a-zA-Z]:/.test(rawRelPath) ||
    rawRelPath.startsWith('/') ||
    rawRelPath.startsWith('\\')
  ) {
    throw new ActivityPathError(`路径必须是项目内相对路径：${rawRelPath}`);
  }
  const segments = rawRelPath.split(/[/\\]+/).filter((seg) => seg !== '');
  if (segments.length === 0) {
    throw new ActivityPathError(`无效的相对路径：${rawRelPath}`);
  }
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new ActivityPathError(`路径越界或包含非法段：${rawRelPath}`);
    }
  }
  const relPath = segments.join('/');
  if (relPath === '.onset/activity' || relPath.startsWith('.onset/activity/')) {
    throw new ActivityPathError(`禁止记录活动账本自身目录：${relPath}`);
  }

  const absPath = path.resolve(projectRoot, ...segments);
  const relCheck = path.relative(projectRoot, absPath);
  if (!relCheck || relCheck === '..' || relCheck.startsWith('..' + path.sep) || path.isAbsolute(relCheck)) {
    throw new ActivityPathError(`路径越出项目目录：${rawRelPath}`);
  }

  // 逐层检查现有节点，拦截指向项目外部或悬空的符号链接（包括父目录符号链接）。
  let current = projectRoot;
  for (const seg of segments) {
    current = path.join(current, seg);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(current);
      } catch {
        throw new ActivityPathError(`拒绝悬空符号链接：${relPath}`);
      }
      if (!isWithinRoot(projectRoot, realTarget)) {
        throw new ActivityPathError(`符号链接指向项目目录之外：${relPath}`);
      }
    }
  }

  return { projectRoot, relPath, absPath };
}

export function isBinaryBuffer(filePath: string, data: Buffer): boolean {
  if (BINARY_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return true;
  return data.subarray(0, 8192).includes(0);
}

export function storeBlob(projectRoot: string, data: Buffer): string {
  const sha = sha256Hex(data);
  const target = path.join(blobsDir(projectRoot), sha);
  if (!fs.existsSync(target)) {
    atomicWrite(target, data, 0o644);
  }
  return sha;
}

export function readBlob(projectRoot: string, sha: string | undefined): Buffer | null {
  if (!isValidSha(sha)) return null;
  const target = path.join(blobsDir(projectRoot), sha);
  try {
    return fs.readFileSync(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export function snapshotBuffer(projectRoot: string, relPath: string, data: Buffer): BlobInspection {
  if (data.length > MAX_SNAPSHOT_BYTES) {
    return { oversized: true, skippedReason: 'oversized' };
  }
  if (isBinaryBuffer(relPath, data)) {
    return { binary: true, skippedReason: 'binary' };
  }
  const sha = storeBlob(projectRoot, data);
  return { sha, text: data.toString('utf8') };
}

export function readDiskFile(absPath: string): { exists: boolean; data?: Buffer; oversized?: boolean; mode?: number } {
  const stat = fs.lstatSync(absPath, { throwIfNoEntry: false });
  if (!stat) return { exists: false };
  if (stat.isDirectory()) {
    throw new ActivityPathError(`目标路径是目录而非普通文件：${absPath}`);
  }
  const info = stat.isSymbolicLink() ? fs.statSync(absPath) : stat;
  if (!info.isFile()) {
    throw new ActivityPathError(`目标路径不是普通文件：${absPath}`);
  }
  if (info.size > MAX_SNAPSHOT_BYTES) {
    return { exists: true, oversized: true, mode: info.mode & 0o777 };
  }
  return { exists: true, data: fs.readFileSync(absPath), mode: info.mode & 0o777 };
}

export function readManifest(projectDir: string): ActivityManifest {
  const root = canonicalProjectRoot(projectDir);
  const file = manifestPath(root);
  let body: string;
  try {
    body = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: 1, entries: [] };
    }
    throw err;
  }
  const parsed = JSON.parse(body) as Partial<ActivityManifest> | null;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) {
    return { version: 1, entries: [] };
  }
  return { version: 1, entries: parsed.entries };
}

export function writeManifest(projectDir: string, manifest: ActivityManifest): void {
  const root = canonicalProjectRoot(projectDir);
  const file = manifestPath(root);
  const body = marshalIndent(manifest) + '\n';
  atomicWrite(file, body, 0o644);
}
