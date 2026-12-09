import { goRound } from '../gofmt';

export type BumperKind = 'intro' | 'outro';

/** 方案 C（焦点取景 · Director's Cut）当前模板与合成器内容版本号；视觉或音效改动时递增即可自动失效旧缓存。 */
export const BumperVersion = 'scheme-c-v1';
export const BumperScheme = 'C' as const;

export const BumperSampleRate = 48_000;
export const BumperChannels = 2;
export const BumperCodec = 'h264';
export const BumperPixelFormat = 'yuv420p';

/** 方案 C 片头 / 片尾设计时长（秒），与确认预览完全一致。 */
export const BumperDurations: Readonly<Record<BumperKind, number>> = {
  intro: 1.65,
  outro: 2.45,
};

/** 缓存目录覆盖环境变量（测试或自定义共享目录使用）。 */
export const BumperCacheDirEnv = 'ONSET_BRAND_BUMPER_CACHE_DIR';

/** 项目内记录已拼装品牌片头/片尾的元数据路径（相对于项目根）。 */
export const BumperReceiptRelPath = 'production/brand-bumpers.json';

/** 将片头或片尾设计时长换算为给定帧率下的精确整数帧数。 */
export function bumperFrameCount(kind: BumperKind, fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) throw new Error(`无效帧率：${fps}`);
  return Math.max(1, goRound(BumperDurations[kind] * fps));
}

/** 给定帧率下片头或片尾的精确时长（秒，等于帧数 / 帧率）。 */
export function bumperDurationSeconds(kind: BumperKind, fps: number): number {
  return bumperFrameCount(kind, fps) / fps;
}

export interface BumperSpec {
  kind: BumperKind;
  widthPx: number;
  heightPx: number;
  fps: number;
  /** true：含 48kHz 立体声电影音效的完整 MP4；false：纯画面无音轨 MP4。 */
  audio?: boolean;
}

export interface BumperCacheEntry {
  kind: BumperKind;
  path: string;
  key: string;
  widthPx: number;
  heightPx: number;
  fps: number;
  frames: number;
  durationSeconds: number;
  audio: boolean;
  cacheHit: boolean;
}

export interface BumperReceipt {
  schema: 1;
  version: string;
  target: string;
  clean_source: string;
  clean_sha256: string;
  output_sha256: string;
  brand_intro: boolean;
  brand_outro: boolean;
  intro_frames: number;
  outro_frames: number;
  main_frames: number;
  fps: number;
  width_px: number;
  height_px: number;
}
