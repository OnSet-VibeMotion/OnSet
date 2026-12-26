/**
 * Clean-room transactional .blend snapshots. Workflow inspired by the BSD-3-Clause
 * sixtysevenlf/dsh-blender-plugin; no source code copied. Node-only: Blender is optional.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { absolutePath, existingFile, inside } from './paths';

export const BlenderCheckpointDirectory = '.onset-blender-checkpoints';

export interface BlenderCheckpoint {
  id: string;
  sequence: number;
  label?: string;
  source: string;
  sha256: string;
  bytes: number;
  created_at: string;
}

export interface SaveCheckpointOptions {
  workDir?: string;
  label?: string;
}

export interface CheckpointStoreOptions {
  workDir?: string;
}

export interface PruneCheckpointsOptions extends CheckpointStoreOptions {
  /** Number of newest snapshots to retain; zero removes the complete stack. */
  keep?: number;
}

export interface RestoreCheckpointResult {
  ok: true;
  id: string;
  target: string;
  sha256: string;
  verified: true;
}

interface Manifest {
  version: 1;
  checkpoints: BlenderCheckpoint[];
}

interface Store {
  workDir: string;
  root: string;
  objects: string;
  manifest: string;
}

function sha256(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function checkpointRoot(workDir?: string, create = false): Store | null {
  const work = absolutePath(workDir ?? process.cwd(), 'workDir');
  if (!fs.existsSync(work)) {
    if (!create) return null;
    fs.mkdirSync(work, { recursive: true });
  }
  if (!fs.statSync(work).isDirectory()) throw new Error(`workDir 必须是目录：${work}`);
  const workReal = fs.realpathSync(work);
  const requested = path.join(workReal, BlenderCheckpointDirectory);
  if (fs.existsSync(requested) && fs.lstatSync(requested).isSymbolicLink()) {
    throw new Error(`检查点目录不能是符号链接：${requested}`);
  }
  if (!fs.existsSync(requested) && !create) return null;
  if (create) fs.mkdirSync(requested, { recursive: true });
  if (!fs.statSync(requested).isDirectory()) throw new Error(`检查点路径必须是目录：${requested}`);
  const root = fs.realpathSync(requested);
  if (!inside(workReal, root) || root === workReal) throw new Error(`检查点目录越出 workDir：${requested}`);
  const objects = path.join(root, 'objects');
  if (create) {
    if (fs.existsSync(objects) && fs.lstatSync(objects).isSymbolicLink()) {
      throw new Error(`检查点对象目录不能是符号链接：${objects}`);
    }
    fs.mkdirSync(objects, { recursive: true });
    if (!inside(root, fs.realpathSync(objects))) throw new Error(`检查点对象目录越界：${objects}`);
  }
  return { workDir: workReal, root, objects, manifest: path.join(root, 'manifest.json') };
}

function validCheckpoint(value: unknown): value is BlenderCheckpoint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Partial<BlenderCheckpoint>;
  return (
    typeof item.id === 'string' &&
    /^[a-f0-9]{16}$/.test(item.id) &&
    Number.isSafeInteger(item.sequence) &&
    typeof item.source === 'string' &&
    typeof item.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(item.sha256) &&
    Number.isSafeInteger(item.bytes) &&
    typeof item.created_at === 'string'
  );
}

function readManifest(store: Store): Manifest {
  if (!fs.existsSync(store.manifest)) return { version: 1, checkpoints: [] };
  if (fs.lstatSync(store.manifest).isSymbolicLink()) throw new Error('检查点清单不能是符号链接');
  const parsed = JSON.parse(fs.readFileSync(store.manifest, 'utf8')) as unknown;
  const manifest = parsed as Partial<Manifest> | null;
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.checkpoints)) {
    throw new Error(`检查点清单格式无效：${store.manifest}`);
  }
  if (!manifest.checkpoints.every(validCheckpoint)) throw new Error('检查点清单包含无效记录');
  const ids = new Set<string>();
  for (const item of manifest.checkpoints) {
    if (ids.has(item.id)) throw new Error(`检查点 ID 重复：${item.id}`);
    ids.add(item.id);
  }
  return { version: 1, checkpoints: [...manifest.checkpoints].sort((a, b) => a.sequence - b.sequence) };
}

function writeManifest(store: Store, manifest: Manifest): void {
  atomicWrite(store.manifest, `${marshalIndent(manifest)}\n`, 0o600);
}

function objectPath(store: Store, digest: string): string {
  const file = path.join(store.objects, `${digest}.blend`);
  if (!inside(store.root, file)) throw new Error('检查点对象路径越界');
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) {
    throw new Error(`检查点对象不能是符号链接：${file}`);
  }
  return file;
}

