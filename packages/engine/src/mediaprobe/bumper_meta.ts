/**
 * 品牌片头/片尾（brand-bumper）轻量 sidecar 元数据与帧检忽略区间工具。
 * sidecar 与成片同目录（<stem>.bumper-meta.json），记录精确片头/片尾帧区间与源视频 SHA-256，
 * 供 frame-qc 在不修改 MP4 字节/哈希的前提下准确跳过官方品牌片头/片尾。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { goRound } from './gofmt';

export const BumperSidecarSchemaVersion = 1;
export const BumperSidecarSuffix = '.bumper-meta.json';
export const BumperSidecarSource = 'onset-brand-bumper';

export type IgnoredRangeReason = 'bumper_intro' | 'bumper_outro' | 'ignore_head_ms' | 'ignore_tail_ms';

export interface IgnoredFrameRange {
  reason: IgnoredRangeReason;
  start_frame: number;
  end_frame: number;
  start_seconds: number;
  end_seconds: number;
}

export interface BumperSidecarMeta {
  schema: typeof BumperSidecarSchemaVersion;
  source: typeof BumperSidecarSource;
  video_sha256: string;
  fps: number;
  intro_frames: number;
  outro_frames: number;
  main_frames: number;
  total_frames: number;
  ranges: IgnoredFrameRange[];
}

function round3(value: number): number {
  return goRound(value * 1000) / 1000;
}

/** 返回与目标视频对应的 sidecar 路径：<dir>/<stem>.bumper-meta.json。 */
export function bumperSidecarPath(videoPath: string): string {
  const abs = path.resolve(videoPath);
  const ext = path.extname(abs);
  const stem = path.basename(abs, ext) || 'video';
  return path.join(path.dirname(abs), `${stem}${BumperSidecarSuffix}`);
}

/** 根据片头/片尾精确帧数生成忽略区间列表。 */
export function buildBumperIgnoredRanges(params: {
  introFrames: number;
  outroFrames: number;
  totalFrames: number;
  fps: number;
}): IgnoredFrameRange[] {
  const { introFrames, outroFrames, totalFrames, fps } = params;
  if (!(totalFrames > 0) || !(fps > 0)) return [];
  const ranges: IgnoredFrameRange[] = [];
  if (introFrames > 0) {
    const end = Math.min(totalFrames - 1, Math.max(0, introFrames - 1));
    ranges.push({
      reason: 'bumper_intro',
      start_frame: 0,
      end_frame: end,
      start_seconds: 0,
      end_seconds: round3((end + 1) / fps),
    });
  }
  if (outroFrames > 0) {
    const start = Math.max(0, Math.min(totalFrames - 1, totalFrames - outroFrames));
    const end = totalFrames - 1;
    ranges.push({
      reason: 'bumper_outro',
      start_frame: start,
      end_frame: end,
      start_seconds: round3(start / fps),
      end_seconds: round3((end + 1) / fps),
    });
  }
  return ranges;
}

/** 根据 --ignore-head-ms / --ignore-tail-ms 生成忽略区间列表。 */
export function buildHeadTailIgnoredRanges(params: {
  ignoreHeadMs?: number;
  ignoreTailMs?: number;
  totalFrames: number;
  fps: number;
}): IgnoredFrameRange[] {
  const { totalFrames, fps } = params;
  if (!(totalFrames > 0) || !(fps > 0)) return [];
  const ranges: IgnoredFrameRange[] = [];
  const headMs = params.ignoreHeadMs ?? 0;
  if (headMs > 0) {
    const headFrames = Math.ceil((headMs / 1000) * fps);
    if (headFrames > 0) {
      const end = Math.min(totalFrames - 1, headFrames - 1);
      ranges.push({
        reason: 'ignore_head_ms',
        start_frame: 0,
        end_frame: end,
        start_seconds: 0,
        end_seconds: round3((end + 1) / fps),
      });
    }
  }
  const tailMs = params.ignoreTailMs ?? 0;
  if (tailMs > 0) {
    const tailFrames = Math.ceil((tailMs / 1000) * fps);
    if (tailFrames > 0) {
      const start = Math.max(0, totalFrames - tailFrames);
      const end = totalFrames - 1;
      ranges.push({
        reason: 'ignore_tail_ms',
        start_frame: start,
        end_frame: end,
        start_seconds: round3(start / fps),
        end_seconds: round3((end + 1) / fps),
      });
    }
  }
  return ranges;
}

/** 删除视频对应的 sidecar 文件（不存在时静默忽略）。 */
export function removeBumperSidecar(videoPath: string): void {
  fs.rmSync(bumperSidecarPath(videoPath), { force: true });
}

