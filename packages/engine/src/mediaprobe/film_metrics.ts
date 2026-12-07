/**
 * FFmpeg rawvideo 单遍流式成片视觉指标探针（film_metrics）与报告读写入口。
 *
 * 所有 FFmpeg 调用均经 mediaprobe 统一发出，零 Python / OpenCV 依赖。
 * 算法口径参考 MIT 协议的 `qianqiucn/Chiakis-video-skill/scripts/film_metrics.py`。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { analyzeFilmFrames, FilmMetricsAccumulator } from './film_metrics_core';
import {
  type CutMotionContinuity,
  DefaultFilmMetricsWidth,
  type FilmMetricsOptions,
  type FilmMetricsReport,
  type FilmMetricsSummary,
} from './film_metrics_types';
import { videoFPS } from './mediaprobe';
import { firstLine, run, runStream } from './run';
import type { Toolchain } from './toolchain';

export {
  type AccumulatorConfig,
  analyzeFilmFrames,
  computeCutContinuity,
  FilmMetricsAccumulator,
} from './film_metrics_core';
export * from './film_metrics_types';

function hashFileSha256(file: string): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const hash = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
    }
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function computeScanSize(srcW: number, srcH: number, targetW: number): { width: number; height: number } {
  const width = Math.max(16, Math.min(srcW, Math.trunc(targetW / 2) * 2));
  const rawH = Math.round((width * srcH) / Math.max(1, srcW));
  const height = Math.max(16, rawH % 2 === 0 ? rawH : rawH + 1);
  return { width, height };
}

/** 原子写出 film-metrics.json。 */
export function writeFilmMetricsReportJSON(report: FilmMetricsReport, target: string): void {
  atomicWrite(target, Buffer.from(marshalIndent(report) + '\n', 'utf8'), 0o644);
}

/** 读取已落盘的 film-metrics.json 并核对视频 SHA-256，防陈旧报告误报。 */
export function readFilmMetricsForVideo(
  file: string,
  videoPath: string,
): { summary: FilmMetricsSummary | null; cut_continuity: CutMotionContinuity[]; stale: boolean } {
  if (!fs.existsSync(file)) return { summary: null, cut_continuity: [], stale: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { summary: null, cut_continuity: [], stale: false };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { summary: null, cut_continuity: [], stale: false };
  }
  const report = parsed as Partial<FilmMetricsReport>;
  if (!report.summary || typeof report.summary.total_frames !== 'number') {
    return { summary: null, cut_continuity: [], stale: false };
  }
  const actualSha = hashFileSha256(videoPath);
  if (!report.video_sha256 || !actualSha || report.video_sha256 !== actualSha) {
    return { summary: null, cut_continuity: [], stale: true };
  }
  return {
    summary: report.summary,
    cut_continuity: Array.isArray(report.cut_continuity) ? report.cut_continuity : [],
    stale: false,
  };
}

/** 单遍 FFmpeg rawvideo 灰度流扫描视频并返回结构化视觉质量指标。 */
export async function runFilmMetrics(t: Toolchain, opts: FilmMetricsOptions): Promise<FilmMetricsReport> {
  const media = t.probe(opts.video);
  if (!media.video) throw new Error(`视觉指标分析失败：视频没有视频流（${opts.video}）`);
  const fps = opts.fps && opts.fps > 0 ? opts.fps : videoFPS(media.video);
  if (!(fps > 0)) throw new Error(`视觉指标分析需要有效帧率，无法从 ${opts.video} 确定`);

  const targetW = opts.scanWidth && opts.scanWidth > 0 ? opts.scanWidth : DefaultFilmMetricsWidth;
  const { width, height } = computeScanSize(media.video.width_px, media.video.height_px, targetW);
  const acc = new FilmMetricsAccumulator({
    width,
    height,
    fps,
    heldMadThreshold: opts.heldMadThreshold,
    flashLumaThreshold: opts.flashLumaThreshold,
    blackoutLumaThreshold: opts.blackoutLumaThreshold,
    edgeGradThreshold: opts.edgeGradThreshold,
    attentionHolds: opts.attentionHolds,
    isAttentionHold: opts.isAttentionHold,
  });

  let pending = Buffer.alloc(0);
  const res = await runStream(
    t.ffmpegPath(),
    [
      '-hide_banner',
      '-nostats',
      '-nostdin',
      '-i',
      opts.video,
      '-an',
      '-sn',
      '-dn',
      '-vf',
      `scale=${width}:${height}:flags=area,format=gray`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1',
    ],
    t.env,
    {
      signal: opts.signal,
      onStdout: (chunk) => {
        const combined = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
        let offset = 0;
        while (offset + acc.frameBytes <= combined.length) {
          acc.pushFrame(combined, offset);
          offset += acc.frameBytes;
        }
        pending = offset < combined.length ? Buffer.from(combined.subarray(offset)) : Buffer.alloc(0);
      },
    },
  );
  if (res.error) {
    throw new Error(`视觉指标扫描失败：${opts.video}（${firstLine(res.stderrTail || res.error)}）`);
  }
  const sha = hashFileSha256(opts.video) ?? undefined;
  const report = acc.finalize({ path: opts.video, videoSha256: sha, cuts: opts.cuts });
  if (opts.outPath) writeFilmMetricsReportJSON(report, opts.outPath);
  return report;
}

/** 轻量测量相邻两镜头（前镜末 3 帧 vs 后镜首 3 帧）的切点运动连续性（供 scene_seams 报告使用）。 */
export function measureSeamMotionContinuity(
  t: Toolchain,
  prevVideo: string,
  prevTotalFrames: number,
  nextVideo: string,
  fps: number,
  scanWidth = 160,
): CutMotionContinuity | null {
  const media = t.probe(prevVideo);
  if (!media.video || prevTotalFrames < 3) return null;
  const { width, height } = computeScanSize(media.video.width_px, media.video.height_px, scanWidth);
  const frameBytes = width * height;
  const ffmpeg = t.ffmpegPath();
  const vf = `scale=${width}:${height}:flags=area,format=gray`;

  const tailStart = Math.max(0, (prevTotalFrames - 3) / fps);
  const prevRan = run(
    ffmpeg,
    [
      '-v',
      'error',
      '-ss',
      String(tailStart),
      '-i',
      prevVideo,
      '-an',
      '-vf',
      vf,
      '-frames:v',
      '3',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1',
    ],
    t.env,
  );
  const nextRan = run(
    ffmpeg,
    [
      '-v',
      'error',
      '-i',
      nextVideo,
      '-an',
      '-vf',
      vf,
      '-frames:v',
      '3',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1',
    ],
    t.env,
  );
  if (prevRan.error || nextRan.error) return null;
  const prevCount = Math.floor(prevRan.stdout.length / frameBytes);
  const nextCount = Math.floor(nextRan.stdout.length / frameBytes);
  if (prevCount < 1 || nextCount < 1) return null;

  const frames: Uint8Array[] = [];
  for (let i = 0; i < prevCount; i++) frames.push(prevRan.stdout.subarray(i * frameBytes, (i + 1) * frameBytes));
  for (let i = 0; i < nextCount; i++) frames.push(nextRan.stdout.subarray(i * frameBytes, (i + 1) * frameBytes));
  const report = analyzeFilmFrames(frames, width, height, { fps, cuts: [{ frame: prevCount }] });
  return report.cut_continuity[0] ?? null;
}