/** Save a content-addressed immutable copy. Identical content is deliberately idempotent. */
export function saveCheckpoint(blend: string, options: SaveCheckpointOptions = {}): BlenderCheckpoint {
  const source = existingFile(blend, 'blend', '.blend');
  if (fs.lstatSync(source).isSymbolicLink()) throw new Error(`blend 不能是符号链接：${source}`);
  const bytes = fs.readFileSync(source);
  const digest = sha256(bytes);
  const store = checkpointRoot(options.workDir, true)!;
  const manifest = readManifest(store);
  const duplicate = manifest.checkpoints.find((item) => item.sha256 === digest);
  if (duplicate) {
    if (sha256(fs.readFileSync(objectPath(store, digest))) !== digest)
      throw new Error(`检查点对象损坏：${duplicate.id}`);
    return { ...duplicate };
  }
  const label = options.label?.trim();
  if (label && (label.includes('\0') || label.includes('\n') || label.includes('\r'))) {
    throw new Error('检查点标签不能包含 NUL 或换行');
  }
  const item: BlenderCheckpoint = {
    id: digest.slice(0, 16),
    sequence: (manifest.checkpoints.at(-1)?.sequence ?? 0) + 1,
    ...(label ? { label } : {}),
    source,
    sha256: digest,
    bytes: bytes.length,
    created_at: new Date().toISOString(),
  };
  const object = objectPath(store, digest);
  if (fs.existsSync(object)) {
    if (sha256(fs.readFileSync(object)) !== digest) throw new Error(`检查点对象摘要不匹配：${object}`);
  } else {
    atomicWrite(object, bytes, 0o444);
  }
  manifest.checkpoints.push(item);
  writeManifest(store, manifest);
  return { ...item };
}

export function listCheckpoints(options: CheckpointStoreOptions = {}): BlenderCheckpoint[] {
  const store = checkpointRoot(options.workDir);
  return store ? readManifest(store).checkpoints.map((item) => ({ ...item })) : [];
}

function selectCheckpoint(store: Store, id: string): BlenderCheckpoint {
  if (!/^[a-f0-9]{16,64}$/.test(id)) throw new Error(`检查点 ID 无效：${id}`);
  const matches = readManifest(store).checkpoints.filter(
    (item) => item.id === id || item.sha256 === id || (id.length > 16 && item.sha256.startsWith(id)),
  );
  if (matches.length !== 1) throw new Error(matches.length === 0 ? `检查点不存在：${id}` : `检查点 ID 不唯一：${id}`);
  return matches[0]!;
}

/** Restore via write-then-rename; a failed post-write digest check rolls back the old target. */
export function restoreCheckpoint(
  id: string,
  targetBlend: string,
  options: CheckpointStoreOptions = {},
): RestoreCheckpointResult {
  const store = checkpointRoot(options.workDir);
  if (!store) throw new Error(`检查点不存在：${id}`);
  const item = selectCheckpoint(store, id);
  const requested = absolutePath(targetBlend, 'target');
  if (path.extname(requested).toLowerCase() !== '.blend') throw new Error(`target 必须是 .blend 文件：${targetBlend}`);
  if (fs.existsSync(requested) && fs.lstatSync(requested).isSymbolicLink()) {
    throw new Error(`target 不能是符号链接：${requested}`);
  }
  let ancestor = path.dirname(requested);
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error(`target 没有可用父目录：${requested}`);
    ancestor = parent;
  }
  if (!inside(store.workDir, fs.realpathSync(ancestor))) {
    throw new Error(`target 的父目录经符号链接越出 workDir：${requested}`);
  }
  fs.mkdirSync(path.dirname(requested), { recursive: true });
  const parent = fs.realpathSync(path.dirname(requested));
  const target = path.join(parent, path.basename(requested));
  if (!inside(store.workDir, parent)) throw new Error(`target 的父目录经符号链接越出 workDir：${requested}`);
  if (!inside(store.workDir, target) || inside(store.root, target)) {
    throw new Error(`target 必须位于 workDir 内且在检查点目录外：${requested}`);
  }
  const bytes = fs.readFileSync(objectPath(store, item.sha256));
  if (sha256(bytes) !== item.sha256) throw new Error(`检查点对象损坏，已拒绝恢复：${item.id}`);
  const previous = fs.existsSync(target) ? fs.readFileSync(target) : null;
  let wrote = false;
  try {
    atomicWrite(target, bytes, 0o644);
    wrote = true;
    if (sha256(fs.readFileSync(target)) !== item.sha256) throw new Error('恢复后的摘要校验失败');
  } catch (error) {
    if (wrote) {
      if (previous) atomicWrite(target, previous, 0o644);
      else fs.rmSync(target, { force: true });
    }
    throw error;
  }
  return { ok: true, id: item.id, target, sha256: item.sha256, verified: true };
}

/** Prune oldest ledger entries and remove content only when no retained entry references it. */
export function pruneCheckpoints(options: PruneCheckpointsOptions = {}): BlenderCheckpoint[] {
  const keep = options.keep ?? 10;
  if (!Number.isSafeInteger(keep) || keep < 0) throw new Error('keep 必须是非负整数');
  const store = checkpointRoot(options.workDir);
  if (!store) return [];
  const manifest = readManifest(store);
  const removed = manifest.checkpoints.slice(0, Math.max(0, manifest.checkpoints.length - keep));
  if (removed.length === 0) return [];
  const retained = keep === 0 ? [] : manifest.checkpoints.slice(-keep);
  const retainedHashes = new Set(retained.map((item) => item.sha256));
  for (const item of removed) {
    if (retainedHashes.has(item.sha256)) continue;
    const object = objectPath(store, item.sha256);
    if (fs.existsSync(object)) {
      fs.chmodSync(object, 0o644);
      fs.rmSync(object);
    }
  }
  writeManifest(store, { version: 1, checkpoints: retained });
  return removed.map((item) => ({ ...item }));
}
