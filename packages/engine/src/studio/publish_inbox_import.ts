/**
 * 独立发布收件箱的新条目导入（ZIP 发布包、便携目录、本地视频）：
 * 全部先在隐藏暂存目录完整写入媒体、inbox.json 与 publish.md，最后原子 rename 提交，失败绝不留残骸。
 */
import fs from 'node:fs';
import path from 'node:path';
import { removeTree } from '../fsutil';
import {
  normalizeTags,
  type PublishCoverImage,
  type PublishDraftData,
  parsePublishDraft,
  probeVideoMeta,
  SupportedVideoExtensions,
  unpackPublishBundle,
} from '../publishbundle';
import {
  type AddLocalVideoInput,
  copySnapshotFile,
  generateInboxId,
  normalizeCoverExt,
  type PublishInboxMeta,
  publishInboxDir,
  writeMetaAndPublishMd,
} from './publish_inbox_store';

function assertRegularFile(filePath: string, label: string): string {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`${label}不存在或不是普通文件：${abs}`);
  return fs.realpathSync(abs);
}

function assertContainedRegularFile(realRoot: string, rel: string, label: string): string {
  const candidate = path.resolve(realRoot, rel);
  let realFull: string;
  try {
    realFull = fs.realpathSync(candidate);
  } catch (err) {
    throw new Error(`${label}不存在：${rel}`, { cause: err });
  }
  if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) {
    throw new Error(`${label}越出源目录：${rel}`);
  }
  if (!fs.statSync(realFull).isFile()) throw new Error(`${label}不是普通文件：${rel}`);
  return realFull;
}

/** 在收件箱根目录的隐藏暂存目录完成构造，成功后再原子重命名为正式条目目录。 */
function commitStagedInboxItem(
  root: string,
  id: string,
  populate: (stagingDir: string) => PublishInboxMeta,
): PublishInboxMeta {
  fs.mkdirSync(root, { recursive: true });
  const staging = fs.mkdtempSync(path.join(root, `.staging-${id}-`));
  const dest = path.join(root, id);
  try {
    const meta = populate(staging);
    fs.renameSync(staging, dest);
    return meta;
  } catch (err) {
    removeTree(staging);
    throw err;
  }
}

/** 导入便携发布包（.onset-publish.zip）到收件箱（暂存解包 + 元数据写完后再原子提交）。 */
export function importBundleToInbox(
  bundlePath: string,
  opts: { label?: string } = {},
  env: Record<string, string | undefined> = process.env,
): PublishInboxMeta {
  const root = publishInboxDir(env);
  const id = generateInboxId();
  return commitStagedInboxItem(root, id, (staging) => {
    const unpacked = unpackPublishBundle(bundlePath, staging, { overwrite: true });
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
    writeMetaAndPublishMd(staging, meta);
    return meta;
  });
}

/**
 * 导入未压缩便携发布目录到收件箱：
 * 对 publish.md 与全部媒体做真实路径包含检查，完整保留 publish_status / credits / manual_checks / 平台封面，
 * 复制为独立快照后一次原子提交。
 */
