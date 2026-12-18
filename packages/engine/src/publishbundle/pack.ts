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
import { compatVersion } from '../version';
import { buildPublishMarkdown, normalizeTags, parsePublishDraft, probeVideoMeta, sha256Buffer } from './draft';
import {
  assertContainedRegularFile,
  assertRegularFile,
  findFallbackCover,
  findProjectVideo,
  mergeDraftOverrides,
  sanitizeCoverExt,
  sanitizeVideoExt,
} from './pack_helpers';
import {
  type PackPublishBundleOptions,
  type PackPublishBundleResult,
  type PublishBundleManifest,
  PublishBundleManifestFile,
  PublishBundleSchema,
  PublishBundleZipLimits,
  type PublishCoverImage,
  type PublishDraftData,
} from './types';
import { validatePublishBundleBytes } from './unpack';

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
    let existingDraft: PublishDraftData;
    if (fs.existsSync(publishFile) || fs.lstatSync(publishFile, { throwIfNoEntry: false })) {
      const realPublish = assertContainedRegularFile(projectRoot, 'publish.md', '发布草稿');
      existingDraft = parsePublishDraft(fs.readFileSync(realPublish, 'utf8'), realPublish);
    } else {
      existingDraft = {
        publish_status: 'ready' as const,
        platform: 'unspecified',
        workflow: 'project',
        primary_title: path.basename(projectRoot),
        introduction: '',
        hashtags: [],
        video: { path: 'final.mp4' },
      };
    }
    absVideo = findProjectVideo(projectRoot, existingDraft.video.path);
    const videoExt = sanitizeVideoExt(absVideo);
    const videoRel = `media/video${videoExt}`;
    const videoMeta = probeVideoMeta(absVideo, videoRel);
    // 仅在旧草稿的 video.sha256 与实际打包字节的哈希一致时复用旧规格，避免回退视频继承另一份视频的规格。
    const sameVideo = Boolean(existingDraft.video.sha256 && existingDraft.video.sha256 === videoMeta.sha256);
    const mergedVideo = sameVideo
      ? {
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
          audio_codec: videoMeta.audio_codec || existingDraft.video.audio_codec || '',
          audio_sample_rate_hz:
            videoMeta.audio_codec === 'none'
              ? null
              : (videoMeta.audio_sample_rate_hz ?? existingDraft.video.audio_sample_rate_hz ?? null),
          audio_channels:
            videoMeta.audio_codec === 'none'
              ? null
              : (videoMeta.audio_channels ?? existingDraft.video.audio_channels ?? null),
        }
      : videoMeta;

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

    const usedCoverKeys = new Set<string>();
    let primaryCoverRel: string | undefined;
    if (primaryCoverAbs) {
      primaryCoverRel = `media/cover${sanitizeCoverExt(primaryCoverAbs)}`;
      extraCovers.set(primaryCoverAbs, primaryCoverRel);
      usedCoverKeys.add(primaryCoverRel.normalize('NFC').toLowerCase());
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
        const baseStem =
          path
            .basename(abs, path.extname(abs))
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 40) || `cover-${extraSeq}`;
        let dest = `media/covers/${baseStem}${ext}`;
        let suffix = 2;
        while (usedCoverKeys.has(dest.normalize('NFC').toLowerCase())) {
          dest = `media/covers/${baseStem}-${suffix}${ext}`;
          suffix++;
        }
        usedCoverKeys.add(dest.normalize('NFC').toLowerCase());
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

  // 预检文件数与体积上限：在 readFileSync 分配内存之前拦截超限素材，ZIP 与目录模式统一生效。
  const plannedFiles = 1 + extraCovers.size + 2; // video + covers + publish.md + manifest
  if (plannedFiles > limits.maxFiles) {
    throw new Error(`发布包文件数超过上限（${limits.maxFiles}）`);
  }
  let budgetBytes = fs.statSync(absVideo).size;
  if (budgetBytes > limits.maxBytes) {
    throw new Error(`视频文件超过发布包大小上限（${limits.maxBytes} 字节）：${absVideo}`);
  }
  for (const absCover of extraCovers.keys()) {
    budgetBytes += fs.statSync(absCover).size;
    if (budgetBytes > limits.maxBytes) {
      throw new Error(`发布包素材总大小超过上限（${limits.maxBytes} 字节）`);
    }
  }

  const videoRel = assertSafeZipPath(draft.video.path);
  const videoBuf = fs.readFileSync(absVideo);
  files.set(videoRel, videoBuf);
  const videoSha256 = sha256Buffer(videoBuf);
  draft.video.sha256 = videoSha256;

  for (const [absCover, relCover] of extraCovers.entries()) {
    files.set(assertSafeZipPath(relCover), fs.readFileSync(absCover));
  }

  const publishMdBuf = Buffer.from(buildPublishMarkdown(draft), 'utf8');
  files.set('publish.md', publishMdBuf);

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
  const totalWithMeta = budgetBytes + publishMdBuf.length + manifestBuf.length;
  if (totalWithMeta > limits.maxBytes) {
    throw new Error(`发布包总大小超过上限（${limits.maxBytes} 字节）`);
  }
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
