/**
 * 便携发布包（.onset-publish.zip）与规范 publish.md 草稿的类型与常量定义。
 *
 * 仅携带成片视频、封面与 publish.md（自动剔除项目源码、分镜、缓存与 .env 密钥），
 * 用于跨设备传输或在无项目上下文的独立上传中心直接交由发布插件上传。
 */
import type { ZipLimits } from '../projectzip';

export const PublishBundleSchema = 1;
export const PublishBundleManifestFile = 'onset-publish-bundle.json';

/** 便携发布包体积上限（1 GiB，兼容高清成片 MP4）与最大文件数。 */
export const PublishBundleZipLimits: ZipLimits = {
  maxBytes: 1024 * 1024 * 1024,
  maxFiles: 100,
};

export const SupportedVideoExtensions = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v']);
export const SupportedCoverExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp']);

export interface PublishBundleFileEntry {
  path: string;
  bytes: number;
  sha256: string;
}

export interface PublishBundleManifest {
  schema: typeof PublishBundleSchema;
  createdAt: string;
  sourceAppVersion: string;
  sourceKind: 'project' | 'local-video';
  videoPath: string;
  videoSha256: string;
  coverPath?: string;
  platformCovers?: Record<string, string>;
  files: PublishBundleFileEntry[];
}

export interface PublishVideoMeta {
  path: string;
  sha256?: string;
  duration_seconds?: number | null;
  width_px?: number | null;
  height_px?: number | null;
  fps?: number | null;
  video_codec?: string;
  pixel_format?: string;
  audio_codec?: string;
  audio_sample_rate_hz?: number | null;
  audio_channels?: number | null;
}

export interface PublishCoverImage {
  platform: string;
  ratio: string;
  orientation?: string;
  path: string;
  width_px?: number;
  height_px?: number;
}

export interface PublishManualCheck {
  status: string;
  note?: string;
}

export interface PublishDraftData {
  publish_status?: 'draft' | 'pending_manual_checks' | 'blocked' | 'ready';
  platform?: string;
  workflow?: string;
  generated_at?: string;
  primary_title: string;
  introduction: string;
  hashtags: string[];
  platform_titles?: Record<string, string>;
  platform_hashtags?: Record<string, string[]>;
  video: PublishVideoMeta;
  cover_path?: string;
  platform_covers?: Record<string, string>;
  cover_images?: PublishCoverImage[];
  cover_title_lines?: string[];
  credits_required?: boolean;
  credits_text?: string;
  manual_checks?: Record<string, PublishManualCheck>;
}

export interface PackPublishBundleOptions {
  /** 从已有 OnSet 项目打包（读 publish.md、成片与封面）。 */
  projectDir?: string;
  /** 从任意本地视频文件打包（无项目也可使用）。 */
  videoPath?: string;
  /** 可选封面图片路径（覆盖项目封面或为独立视频附加封面）。 */
  coverPath?: string;
  /** 主标题（项目模式可选覆盖；本地视频模式缺省取文件名）。 */
  title?: string;
  /** 正文 / 简介。 */
  content?: string;
  /** 话题标签（数组或逗号分隔字符串）。 */
  tags?: string[] | string;
  /** 目标主平台（如 xiaohongshu / douyin / bilibili / unspecified）。 */
  platform?: string;
  /** 按平台覆盖的标题（键为 xiaohongshu / douyin / bilibili 等）。 */
  platformTitles?: Record<string, string>;
  /** 按平台覆盖的话题列表。 */
  platformHashtags?: Record<string, string[]>;
  /** 输出路径（.onset-publish.zip 文件，或 dirMode=true 时的目录路径）。 */
  outPath: string;
  /** true 时导出为未压缩的便携目录，而非 .onset-publish.zip。 */
  dirMode?: boolean;
  /** 限制参数（主要供测试覆盖体积/文件数上限）。 */
  limits?: ZipLimits;
}

export interface PackPublishBundleResult {
  bundle_path: string;
  mode: 'zip' | 'dir';
  source_kind: 'project' | 'local-video';
  title: string;
  video_path: string;
  video_sha256: string;
  cover_path?: string;
  file_count: number;
  bytes: number;
  sha256?: string;
  manifest: PublishBundleManifest;
}

export interface InspectPublishBundleResult {
  bundle_path: string;
  manifest: PublishBundleManifest;
  draft: PublishDraftData;
  files: PublishBundleFileEntry[];
}

export interface UnpackPublishBundleOptions {
  overwrite?: boolean;
  limits?: ZipLimits;
}

export interface UnpackPublishBundleResult {
  destination: string;
  manifest: PublishBundleManifest;
  draft: PublishDraftData;
  file_count: number;
  bytes: number;
}
