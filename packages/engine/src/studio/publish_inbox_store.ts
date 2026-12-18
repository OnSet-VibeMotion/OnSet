/**
 * 用户级独立发布收件箱（<dataDir>/publish-inbox/<id>/，ONSET_PUBLISH_INBOX_DIR 可覆盖）。
 *
 * 与 projects.json 完全隔离：独立上传条目绝不污染项目列表，每个条目目录自身是自包含的轻量迷你工作区
 * （inbox.json + 自动同步的 publish.md + media/video.* + 可选 media/cover.* + 插件写入的 production/<station>/），
 * 使全部现有上传插件（xiaohongshu-upload / douyin-upload / bilibili-upload）无需改动即可直接运行。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../envutil';
import { atomicWrite, removeTree } from '../fsutil';
import { compareBytes, marshalIndent } from '../gojson';
import {
  buildPublishMarkdown,
  normalizeTags,
  type PublishDraftData,
  parsePublishDraft,
  probeVideoMeta,
  SupportedCoverExtensions,
  SupportedVideoExtensions,
  unpackPublishBundle,
} from '../publishbundle';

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

/** 生成不冲突的收件箱条目 ID。 */
function generateInboxId(): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, '')
    .slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  return `pub-${stamp}-${rand}`;
}

/** 解析已存在的收件箱条目目录，拒绝非法 ID 与越界路径。 */
export function resolveInboxItemDir(id: string, env: Record<string, string | undefined> = process.env): string {
  if (!isValidInboxId(id)) throw new Error(`无效的收件箱条目 ID：${id}`);
  const root = publishInboxDir(env);
  const dir = path.resolve(root, id);
  if (path.dirname(dir) !== path.resolve(root)) throw new Error(`无效的收件箱条目路径：${id}`);
  if (!fs.existsSync(path.join(dir, PublishInboxMetaFile))) {
    throw new Error(`找不到发布收件箱条目：${id}`);
  }
  return fs.realpathSync(dir);
}

/** 优先同盘硬链接（零拷贝、仍作为真实普通文件落在 inbox 目录内），跨盘退回复制。 */
function copyOrLinkFile(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) fs.unlinkSync(dest);
  try {
    fs.linkSync(src, dest);
  } catch {
    fs.copyFileSync(src, dest);
  }
}

function writeMetaAndPublishMd(dir: string, meta: PublishInboxMeta): void {
  atomicWrite(path.join(dir, PublishInboxMetaFile), marshalIndent(meta) + '\n', 0o644);
  atomicWrite(path.join(dir, 'publish.md'), buildPublishMarkdown(meta.draft), 0o644);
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
    if (!entry.isDirectory() || !isValidInboxId(entry.name)) continue;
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

/** 导入便携发布包（.onset-publish.zip）到收件箱。 */
export function importBundleToInbox(
  bundlePath: string,
  opts: { label?: string } = {},
  env: Record<string, string | undefined> = process.env,
): PublishInboxMeta {
  const root = publishInboxDir(env);
  fs.mkdirSync(root, { recursive: true });
  const id = generateInboxId();
  const dest = path.join(root, id);
  const unpacked = unpackPublishBundle(bundlePath, dest);
  const now = new Date().toISOString();
  const label = opts.label?.trim() || unpacked.draft.primary_title.trim() || path.basename(bundlePath, '.zip');
  const meta: PublishInboxMeta = {
    schema: 1,
    id,
    created_at: now,
    updated_at: now,
    label,
    source_kind: 'bundle',
    source_path: path.resolve(bundlePath),
    draft: unpacked.draft,
  };
  writeMetaAndPublishMd(dest, meta);
  return meta;
}

/** 导入未压缩的便携发布目录（需包含 publish.md 与视频文件）到收件箱。 */
export function importFolderToInbox(
  folderPath: string,
  opts: { label?: string } = {},
  env: Record<string, string | undefined> = process.env,
): PublishInboxMeta {
  const absFolder = fs.realpathSync(path.resolve(folderPath));
  const publishFile = path.join(absFolder, 'publish.md');
  if (!fs.existsSync(publishFile)) throw new Error(`目录缺少 publish.md：${absFolder}`);
  const parsed = parsePublishDraft(fs.readFileSync(publishFile, 'utf8'), publishFile);
  if (!parsed.video.path) throw new Error(`publish.md 缺少 video.path：${publishFile}`);
  const srcVideo = path.resolve(absFolder, parsed.video.path);
  const realVideo = fs.realpathSync(srcVideo);
  if (realVideo !== absFolder && !realVideo.startsWith(absFolder + path.sep)) {
    throw new Error(`视频路径越出源目录：${parsed.video.path}`);
  }
  let srcCover: string | undefined;
  if (parsed.cover_path) {
    const candidate = path.resolve(absFolder, parsed.cover_path);
    if (fs.existsSync(candidate)) {
      const realCover = fs.realpathSync(candidate);
      if (realCover === absFolder || realCover.startsWith(absFolder + path.sep)) srcCover = realCover;
    }
  }
  const meta = addLocalVideoToInbox(
    {
      videoPath: realVideo,
      coverPath: srcCover,
      title: parsed.primary_title,
      content: parsed.introduction,
      tags: parsed.hashtags,
      platform: parsed.platform,
      platformTitles: parsed.platform_titles,
      platformHashtags: parsed.platform_hashtags,
      label: opts.label?.trim() || parsed.primary_title || path.basename(absFolder),
    },
    env,
  );
  meta.source_kind = 'folder';
  meta.source_path = absFolder;
  const dir = resolveInboxItemDir(meta.id, env);
  writeMetaAndPublishMd(dir, meta);
  return meta;
}

function assertRegular(filePath: string, label: string): string {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`${label}不存在或不是普通文件：${abs}`);
  return abs;
}

