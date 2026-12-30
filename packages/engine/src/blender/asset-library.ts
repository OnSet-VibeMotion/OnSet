/**
 * Clean-room content-addressed local Blender asset library (asset-library-v1).
 * Workflow inspired by sixtysevenlf/dsh-blender-plugin (BSD-3-Clause); no source copied.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, removeTree } from '../fsutil';
import { compareBytes, marshalIndent } from '../gojson';
import { absolutePath, existingFile, inside, outputPath } from './paths';

export const AssetLibraryFormat = 'asset-library-v1';
export const DefaultAssetLibraryDir = '.onset-blender-assets';
export const SupportedAssetKinds = ['blend', 'glb', 'hdr', 'material-recipe'] as const;
export type AssetKind = (typeof SupportedAssetKinds)[number];
export type AssetBoundsMm = { x: number; y: number; z: number };
export interface AssetLibraryEntry {
  id: string;
  name: string;
  kind: AssetKind;
  extension: '.blend' | '.glb' | '.hdr' | '.json';
  sha256: string;
  bytes: number;
  blob_path: string;
  category: string;
  license?: string;
  tags: string[];
  boundsMm?: AssetBoundsMm;
  polyCount?: number;
  metadata?: Record<string, string | number | boolean>;
  created_at: string;
  updated_at: string;
}
export type AssetLibraryIndex = { format: typeof AssetLibraryFormat; version: 1; assets: AssetLibraryEntry[] };
export type AssetLibraryOptions = { workDir?: string; libraryDir?: string };
export interface AddAssetOptions extends AssetLibraryOptions {
  name: string;
  category: string;
  license?: string;
  tags?: readonly string[];
  boundsMm?: AssetBoundsMm;
  polyCount?: number;
  metadata?: Record<string, string | number | boolean>;
}
export interface ListAssetsOptions extends AssetLibraryOptions {
  tag?: string;
  tags?: readonly string[];
  category?: string;
  kind?: AssetKind;
  license?: string;
  query?: string;
}
export type GetAssetOptions = AssetLibraryOptions & { verify?: boolean; copyTo?: string };
export type AssetGetResult = { entry: AssetLibraryEntry; blobPath: string; verified: boolean; copiedTo?: string };
export type RemoveAssetResult = { removed: AssetLibraryEntry; blobRemoved: boolean };
export type AssetLibraryVerification = { ok: boolean; checked: number } & Record<
  'missingBlobs' | 'corruptedBlobs' | 'orphanBlobs',
  string[]
>;
export type AssetLibraryTransaction = { id: string; commit(): void; rollback(): void };
type StorePaths = { root: string; indexPath: string; blobsDir: string; txDir: string };

const ExtKind: Record<string, AssetKind> = {
  '.blend': 'blend',
  '.glb': 'glb',
  '.hdr': 'hdr',
  '.json': 'material-recipe',
};
const Hex64Re = /^[a-f0-9]{64}$/;
const sha256 = (b: Uint8Array | string) => crypto.createHash('sha256').update(b).digest('hex');
const sortById = (assets: AssetLibraryEntry[]) => [...assets].sort((a, b) => compareBytes(a.id, b.id));
const removeReadOnly = (file: string) => {
  fs.chmodSync(file, 0o644);
  fs.rmSync(file, { force: true });
};
const cleanTags = (tags?: readonly string[]) =>
  [...new Set((tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))].sort(compareBytes);
const cloneEntry = (e: AssetLibraryEntry): AssetLibraryEntry => ({
  ...e,
  tags: [...e.tags],
  ...(e.boundsMm ? { boundsMm: { ...e.boundsMm } } : {}),
  ...(e.metadata ? { metadata: { ...e.metadata } } : {}),
});
function cleanMetadata(
  meta?: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> | undefined {
  if (!meta) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(meta).sort(compareBytes)) {
    const val = meta[key];
    if (typeof val === 'string') {
      if (val.includes('\0')) throw new Error(`metadata.${key} 不能包含 NUL 字节`);
      out[key] = val;
    } else if (typeof val === 'number') {
      if (!Number.isFinite(val)) throw new Error(`metadata.${key} 必须是有限数字`);
      out[key] = val;
    } else if (typeof val === 'boolean') {
      out[key] = val;
    } else {
      throw new Error(`metadata.${key} 必须是字符串、有限数字或布尔值`);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function assertNotSymlink(target: string, label: string): void {
  if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(`${label} 不能是符号链接：${target}`);
}
function cleanLabel(v: string, label: string): string {
  const s = v.trim();
  if (!s || s.includes('\0') || s.includes('\n') || s.includes('\r'))
    throw new Error(`${label} 不能为空且不能包含 NUL 或换行`);
  return s;
}
export function resolveAssetLibraryRoot(options: AssetLibraryOptions = {}): string {
  return options.libraryDir
    ? absolutePath(options.libraryDir, 'libraryDir')
    : path.join(absolutePath(options.workDir ?? process.cwd(), 'workDir'), DefaultAssetLibraryDir);
}
function storePaths(options: AssetLibraryOptions = {}, create = false): StorePaths | null {
  const root = resolveAssetLibraryRoot(options);
  assertNotSymlink(root, '资产库目录');
  if (!fs.existsSync(root) && !create) return null;
  if (create) fs.mkdirSync(root, { recursive: true });
  if (!fs.statSync(root).isDirectory()) throw new Error(`资产库路径必须是目录：${root}`);
  const rootReal = fs.realpathSync(root);
  const blobsDir = path.join(rootReal, 'blobs');
  const indexPath = path.join(rootReal, 'index.json');
  assertNotSymlink(blobsDir, 'blobs 目录');
  assertNotSymlink(indexPath, 'index.json');
  if (create) {
    fs.mkdirSync(blobsDir, { recursive: true });
    if (!inside(rootReal, fs.realpathSync(blobsDir))) throw new Error(`blobs 目录越出资产库：${blobsDir}`);
  }
  return { root: rootReal, indexPath, blobsDir, txDir: path.join(rootReal, '.tx') };
}
function requireStore(options: AssetLibraryOptions, idOrHash: string): StorePaths {
  const store = storePaths(options);
  if (!store) throw new Error(`资产库不存在或为空：${idOrHash}`);
  return store;
}
function readIndex(store: StorePaths): AssetLibraryIndex {
  if (!fs.existsSync(store.indexPath)) return { format: AssetLibraryFormat, version: 1, assets: [] };
  assertNotSymlink(store.indexPath, 'index.json');
  const parsed = JSON.parse(fs.readFileSync(store.indexPath, 'utf8')) as Partial<AssetLibraryIndex>;
  if (!parsed || parsed.format !== AssetLibraryFormat || parsed.version !== 1 || !Array.isArray(parsed.assets)) {
    throw new Error(`资产库索引格式无效：${store.indexPath}`);
  }
  for (const e of parsed.assets) {
    const okStr = (v: unknown) => typeof v === 'string';
    const okBytes = Number.isSafeInteger(e?.bytes) && e.bytes >= 0;
    if (
      !e ||
      !okStr(e.id) ||
      !okStr(e.name) ||
      !SupportedAssetKinds.includes(e.kind) ||
      !Hex64Re.test(e.sha256) ||
      !okBytes ||
      e.blob_path !== `blobs/${e.sha256}` ||
      !Array.isArray(e.tags)
    ) {
      throw new Error(`资产库索引包含无效记录：${store.indexPath}`);
    }
  }
  return { format: AssetLibraryFormat, version: 1, assets: sortById(parsed.assets) };
}
function writeIndex(s: StorePaths, idx: AssetLibraryIndex): void {
  const body = marshalIndent(
    { format: AssetLibraryFormat, version: 1 as const, assets: sortById(idx.assets) },
    '  ',
    false,
  );
  atomicWrite(s.indexPath, `${body}\n`, 0o600);
}
function blobFilePath(store: StorePaths, digest: string): string {
  if (!Hex64Re.test(digest)) throw new Error(`无效的资产 SHA-256：${digest}`);
  const file = path.join(store.blobsDir, digest);
  if (!inside(store.root, file)) throw new Error('资产 blob 路径越界');
  assertNotSymlink(file, '资产 blob');
  return file;
}
function selectEntry(index: AssetLibraryIndex, idOrHash: string): AssetLibraryEntry {
  const needle = idOrHash.trim();
  if (!needle) throw new Error('资产 ID 不能为空');
  const exact = index.assets.filter((item) => item.id === needle || item.sha256 === needle);
  if (exact.length === 1) return exact[0]!;
  if (/^[a-f0-9]{8,63}$/.test(needle)) {
    const pref = index.assets.filter((item) => item.sha256.startsWith(needle));
    if (pref.length === 1) return pref[0]!;
    if (pref.length > 1) throw new Error(`资产 SHA-256 前缀不唯一：${needle}`);
  }
  throw new Error(`资产不存在：${needle}`);
}

export function addAsset(filePath: string, options: AddAssetOptions): AssetLibraryEntry {
  const source = existingFile(filePath, 'file');
  assertNotSymlink(source, 'file');
  const ext = path.extname(source).toLowerCase() as AssetLibraryEntry['extension'];
  const kind = ExtKind[ext];
  if (!kind) throw new Error(`不支持的资产类型（仅支持 .blend/.glb/.hdr/.json）：${filePath}`);
  const bytes = fs.readFileSync(source);
  if (kind === 'material-recipe') {
    const parsed = JSON.parse(bytes.toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('材质配方 JSON 根节点必须是对象');
  }
  const name = cleanLabel(options.name, 'name');
  const category = cleanLabel(options.category, 'category');
  const license = options.license ? cleanLabel(options.license, 'license') : undefined;
  const { x, y, z } = options.boundsMm ?? { x: 1, y: 1, z: 1 };
  if (options.boundsMm && [x, y, z].some((v) => typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) {
    throw new Error('boundsMm.{x,y,z} 必须是有限正数');
  }
  if (options.polyCount !== undefined && (!Number.isSafeInteger(options.polyCount) || options.polyCount < 0)) {
    throw new Error('polyCount 必须是非负整数');
  }
  const metadata = cleanMetadata(options.metadata);
  const digest = sha256(bytes);
  const store = storePaths(options, true)!;
  const index = readIndex(store);
  const blobPath = blobFilePath(store, digest);
  let createdBlob = false;
  if (fs.existsSync(blobPath)) {
    if (sha256(fs.readFileSync(blobPath)) !== digest) throw new Error(`已有资产 blob 损坏：${digest}`);
  } else {
    atomicWrite(blobPath, bytes, 0o444);
    createdBlob = true;
  }
  const now = new Date().toISOString();
  const existing = index.assets.find((item) => item.sha256 === digest && item.name === name);
  const entry: AssetLibraryEntry = {
    id: existing?.id ?? `${kind}-${digest.slice(0, 12)}-${sha256(name).slice(0, 6)}`,
    name,
    kind,
    extension: ext,
    sha256: digest,
    bytes: bytes.length,
    blob_path: `blobs/${digest}`,
    category,
    ...((license ?? existing?.license) ? { license: license ?? existing?.license } : {}),
    tags: cleanTags(options.tags),
    ...(options.boundsMm ? { boundsMm: { x, y, z } } : existing?.boundsMm ? { boundsMm: existing.boundsMm } : {}),
    ...((options.polyCount ?? existing?.polyCount) !== undefined
      ? { polyCount: options.polyCount ?? existing?.polyCount }
      : {}),
    ...((metadata ?? existing?.metadata) ? { metadata: metadata ?? existing?.metadata } : {}),
    created_at: existing?.created_at ?? now,
    updated_at: now,
  };
  const nextAssets = existing
    ? index.assets.map((item) => (item.id === existing.id ? entry : item))
    : [...index.assets, entry];
  try {
    writeIndex(store, { ...index, assets: nextAssets });
  } catch (err) {
    if (createdBlob && fs.existsSync(blobPath)) removeReadOnly(blobPath);
    throw err;
  }
  return cloneEntry(entry);
}

export function listAssets(options: ListAssetsOptions = {}): AssetLibraryEntry[] {
  const store = storePaths(options);
  if (!store) return [];
  const wanted = cleanTags([...(options.tag ? [options.tag] : []), ...(options.tags ?? [])]);
  const query = options.query?.trim().toLowerCase() ?? '';
  const eq = (a: string | undefined, b: string | undefined) => !b || (a ?? '').toLowerCase() === b.trim().toLowerCase();
  return readIndex(store)
    .assets.filter((item) => {
      if (!eq(item.category, options.category) || (options.kind && item.kind !== options.kind)) return false;
      if (!eq(item.license, options.license) || wanted.some((tag) => !item.tags.includes(tag))) return false;
      const hay = `${item.id} ${item.name} ${item.category} ${item.license ?? ''} ${item.tags.join(' ')}`.toLowerCase();
      return !query || hay.includes(query);
    })
    .sort((a, b) => compareBytes(a.name, b.name) || compareBytes(a.id, b.id))
    .map(cloneEntry);
}

export function getAsset(idOrHash: string, options: GetAssetOptions = {}): AssetGetResult {
  const store = requireStore(options, idOrHash);
  const entry = selectEntry(readIndex(store), idOrHash);
  const blobPath = blobFilePath(store, entry.sha256);
  if (!fs.existsSync(blobPath)) throw new Error(`blob 缺失：${entry.sha256}`);
  const bytes = fs.readFileSync(blobPath);
  const verified = options.verify !== false;
  if (verified && sha256(bytes) !== entry.sha256) throw new Error(`资产 checksum 校验失败：${entry.id}`);
  let copiedTo: string | undefined;
  if (options.copyTo) {
    copiedTo = outputPath(options.copyTo, 'copyTo');
    assertNotSymlink(copiedTo, 'copyTo');
    atomicWrite(copiedTo, bytes, 0o644);
    if (verified && sha256(fs.readFileSync(copiedTo)) !== entry.sha256) {
      fs.rmSync(copiedTo, { force: true });
      throw new Error(`资产导出后校验失败：${copiedTo}`);
    }
  }
  return { entry: cloneEntry(entry), blobPath, verified, ...(copiedTo ? { copiedTo } : {}) };
}

export function verifyAssetLibrary(options: AssetLibraryOptions = {}): AssetLibraryVerification {
  const store = storePaths(options);
  if (!store) return { ok: true, checked: 0, missingBlobs: [], corruptedBlobs: [], orphanBlobs: [] };
  const index = readIndex(store);
  const referenced = new Set<string>();
  const missingBlobs: string[] = [];
  const corruptedBlobs: string[] = [];
  for (const item of index.assets) {
    referenced.add(item.sha256);
    const file = blobFilePath(store, item.sha256);
    if (!fs.existsSync(file)) missingBlobs.push(item.sha256);
    else if (sha256(fs.readFileSync(file)) !== item.sha256) corruptedBlobs.push(item.sha256);
  }
  const disk = fs.existsSync(store.blobsDir) ? fs.readdirSync(store.blobsDir).sort(compareBytes) : [];
  return {
    ok: missingBlobs.length === 0 && corruptedBlobs.length === 0,
    checked: index.assets.length,
    missingBlobs: [...new Set(missingBlobs)].sort(compareBytes),
    corruptedBlobs: [...new Set(corruptedBlobs)].sort(compareBytes),
    orphanBlobs: disk.filter((name) => !name.startsWith('.') && !referenced.has(name)),
  };
}

export function removeAsset(idOrHash: string, options: AssetLibraryOptions = {}): RemoveAssetResult {
  const store = requireStore(options, idOrHash);
  const index = readIndex(store);
  const target = selectEntry(index, idOrHash);
  const remaining = index.assets.filter((item) => item.id !== target.id);
  const blobPath = blobFilePath(store, target.sha256);
  writeIndex(store, { ...index, assets: remaining });
  let blobRemoved = false;
  if (!remaining.some((item) => item.sha256 === target.sha256) && fs.existsSync(blobPath)) {
    try {
      removeReadOnly(blobPath);
      blobRemoved = true;
    } catch (err) {
      writeIndex(store, index);
      throw err;
    }
  }
  return { removed: cloneEntry(target), blobRemoved };
}

export function beginAssetTransaction(options: AssetLibraryOptions = {}): AssetLibraryTransaction {
  const store = storePaths(options, true)!;
  const id = `tx-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const snapDir = path.join(store.txDir, id);
  const snapBlobs = path.join(snapDir, 'blobs');
  fs.mkdirSync(snapBlobs, { recursive: true });
  const indexSnapshot = fs.existsSync(store.indexPath) ? fs.readFileSync(store.indexPath) : null;
  const initialBlobs = fs.existsSync(store.blobsDir)
    ? fs.readdirSync(store.blobsDir).filter((n) => Hex64Re.test(n))
    : [];
  for (const name of initialBlobs) fs.copyFileSync(path.join(store.blobsDir, name), path.join(snapBlobs, name));
  let closed = false;
  return {
    id,
    commit: () => !closed && ((closed = true), removeTree(snapDir)),
    rollback() {
      if (closed) return;
      closed = true;
      const keep = new Set(initialBlobs);
      for (const name of fs.readdirSync(store.blobsDir)) {
        if (Hex64Re.test(name) && !keep.has(name)) removeReadOnly(path.join(store.blobsDir, name));
      }
      for (const name of initialBlobs) {
        const dest = path.join(store.blobsDir, name);
        if (!fs.existsSync(dest)) atomicWrite(dest, fs.readFileSync(path.join(snapBlobs, name)), 0o444);
      }
      if (indexSnapshot) atomicWrite(store.indexPath, indexSnapshot, 0o600);
      else fs.rmSync(store.indexPath, { force: true });
      removeTree(snapDir);
    },
  };
}
