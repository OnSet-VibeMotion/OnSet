/**
 * 用户级独立发布收件箱核心存储（<dataDir>/publish-inbox/<id>/，ONSET_PUBLISH_INBOX_DIR 可覆盖）。
 *
 * 与 projects.json 完全隔离：每个条目目录必须为真实子目录（拒绝符号链接逃逸），
 * 媒体保存为独立快照（优先写时复制，绝不硬链接或保留外部符号链接），
 * 更新草稿/封面时保证 inbox.json 与 publish.md 一致提交并在失败时回滚。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../envutil';
import { atomicWrite, removeTree } from '../fsutil';
import { compareBytes, marshalIndent } from '../gojson';
import { buildPublishMarkdown, normalizeTags, type PublishDraftData, SupportedCoverExtensions } from '../publishbundle';

export const PublishInboxDirEnv = 'ONSET_PUBLISH_INBOX_DIR';
export const PublishInboxMetaFile = 'inbox.json';
const InboxIdPattern = /^[a-z0-9][a-z0-9_-]{1,63}$/;

export interface PublishInboxMeta {
  schema: 1;
  id: string;
  created_at: string;
  updated_at: string;
  label: string;
  source_kind: 'bundle' | 'local-video' | 'folder';
  source_path?: string;
  draft: PublishDraftData;
}

export interface AddLocalVideoInput {
  videoPath: string;
  coverPath?: string;
  title?: string;
  content?: string;
  tags?: string[] | string;
  platform?: string;
  platformTitles?: Record<string, string>;
  platformHashtags?: Record<string, string[]>;
  label?: string;
}

export interface UpdateInboxItemInput {
  label?: string;
  primary_title?: string;
  introduction?: string;
  hashtags?: string[] | string;
  platform?: string;
  platform_titles?: Record<string, string>;
  platform_hashtags?: Record<string, string[]>;
  /** 传入本地图片路径以替换封面；传入空串 "" 以清除封面；undefined 表示不改封面。 */
  cover_path?: string;
}

/** 用户级发布收件箱根目录：ONSET_PUBLISH_INBOX_DIR 优先，否则 <dataDir>/publish-inbox。 */
export function publishInboxDir(env: Record<string, string | undefined> = process.env): string {
  const override = env[PublishInboxDirEnv]?.trim();
  if (override) return path.resolve(override);
  const base = dataDir(env);
  if (base === '') throw new Error('无法确定发布收件箱目录：缺少 HOME 或 ONSET_PUBLISH_INBOX_DIR');
  return path.join(base, 'publish-inbox');
}

export function isValidInboxId(id: string): boolean {
  return InboxIdPattern.test(id);
}

export function generateInboxId(): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, '')
    .slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  return `pub-${stamp}-${rand}`;
}

/** 解析已存在的收件箱条目目录，拒绝符号链接条目与任何越出收件箱根目录的路径。 */
export function resolveInboxItemDir(id: string, env: Record<string, string | undefined> = process.env): string {
  if (!isValidInboxId(id)) throw new Error(`无效的收件箱条目 ID：${id}`);
  const root = publishInboxDir(env);
  if (!fs.existsSync(root)) throw new Error(`找不到发布收件箱条目：${id}`);
  const realRoot = fs.realpathSync(root);
  const candidate = path.join(realRoot, id);
  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(candidate);
  } catch {
    throw new Error(`找不到发布收件箱条目：${id}`);
  }
  if (lst.isSymbolicLink() || !lst.isDirectory()) {
    throw new Error(`无效的收件箱条目目录（不允许符号链接）：${id}`);
  }
  const realDir = fs.realpathSync(candidate);
  if (path.dirname(realDir) !== realRoot) {
    throw new Error(`收件箱条目越出收件箱根目录：${id}`);
  }
  const metaPath = path.join(realDir, PublishInboxMetaFile);
  let metaStat: fs.Stats;
  try {
    metaStat = fs.lstatSync(metaPath);
  } catch {
    throw new Error(`找不到发布收件箱条目：${id}`);
  }
  if (metaStat.isSymbolicLink() || !metaStat.isFile()) {
    throw new Error(`收件箱条目元数据文件非法：${id}`);
  }
  return realDir;
}