export function importFolderToInbox(
  folderPath: string,
  opts: { label?: string } = {},
  env: Record<string, string | undefined> = process.env,
): PublishInboxMeta {
  const absFolder = fs.realpathSync(path.resolve(folderPath));
  if (!fs.statSync(absFolder).isDirectory()) throw new Error(`源路径不是目录：${absFolder}`);
  const realPublish = assertContainedRegularFile(absFolder, 'publish.md', '发布草稿');
  const parsed = parsePublishDraft(fs.readFileSync(realPublish, 'utf8'), realPublish);
  if (!parsed.video.path) throw new Error(`publish.md 缺少 video.path：${realPublish}`);

  const realVideo = assertContainedRegularFile(absFolder, parsed.video.path, '视频文件');
  const videoExt = path.extname(realVideo).toLowerCase();
  if (!SupportedVideoExtensions.has(videoExt)) {
    throw new Error(`不支持的视频格式（仅支持 mp4 / mov / mkv / webm / m4v）：${parsed.video.path}`);
  }

  const root = publishInboxDir(env);
  const id = generateInboxId();
  return commitStagedInboxItem(root, id, (staging) => {
    fs.mkdirSync(path.join(staging, 'media'), { recursive: true });
    const videoRel = `media/video${videoExt}`;
    const destVideo = path.join(staging, 'media', `video${videoExt}`);
    copySnapshotFile(realVideo, destVideo);
    const probed = probeVideoMeta(destVideo, videoRel);
    const sameVideo = Boolean(parsed.video.sha256 && parsed.video.sha256 === probed.sha256);

    const copiedCovers = new Map<string, string>();
    const usedKeys = new Set<string>();
    let seq = 0;

    let primaryCoverRel: string | undefined;
    if (parsed.cover_path) {
      const realCover = assertContainedRegularFile(absFolder, parsed.cover_path, '主封面');
      const ext = normalizeCoverExt(realCover);
      primaryCoverRel = `media/cover${ext}`;
      copySnapshotFile(realCover, path.join(staging, 'media', `cover${ext}`));
      copiedCovers.set(realCover, primaryCoverRel);
      usedKeys.add(primaryCoverRel.normalize('NFC').toLowerCase());
    }

    const mapExtraCover = (rel: string, label: string): string => {
      const realCover = assertContainedRegularFile(absFolder, rel, label);
      const existing = copiedCovers.get(realCover);
      if (existing) return existing;
      seq++;
      const ext = normalizeCoverExt(realCover);
      const base =
        path
          .basename(realCover, path.extname(realCover))
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 40) || `cover-${seq}`;
      let destRel = `media/covers/${base}${ext}`;
      let n = 2;
      while (usedKeys.has(destRel.normalize('NFC').toLowerCase())) {
        destRel = `media/covers/${base}-${n}${ext}`;
        n++;
      }
      usedKeys.add(destRel.normalize('NFC').toLowerCase());
      copySnapshotFile(realCover, path.join(staging, ...destRel.split('/')));
      copiedCovers.set(realCover, destRel);
      return destRel;
    };

    const platformCovers: Record<string, string> = {};
    for (const [plat, rel] of Object.entries(parsed.platform_covers ?? {})) {
      platformCovers[plat] = mapExtraCover(rel, `平台封面 ${plat}`);
    }
    const coverImages: PublishCoverImage[] = [];
    for (const [idx, img] of (parsed.cover_images ?? []).entries()) {
      coverImages.push({ ...img, path: mapExtraCover(img.path, `封面 cover.images[${idx}]`) });
    }

    const now = new Date().toISOString();
    const draft: PublishDraftData = {
      ...parsed,
      generated_at: parsed.generated_at || now,
      video: sameVideo ? { ...parsed.video, ...probed, path: videoRel, sha256: probed.sha256 } : probed,
      cover_path: primaryCoverRel,
      platform_covers: Object.keys(platformCovers).length > 0 ? platformCovers : undefined,
      cover_images: coverImages.length > 0 ? coverImages : undefined,
    };
    const meta: PublishInboxMeta = {
      schema: 1,
      id,
      created_at: now,
      updated_at: now,
      label: opts.label?.trim() || draft.primary_title.trim() || path.basename(absFolder),
      source_kind: 'folder',
      source_path: absFolder,
      draft,
    };
    writeMetaAndPublishMd(staging, meta);
    return meta;
  });
}

/** 从任意本地视频（+ 可选封面与文案）创建收件箱条目（独立快照 + 暂存原子提交）。 */
export function addLocalVideoToInbox(
  input: AddLocalVideoInput,
  env: Record<string, string | undefined> = process.env,
): PublishInboxMeta {
  const realVideo = assertRegularFile(input.videoPath, '视频文件');
  const videoExt = path.extname(realVideo).toLowerCase();
  if (!SupportedVideoExtensions.has(videoExt)) {
    throw new Error(`不支持的视频格式（仅支持 mp4 / mov / mkv / webm / m4v）：${input.videoPath}`);
  }
  const realCover = input.coverPath?.trim() ? assertRegularFile(input.coverPath, '封面文件') : undefined;
  const coverExt = realCover ? normalizeCoverExt(realCover) : '';

  const root = publishInboxDir(env);
  const id = generateInboxId();
  return commitStagedInboxItem(root, id, (staging) => {
    fs.mkdirSync(path.join(staging, 'media'), { recursive: true });
    const videoRel = `media/video${videoExt}`;
    const destVideo = path.join(staging, 'media', `video${videoExt}`);
    copySnapshotFile(realVideo, destVideo);

    let coverRel: string | undefined;
    if (realCover) {
      coverRel = `media/cover${coverExt}`;
      copySnapshotFile(realCover, path.join(staging, 'media', `cover${coverExt}`));
    }

    const videoMeta = probeVideoMeta(destVideo, videoRel);
    const defaultTitle = path.basename(input.videoPath, path.extname(input.videoPath));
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
      source_path: path.resolve(input.videoPath),
      draft,
    };
    writeMetaAndPublishMd(staging, meta);
    return meta;
  });
}
