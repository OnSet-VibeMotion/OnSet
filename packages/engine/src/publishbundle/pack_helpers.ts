/**
 * 便携发布包打包辅助：路径包含校验、成片/封面定位、扩展名校验与草稿覆盖合并。
 */
import fs from 'node:fs';
import path from 'node:path';
import { compareBytes } from '../gojson';
import { safeRelative } from '../validate/validate';
import { normalizeTags } from './draft';
import {
  type PackPublishBundleOptions,
  type PublishDraftData,
  SupportedCoverExtensions,
  SupportedVideoExtensions,
} from './types';

export function assertRegularFile(filePath: string, label: string): string {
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

export function assertContainedRegularFile(root: string, rel: string, label: string): string {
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

export function findProjectVideo(projectRoot: string, draftVideoPath?: string): string {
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

export function findFallbackCover(projectRoot: string): string | undefined {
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

export function sanitizeCoverExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (!SupportedCoverExtensions.has(ext)) {
    throw new Error(`不支持的封面图片格式（仅支持 png / jpg / jpeg / webp）：${filePath}`);
  }
  return ext === '.jpeg' ? '.jpg' : ext;
}

export function sanitizeVideoExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (!SupportedVideoExtensions.has(ext)) {
    throw new Error(`不支持的视频格式（仅支持 mp4 / mov / mkv / webm / m4v）：${filePath}`);
  }
  return ext;
}

export function mergeDraftOverrides(base: PublishDraftData, opts: PackPublishBundleOptions): PublishDraftData {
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
