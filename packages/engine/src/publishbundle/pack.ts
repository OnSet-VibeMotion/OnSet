/**
 * 便携发布包打包器：支持从 OnSet 项目目录或任意独立本地视频生成轻量 .onset-publish.zip（或未压缩目录）。
 *
 * 只收录 publish.md（路径自动归一化为 media/video.*、media/cover.*）、视频、封面与清单，
 * 绝不携带项目源码、分镜目录、语音中间产物、缓存或 .env 密钥。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, removeTree } from '../fsutil';
import { compareBytes, marshalIndent } from '../gojson';
import { assertSafeZipPath, buildZip } from '../projectzip';
import { decodeConfig } from '../validate/imageconfig';
import { safeRelative } from '../validate/validate';
import { compatVersion } from '../version';
import { buildPublishMarkdown, normalizeTags, parsePublishDraft, probeVideoMeta, sha256Buffer } from './draft';
import {
  type PackPublishBundleOptions,
  type PackPublishBundleResult,
  type PublishBundleManifest,
  PublishBundleManifestFile,
  PublishBundleSchema,
  PublishBundleZipLimits,
  type PublishCoverImage,
  type PublishDraftData,
  SupportedCoverExtensions,
  SupportedVideoExtensions,
} from './types';
import { validatePublishBundleBytes } from './unpack';

function assertRegularFile(filePath: string, label: string): string {
  const abs = path.resolve(filePath);
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch (err) {
    throw new Error(`${label}不存在或无法访问：${abs}`, { cause: err });
  }
  if (!st.isFile()) throw new Error(`${label}不是普通文件：${abs}`);
  return abs;
}

function assertContainedRegularFile(root: string, rel: string, label: string): string {
  safeRelative(root, rel);
  const full = path.resolve(root, rel);
  const realRoot = fs.realpathSync(root);
  let realFull: string;
  try {
    realFull = fs.realpathSync(full);
  } catch (err) {
    throw new Error(`${label}不存在：${rel}`, { cause: err });
  }
  if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) {
    throw new Error(`${label}越出项目目录：${rel}`);
  }
  if (!fs.statSync(realFull).isFile()) throw new Error(`${label}不是普通文件：${rel}`);
  return realFull;
}

function findProjectVideo(projectRoot: string, draftVideoPath?: string): string {
  const candidates = [draftVideoPath, 'final.mp4', 'production/audio/candidate.mp4'].filter((x): x is string =>
    Boolean(x && x.trim() !== ''),
  );
  for (const rel of candidates) {
    try {
      return assertContainedRegularFile(projectRoot, rel, '成片视频');
    } catch {
      // 尝试下一个候选路径。
    }
  }
  throw new Error(`项目目录里找不到成片视频（检查了 ${candidates.join('、')}）：${projectRoot}`);
}

function findFallbackCover(projectRoot: string): string | undefined {
  const coversDir = path.join(projectRoot, 'covers');
  if (!fs.existsSync(coversDir) || !fs.statSync(coversDir).isDirectory()) return undefined;
  const entries = fs.readdirSync(coversDir).sort(compareBytes);
  for (const name of entries) {
    const ext = path.extname(name).toLowerCase();
    if (!SupportedCoverExtensions.has(ext)) continue;
    const rel = `covers/${name}`;
    try {
      return assertContainedRegularFile(projectRoot, rel, '封面图片');
    } catch {
      // 跳过异常条目。
    }
  }
  return undefined;
}

function sanitizeCoverExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (!SupportedCoverExtensions.has(ext)) {
    throw new Error(`不支持的封面图片格式（仅支持 png / jpg / jpeg / webp）：${filePath}`);
  }
  return ext === '.jpeg' ? '.jpg' : ext;
}

function sanitizeVideoExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (!SupportedVideoExtensions.has(ext)) {
    throw new Error(`不支持的视频格式（仅支持 mp4 / mov / mkv / webm / m4v）：${filePath}`);
  }
  return ext;
}

function mergeDraftOverrides(base: PublishDraftData, opts: PackPublishBundleOptions): PublishDraftData {
  const next: PublishDraftData = { ...base };
  if (opts.title !== undefined && opts.title.trim() !== '') next.primary_title = opts.title.trim();
  if (opts.content !== undefined) next.introduction = opts.content;
  if (opts.tags !== undefined) next.hashtags = normalizeTags(opts.tags);
  if (opts.platform !== undefined && opts.platform.trim() !== '') next.platform = opts.platform.trim();
  if (opts.platformTitles && Object.keys(opts.platformTitles).length > 0) {
    next.platform_titles = { ...(next.platform_titles ?? {}), ...opts.platformTitles };
  }
  if (opts.platformHashtags && Object.keys(opts.platformHashtags).length > 0) {
    next.platform_hashtags = { ...(next.platform_hashtags ?? {}), ...opts.platformHashtags };
  }
  return next;
}

/** 打包便携发布包（.onset-publish.zip 或未压缩目录）。 */
export function packPublishBundle(opts: PackPublishBundleOptions): PackPublishBundleResult {
  const hasProject = Boolean(opts.projectDir && opts.projectDir.trim() !== '');
  const hasVideo = Boolean(opts.videoPath && opts.videoPath.trim() !== '');
  if (!hasProject && !hasVideo) {
    throw new Error('请指定 --project <项目目录> 或 --video <视频文件>');
  }
  if (hasProject && hasVideo) {
    throw new Error('--project 与 --video 不能同时指定');
  }
  if (!opts.outPath || opts.outPath.trim() === '') {
    throw new Error('请指定输出路径 outPath');
  }

  const limits = opts.limits ?? PublishBundleZipLimits;
  const files = new Map<string, Buffer>();
  const sourceKind: 'project' | 'local-video' = hasProject ? 'project' : 'local-video';

  let absVideo: string;
  let draft: PublishDraftData;
  const extraCovers = new Map<string, string>(); // absPath -> bundleRelPath

  if (hasProject) {
    const projectRoot = fs.realpathSync(path.resolve(opts.projectDir!));
    const publishFile = path.join(projectRoot, 'publish.md');
    const existingDraft = fs.existsSync(publishFile)
      ? parsePublishDraft(fs.readFileSync(publishFile, 'utf8'), publishFile)
      : {
          publish_status: 'ready' as const,
          platform: 'unspecified',
          workflow: 'project',
          primary_title: path.basename(projectRoot),
          introduction: '',
          hashtags: [],
          video: { path: 'final.mp4' },
        };
    absVideo = findProjectVideo(projectRoot, existingDraft.video.path);
    const videoExt = sanitizeVideoExt(absVideo);
    const videoRel = `media/video${videoExt}`;
    const videoMeta = probeVideoMeta(absVideo, videoRel);
    const mergedVideo = {
      ...existingDraft.video,
      ...videoMeta,
      path: videoRel,
      sha256: videoMeta.sha256,
      duration_seconds: videoMeta.duration_seconds ?? existingDraft.video.duration_seconds ?? null,
      width_px: videoMeta.width_px ?? existingDraft.video.width_px ?? null,
      height_px: videoMeta.height_px ?? existingDraft.video.height_px ?? null,
      fps: videoMeta.fps ?? existingDraft.video.fps ?? null,
      video_codec: videoMeta.video_codec || existingDraft.video.video_codec || '',
      pixel_format: videoMeta.pixel_format || existingDraft.video.pixel_format || '',
      audio_codec: videoMeta.audio_codec !== 'none' ? videoMeta.audio_codec : existingDraft.video.audio_codec || 'none',
      audio_sample_rate_hz: videoMeta.audio_sample_rate_hz ?? existingDraft.video.audio_sample_rate_hz ?? null,
      audio_channels: videoMeta.audio_channels ?? existingDraft.video.audio_channels ?? null,
    };

    // 解析主封面与平台封面
    let primaryCoverAbs: string | undefined;
    if (opts.coverPath && opts.coverPath.trim() !== '') {
      primaryCoverAbs = assertRegularFile(opts.coverPath, '封面图片');
    } else if (existingDraft.cover_path) {
      try {
        primaryCoverAbs = assertContainedRegularFile(projectRoot, existingDraft.cover_path, '封面图片');
      } catch {
        primaryCoverAbs = findFallbackCover(projectRoot);
      }
    } else {
      primaryCoverAbs = findFallbackCover(projectRoot);
    }

    let primaryCoverRel: string | undefined;
    if (primaryCoverAbs) {
      primaryCoverRel = `media/cover${sanitizeCoverExt(primaryCoverAbs)}`;
      extraCovers.set(primaryCoverAbs, primaryCoverRel);
    }

    const mappedImages: PublishCoverImage[] = [];
    let extraSeq = 0;
    const mapProjectCover = (rel: string): string | undefined => {
      try {
        const abs = assertContainedRegularFile(projectRoot, rel, '平台封面');
        const already = extraCovers.get(abs);
        if (already) return already;
        extraSeq++;
        const ext = sanitizeCoverExt(abs);
        const stem = path
          .basename(abs, path.extname(abs))
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 40);
        const dest = `media/covers/${stem || `cover-${extraSeq}`}${ext}`;
        extraCovers.set(abs, dest);
        return dest;
      } catch {
        return undefined;
      }
    };

    for (const img of existingDraft.cover_images ?? []) {
      const mapped = mapProjectCover(img.path);
      if (mapped) mappedImages.push({ ...img, path: mapped });
    }
    const mappedPlatformCovers: Record<string, string> = {};
    for (const [plat, rel] of Object.entries(existingDraft.platform_covers ?? {})) {
      const mapped = mapProjectCover(rel);
      if (mapped) mappedPlatformCovers[plat] = mapped;
    }

    draft = mergeDraftOverrides(
      {
        ...existingDraft,
        publish_status: existingDraft.publish_status ?? 'ready',
        video: mergedVideo,
        cover_path: primaryCoverRel,
        platform_covers: Object.keys(mappedPlatformCovers).length > 0 ? mappedPlatformCovers : undefined,
        cover_images: mappedImages.length > 0 ? mappedImages : undefined,
      },
      opts,
    );
  } else {
    absVideo = assertRegularFile(opts.videoPath!, '视频文件');
    const videoExt = sanitizeVideoExt(absVideo);
    const videoRel = `media/video${videoExt}`;
    const videoMeta = probeVideoMeta(absVideo, videoRel);
    const defaultTitle = path.basename(absVideo, path.extname(absVideo));

    let coverRel: string | undefined;
    if (opts.coverPath && opts.coverPath.trim() !== '') {
      const absCover = assertRegularFile(opts.coverPath, '封面图片');
      coverRel = `media/cover${sanitizeCoverExt(absCover)}`;
      extraCovers.set(absCover, coverRel);
      // 顺带验证图片文件可读（PNG / JPEG 校验头，WEBP 允许通过）。
      if (coverRel.endsWith('.png') || coverRel.endsWith('.jpg')) {
        try {
          decodeConfig(absCover);
        } catch {
          // 合成测试封面或非标准头不阻塞打包。
        }
      }
    }

    draft = mergeDraftOverrides(
      {
        publish_status: 'ready',
        platform: opts.platform?.trim() || 'unspecified',
        workflow: 'standalone',
        primary_title: opts.title?.trim() || defaultTitle,
        introduction: opts.content ?? '',
        hashtags: normalizeTags(opts.tags),
        video: videoMeta,
        cover_path: coverRel,
      },
      opts,
    );
  }

  const videoRel = assertSafeZipPath(draft.video.path);
  const videoBuf = fs.readFileSync(absVideo);
  files.set(videoRel, videoBuf);
  const videoSha256 = sha256Buffer(videoBuf);
  draft.video.sha256 = videoSha256;

  for (const [absCover, relCover] of extraCovers.entries()) {
    files.set(assertSafeZipPath(relCover), fs.readFileSync(absCover));
  }

  const publishMdText = buildPublishMarkdown(draft);
  files.set('publish.md', Buffer.from(publishMdText, 'utf8'));

  const sortedPaths = [...files.keys()].sort(compareBytes);
  const manifest: PublishBundleManifest = {
    schema: PublishBundleSchema,
    createdAt: new Date().toISOString(),
    sourceAppVersion: compatVersion() || 'dev',
    sourceKind,
    videoPath: videoRel,
    videoSha256,
    ...(draft.cover_path ? { coverPath: draft.cover_path } : {}),
    ...(draft.platform_covers && Object.keys(draft.platform_covers).length > 0
      ? { platformCovers: draft.platform_covers }
      : {}),
    files: sortedPaths.map((p) => {
      const buf = files.get(p)!;
      return { path: p, bytes: buf.length, sha256: sha256Buffer(buf) };
    }),
  };

  const manifestBuf = Buffer.from(marshalIndent(manifest) + '\n', 'utf8');
  const absOut = path.resolve(opts.outPath);

  if (opts.dirMode) {
    if (fs.existsSync(absOut) && fs.readdirSync(absOut).length > 0) {
      throw new Error(`输出目录已存在且非空，拒绝覆盖：${absOut}`);
    }
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    const staging = fs.mkdtempSync(path.join(path.dirname(absOut), '.onset-publish-pack-'));
    let totalBytes = 0;
    try {
      const all = new Map(files);
      all.set(PublishBundleManifestFile, manifestBuf);
      for (const [rel, buf] of all.entries()) {
        const dest = path.join(staging, ...rel.split('/'));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, buf, { mode: 0o644 });
        totalBytes += buf.length;
      }
      if (fs.existsSync(absOut)) fs.rmdirSync(absOut);
      fs.renameSync(staging, absOut);
    } catch (err) {
      removeTree(staging);
      throw err;
    }
    return {
      bundle_path: absOut,
      mode: 'dir',
      source_kind: sourceKind,
      title: draft.primary_title,
      video_path: videoRel,
      video_sha256: videoSha256,
      cover_path: draft.cover_path,
      file_count: files.size,
      bytes: totalBytes,
      manifest,
    };
  }

  const archiveEntries = new Map(files);
  archiveEntries.set(PublishBundleManifestFile, manifestBuf);
  const zipBytes = buildZip(archiveEntries, limits);
  // 落盘前使用与解包完全一致的校验器完成自验。
  validatePublishBundleBytes(zipBytes, limits);
  atomicWrite(absOut, zipBytes, 0o644);

  return {
    bundle_path: absOut,
    mode: 'zip',
    source_kind: sourceKind,
    title: draft.primary_title,
    video_path: videoRel,
    video_sha256: videoSha256,
    cover_path: draft.cover_path,
    file_count: files.size,
    bytes: zipBytes.length,
    sha256: sha256Buffer(zipBytes),
    manifest,
  };
}

/** 根据项目名或视频名生成默认便携发布包输出文件名。 */
export function defaultPublishBundlePath(sourcePath: string, dirMode = false, outDir = process.cwd()): string {
  const abs = path.resolve(sourcePath);
  const stem =
    fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? path.basename(abs) : path.basename(abs, path.extname(abs));
  const safe = stem.replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '_') || 'publish-bundle';
  return path.join(outDir, dirMode ? `${safe}-publish` : `${safe}.onset-publish.zip`);
}