/** 解析源路径真实目标并复制为独立快照文件（支持时优先 CoW clone，绝不硬链接或保留符号链接）。 */
export function copySnapshotFile(src: string, dest: string): void {
  const realSrc = fs.realpathSync(src);
  if (!fs.statSync(realSrc).isFile()) throw new Error(`源文件不是普通文件：${src}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.copyFileSync(realSrc, dest, fs.constants.COPYFILE_FICLONE);
  } catch {
    fs.copyFileSync(realSrc, dest);
  }
}

export function normalizeCoverExt(fileNameOrPath: string): string {
  const ext = path.extname(fileNameOrPath).toLowerCase();
  if (!SupportedCoverExtensions.has(ext)) {
    throw new Error(`不支持的封面格式（仅支持 png / jpg / jpeg / webp）：${fileNameOrPath}`);
  }
  return ext === '.jpeg' ? '.jpg' : ext;
}

/**
 * 同步写入 publish.md 与 inbox.json：先准备全部文本，写入 publish.md 后再写 inbox.json；
 * 若第二步失败则回滚第一步，避免两者分裂成不同版本的文案。
 */
export function writeMetaAndPublishMd(dir: string, meta: PublishInboxMeta): void {
  const mdFile = path.join(dir, 'publish.md');
  const metaFile = path.join(dir, PublishInboxMetaFile);
  const nextMd = buildPublishMarkdown(meta.draft);
  const nextMeta = marshalIndent(meta) + '\n';
  const prevMd = fs.existsSync(mdFile) ? fs.readFileSync(mdFile) : null;

  atomicWrite(mdFile, nextMd, 0o644);
  try {
    atomicWrite(metaFile, nextMeta, 0o644);
  } catch (err) {
    try {
      if (prevMd !== null) atomicWrite(mdFile, prevMd, 0o644);
      else fs.rmSync(mdFile, { force: true });
    } catch {
      // 尽力恢复 publish.md。
    }
    throw err;
  }
}

/** 读取单条收件箱元数据。 */
export function readInboxMeta(id: string, env: Record<string, string | undefined> = process.env): PublishInboxMeta {
  const dir = resolveInboxItemDir(id, env);
  const raw = JSON.parse(fs.readFileSync(path.join(dir, PublishInboxMetaFile), 'utf8')) as PublishInboxMeta;
  if (!raw || raw.schema !== 1 || typeof raw.id !== 'string') {
    throw new Error(`收件箱条目元数据格式有误：${id}`);
  }
  return raw;
}

/** 列出收件箱中全部条目（按更新时间倒序）。 */
export function listInboxMetas(env: Record<string, string | undefined> = process.env): PublishInboxMeta[] {
  const root = publishInboxDir(env);
  if (!fs.existsSync(root)) return [];
  const entries = fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => compareBytes(a.name, b.name));
  const out: PublishInboxMeta[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !isValidInboxId(entry.name)) continue;
    const metaFile = path.join(root, entry.name, PublishInboxMetaFile);
    if (!fs.existsSync(metaFile)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as PublishInboxMeta;
      if (parsed && parsed.schema === 1 && parsed.id === entry.name) out.push(parsed);
    } catch {
      // 跳过损坏条目，不拖垮列表。
    }
  }
  out.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || '') || compareBytes(b.id, a.id));
  return out;
}

/** 把指向旧主封面的 platform_covers / cover_images 引用重映射到新主封面（或清除时移除），保留其他平台独立封面。 */
function remapPrimaryCoverRefs(
  draft: PublishDraftData,
  oldCover: string | undefined,
  newCover: string | undefined,
): void {
  if (!oldCover || oldCover === newCover) return;
  if (draft.platform_covers) {
    const next: Record<string, string> = {};
    for (const [plat, rel] of Object.entries(draft.platform_covers)) {
      if (rel === oldCover) {
        if (newCover) next[plat] = newCover;
      } else {
        next[plat] = rel;
      }
    }
    draft.platform_covers = Object.keys(next).length > 0 ? next : undefined;
  }
  if (draft.cover_images) {
    const next = draft.cover_images.filter((img) => img.path !== oldCover).map((img) => ({ ...img }));
    draft.cover_images = next.length > 0 ? next : undefined;
  }
}

function cleanupObsoletePrimaryCovers(dir: string, keepRel?: string): void {
  const mediaDir = path.join(dir, 'media');
  if (!fs.existsSync(mediaDir)) return;
  const keepBase = keepRel ? path.basename(keepRel) : '';
  for (const name of fs.readdirSync(mediaDir)) {
    if (/^cover\.(png|jpg|jpeg|webp)$/i.test(name) && name !== keepBase) {
      fs.rmSync(path.join(mediaDir, name), { force: true });
    }
  }
}

/** 更新收件箱条目的文案、标签、平台标题或封面，并原子重生成 publish.md。 */
export function updateInboxItem(
  id: string,
  patch: UpdateInboxItemInput,
  env: Record<string, string | undefined> = process.env,
): PublishInboxMeta {
  const dir = resolveInboxItemDir(id, env);
  const meta = readInboxMeta(id, env);
  const draft: PublishDraftData = { ...meta.draft };
  const oldCover = draft.cover_path;
  let coverChanged = false;

  if (patch.primary_title !== undefined) draft.primary_title = patch.primary_title;
  if (patch.introduction !== undefined) draft.introduction = patch.introduction;
  if (patch.hashtags !== undefined) draft.hashtags = normalizeTags(patch.hashtags);
  if (patch.platform !== undefined) draft.platform = patch.platform.trim() || 'unspecified';
  if (patch.platform_titles !== undefined) {
    const clean = Object.fromEntries(
      Object.entries(patch.platform_titles)
        .map(([k, v]) => [k.trim(), String(v ?? '').trim()] as const)
        .filter(([k, v]) => k !== '' && v !== ''),
    );
    draft.platform_titles = Object.keys(clean).length > 0 ? clean : undefined;
  }
  if (patch.platform_hashtags !== undefined) {
    const clean = Object.fromEntries(
      Object.entries(patch.platform_hashtags)
        .filter(([k, v]) => k.trim() !== '' && Array.isArray(v))
        .map(([k, v]) => [k.trim(), normalizeTags(v)] as const),
    );
    draft.platform_hashtags = Object.keys(clean).length > 0 ? clean : undefined;
  }

  if (patch.cover_path !== undefined) {
    if (patch.cover_path.trim() === '') {
      remapPrimaryCoverRefs(draft, oldCover, undefined);
      draft.cover_path = undefined;
      coverChanged = true;
    } else {
      const absCover = path.resolve(patch.cover_path);
      if (!fs.existsSync(absCover) || !fs.statSync(absCover).isFile()) throw new Error(`封面文件不存在：${absCover}`);
      const realCover = fs.realpathSync(absCover);
      const currentCoverAbs = oldCover ? path.join(dir, oldCover) : '';
      const sameFile = Boolean(
        currentCoverAbs && fs.existsSync(currentCoverAbs) && fs.realpathSync(currentCoverAbs) === realCover,
      );
      if (!sameFile) {
        const ext = normalizeCoverExt(absCover);
        const nextRel = `media/cover${ext}`;
        const destCover = path.join(dir, 'media', `cover${ext}`);
        const tmpCover = path.join(dir, 'media', `.cover-tmp-${crypto.randomBytes(4).toString('hex')}${ext}`);
        copySnapshotFile(realCover, tmpCover);
        try {
          fs.renameSync(tmpCover, destCover);
        } catch (err) {
          fs.rmSync(tmpCover, { force: true });
          throw err;
        }
        remapPrimaryCoverRefs(draft, oldCover, nextRel);
        draft.cover_path = nextRel;
        coverChanged = true;
      }
    }
  }

  const now = new Date().toISOString();
  const next: PublishInboxMeta = {
    ...meta,
    label: patch.label !== undefined ? patch.label.trim() || meta.label : meta.label,
    updated_at: now,
    draft: { ...draft, generated_at: now },
  };
  writeMetaAndPublishMd(dir, next);
  if (coverChanged) cleanupObsoletePrimaryCovers(dir, next.draft.cover_path);
  return next;
}

/** 通过已读字节替换收件箱条目的封面图（先写新图并提交元数据，成功后再清理旧主封面）。 */
export function replaceInboxCoverBuffer(
  id: string,
  fileName: string,
  content: Buffer,
  env: Record<string, string | undefined> = process.env,
): PublishInboxMeta {
  const dir = resolveInboxItemDir(id, env);
  const meta = readInboxMeta(id, env);
  const ext = normalizeCoverExt(fileName || 'cover.png');
  const nextRel = `media/cover${ext}`;
  const destCover = path.join(dir, 'media', `cover${ext}`);
  fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
  atomicWrite(destCover, content, 0o644);

  const draft: PublishDraftData = { ...meta.draft };
  remapPrimaryCoverRefs(draft, meta.draft.cover_path, nextRel);
  draft.cover_path = nextRel;
  const now = new Date().toISOString();
  const next: PublishInboxMeta = {
    ...meta,
    updated_at: now,
    draft: { ...draft, generated_at: now },
  };
  writeMetaAndPublishMd(dir, next);
  cleanupObsoletePrimaryCovers(dir, nextRel);
  return next;
}

/** 删除收件箱条目目录。 */
export function deleteInboxItem(id: string, env: Record<string, string | undefined> = process.env): void {
  removeTree(resolveInboxItemDir(id, env));
}