/** 从任意本地视频（+ 可选封面与文案）创建收件箱条目。 */
export function addLocalVideoToInbox(
  input: AddLocalVideoInput,
  env: Record<string, string | undefined> = process.env,
): PublishInboxMeta {
  const absVideo = assertRegular(input.videoPath, '视频文件');
  const videoExt = path.extname(absVideo).toLowerCase();
  if (!SupportedVideoExtensions.has(videoExt)) {
    throw new Error(`不支持的视频格式（仅支持 mp4 / mov / mkv / webm / m4v）：${absVideo}`);
  }
  const absCover = input.coverPath?.trim() ? assertRegular(input.coverPath, '封面文件') : undefined;
  const coverExt = absCover ? normalizeCoverExt(absCover) : '';

  const root = publishInboxDir(env);
  fs.mkdirSync(root, { recursive: true });
  const id = generateInboxId();
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, 'media'), { recursive: true });

  try {
    const videoRel = `media/video${videoExt}`;
    const destVideo = path.join(dir, 'media', `video${videoExt}`);
    copyOrLinkFile(absVideo, destVideo);

    let coverRel: string | undefined;
    if (absCover) {
      coverRel = `media/cover${coverExt}`;
      fs.copyFileSync(absCover, path.join(dir, 'media', `cover${coverExt}`));
    }

    const videoMeta = probeVideoMeta(destVideo, videoRel);
    const defaultTitle = path.basename(absVideo, path.extname(absVideo));
    const title = input.title?.trim() || defaultTitle;
    const now = new Date().toISOString();
    const draft: PublishDraftData = {
      publish_status: 'ready',
      platform: input.platform?.trim() || 'unspecified',
      workflow: 'standalone',
      generated_at: now,
      primary_title: title,
      introduction: input.content ?? '',
      hashtags: normalizeTags(input.tags),
      ...(input.platformTitles && Object.keys(input.platformTitles).length > 0
        ? { platform_titles: input.platformTitles }
        : {}),
      ...(input.platformHashtags && Object.keys(input.platformHashtags).length > 0
        ? { platform_hashtags: input.platformHashtags }
        : {}),
      video: videoMeta,
      ...(coverRel ? { cover_path: coverRel } : {}),
    };
    const meta: PublishInboxMeta = {
      schema: 1,
      id,
      created_at: now,
      updated_at: now,
      label: input.label?.trim() || title,
      source_kind: 'local-video',
      source_path: absVideo,
      draft,
    };
    writeMetaAndPublishMd(dir, meta);
    return meta;
  } catch (err) {
    removeTree(dir);
    throw err;
  }
}

function clearOldCovers(dir: string): void {
  const mediaDir = path.join(dir, 'media');
  if (!fs.existsSync(mediaDir)) return;
  for (const name of fs.readdirSync(mediaDir)) {
    if (/^cover\.(png|jpg|jpeg|webp)$/i.test(name)) fs.rmSync(path.join(mediaDir, name), { force: true });
  }
}

function normalizeCoverExt(fileNameOrPath: string): string {
  const ext = path.extname(fileNameOrPath).toLowerCase();
  if (!SupportedCoverExtensions.has(ext)) {
    throw new Error(`不支持的封面格式（仅支持 png / jpg / jpeg / webp）：${fileNameOrPath}`);
  }
  return ext === '.jpeg' ? '.jpg' : ext;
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
      clearOldCovers(dir);
      draft.cover_path = undefined;
      draft.platform_covers = undefined;
      draft.cover_images = undefined;
    } else {
      const absCover = path.resolve(patch.cover_path);
      if (!fs.existsSync(absCover) || !fs.statSync(absCover).isFile()) throw new Error(`封面文件不存在：${absCover}`);
      const ext = normalizeCoverExt(absCover);
      clearOldCovers(dir);
      fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
      fs.copyFileSync(absCover, path.join(dir, 'media', `cover${ext}`));
      draft.cover_path = `media/cover${ext}`;
      draft.cover_images = undefined;
    }
  }

  const now = new Date().toISOString();
  const next: PublishInboxMeta = {
    ...meta,
    label: patch.label?.trim() || draft.primary_title.trim() || meta.label,
    updated_at: now,
    draft: { ...draft, generated_at: now },
  };
  writeMetaAndPublishMd(dir, next);
  return next;
}

/** 通过已读字节替换收件箱条目的封面图（供 multipart 上传用）。 */
export function replaceInboxCoverBuffer(
  id: string,
  fileName: string,
  content: Buffer,
  env: Record<string, string | undefined> = process.env,
): PublishInboxMeta {
  const dir = resolveInboxItemDir(id, env);
  const meta = readInboxMeta(id, env);
  const ext = normalizeCoverExt(fileName || 'cover.png');
  clearOldCovers(dir);
  fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
  atomicWrite(path.join(dir, 'media', `cover${ext}`), content, 0o644);
  const now = new Date().toISOString();
  const next: PublishInboxMeta = {
    ...meta,
    updated_at: now,
    draft: { ...meta.draft, generated_at: now, cover_path: `media/cover${ext}`, cover_images: undefined },
  };
  writeMetaAndPublishMd(dir, next);
  return next;
}

/** 删除收件箱条目目录。 */
export function deleteInboxItem(id: string, env: Record<string, string | undefined> = process.env): void {
  removeTree(resolveInboxItemDir(id, env));
}