/** 原子写出视频对应的 bumper-meta sidecar；无片头/片尾时自动清理旧 sidecar。 */
export function writeBumperSidecar(
  videoPath: string,
  meta: Omit<BumperSidecarMeta, 'schema' | 'source' | 'ranges'>,
): BumperSidecarMeta | null {
  if (meta.intro_frames <= 0 && meta.outro_frames <= 0) {
    removeBumperSidecar(videoPath);
    return null;
  }
  const ranges = buildBumperIgnoredRanges({
    introFrames: meta.intro_frames,
    outroFrames: meta.outro_frames,
    totalFrames: meta.total_frames,
    fps: meta.fps,
  });
  const payload: BumperSidecarMeta = {
    schema: BumperSidecarSchemaVersion,
    source: BumperSidecarSource,
    video_sha256: meta.video_sha256,
    fps: meta.fps,
    intro_frames: meta.intro_frames,
    outro_frames: meta.outro_frames,
    main_frames: meta.main_frames,
    total_frames: meta.total_frames,
    ranges,
  };
  atomicWrite(bumperSidecarPath(videoPath), Buffer.from(marshalIndent(payload) + '\n', 'utf8'), 0o644);
  return payload;
}

/** 读取并核对目标视频的 bumper sidecar；缺失、损坏或 SHA-256 不匹配时返回 null。 */
export function readBumperMetaForVideo(videoPath: string, actualSha256: string | null): BumperSidecarMeta | null {
  const file = bumperSidecarPath(videoPath);
  if (!fs.existsSync(file) || !actualSha256) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Partial<BumperSidecarMeta>;
  if (
    obj.schema !== BumperSidecarSchemaVersion ||
    obj.source !== BumperSidecarSource ||
    typeof obj.video_sha256 !== 'string' ||
    obj.video_sha256 !== actualSha256 ||
    !Array.isArray(obj.ranges)
  ) {
    return null;
  }
  const ranges: IgnoredFrameRange[] = [];
  for (const raw of obj.ranges) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Partial<IgnoredFrameRange>;
    if (
      (r.reason === 'bumper_intro' || r.reason === 'bumper_outro') &&
      typeof r.start_frame === 'number' &&
      typeof r.end_frame === 'number' &&
      Number.isInteger(r.start_frame) &&
      Number.isInteger(r.end_frame) &&
      r.start_frame >= 0 &&
      r.end_frame >= r.start_frame
    ) {
      ranges.push({
        reason: r.reason,
        start_frame: r.start_frame,
        end_frame: r.end_frame,
        start_seconds: typeof r.start_seconds === 'number' ? r.start_seconds : 0,
        end_seconds: typeof r.end_seconds === 'number' ? r.end_seconds : 0,
      });
    }
  }
  if (ranges.length === 0) return null;
  return {
    schema: BumperSidecarSchemaVersion,
    source: BumperSidecarSource,
    video_sha256: obj.video_sha256,
    fps: typeof obj.fps === 'number' ? obj.fps : 0,
    intro_frames: typeof obj.intro_frames === 'number' ? obj.intro_frames : 0,
    outro_frames: typeof obj.outro_frames === 'number' ? obj.outro_frames : 0,
    main_frames: typeof obj.main_frames === 'number' ? obj.main_frames : 0,
    total_frames: typeof obj.total_frames === 'number' ? obj.total_frames : 0,
    ranges,
  };
}

/** 判定单个帧号是否落在任意忽略区间内。 */
export function isFrameInRanges(frame: number, ranges: readonly IgnoredFrameRange[]): boolean {
  for (const r of ranges) {
    if (frame >= r.start_frame && frame <= r.end_frame) return true;
  }
  return false;
}

/** 从闭区间 [startFrame, endFrame] 中剔除全部忽略区间，返回剩余未覆盖子区间。 */
export function subtractFrameRanges(
  startFrame: number,
  endFrame: number,
  ignored: readonly IgnoredFrameRange[],
): Array<[number, number]> {
  if (endFrame < startFrame) return [];
  if (ignored.length === 0) return [[startFrame, endFrame]];
  const sorted = ignored
    .filter((r) => r.end_frame >= startFrame && r.start_frame <= endFrame)
    .sort((a, b) => a.start_frame - b.start_frame || a.end_frame - b.end_frame);
  if (sorted.length === 0) return [[startFrame, endFrame]];
  const out: Array<[number, number]> = [];
  let cursor = startFrame;
  for (const r of sorted) {
    if (r.start_frame > cursor) {
      out.push([cursor, Math.min(endFrame, r.start_frame - 1)]);
    }
    if (r.end_frame + 1 > cursor) cursor = r.end_frame + 1;
    if (cursor > endFrame) break;
  }
  if (cursor <= endFrame) out.push([cursor, endFrame]);
  return out;
}
