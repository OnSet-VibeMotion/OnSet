/**
 * 纯 Node + FFmpeg 单遍时序频闪与亮度/色度突变探针（blink_map）。
 *
 * 遵循 docs/dev/media-checks.md：所有 FFmpeg / ffprobe 调用集中在 mediaprobe 包内。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import {
  type BlinkAnalyzerConfig,
  BlinkMapAccumulator,
  type BlinkMapReport,
  type BlinkMapSummary,
  DefaultBlinkScanWidth,
  summarizeBlinkMap,
} from './blink_map_core';
import { labeledContactSheetFromVideo } from './contact_sheet';
import { videoFPS } from './mediaprobe';
import { firstLine, runStream } from './run';
import { newToolchain, type Toolchain } from './toolchain';

export * from './blink_map_core';

export interface BlinkMapOptions extends Partial<Omit<BlinkAnalyzerConfig, 'width' | 'height'>> {
  toolchain?: Toolchain;
  env?: Record<string, string>;
  /** 降采样扫描宽度（像素），默认 160。 */
  scanWidth?: number;
  /** 可选：将完整 JSON 报告原子落盘到此路径。 */
  outPath?: string;
  /** 可选：当检测到闪烁帧时，将代表性异常帧拼成带帧号徽章的诊断联系条带 PNG。 */
  contactStripPath?: string;
  signal?: AbortSignal;
}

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

/** 原子写出 blink-map.json。 */
export function writeBlinkMapReportJSON(report: BlinkMapReport, target: string): void {
  atomicWrite(target, Buffer.from(marshalIndent(report) + '\n', 'utf8'), 0o644);
}

/** 读取已落盘的 blink-map.json 并核对视频 SHA-256，防止陈旧报告误报。 */
export function readBlinkMapForVideo(
  file: string,
  videoPath: string,
): { summary: BlinkMapSummary | null; stale: boolean } {
  if (!fs.existsSync(file)) return { summary: null, stale: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { summary: null, stale: false };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { summary: null, stale: false };
  }
  const report = parsed as Partial<BlinkMapReport>;
  if (typeof report.passed !== 'boolean' || typeof report.flickerScore !== 'number') {
    return { summary: null, stale: false };
  }
  const actualSha = hashFileSha256(videoPath);
  if (!report.video_sha256 || !actualSha || report.video_sha256 !== actualSha) {
    return { summary: null, stale: true };
  }
  return { summary: summarizeBlinkMap(report as BlinkMapReport), stale: false };
}

/**
 * 纯 Node + FFmpeg 确定性帧间亮度/色度突变与频闪探针（blink_map）。
 *
 * 自动识别单帧闪白/闪黑、2 帧脉冲、高频交替频闪与意外跳变，并豁免正常单次切镜。
 */
export async function analyzeBlinkMap(videoPath: string, opts: BlinkMapOptions = {}): Promise<BlinkMapReport> {
  const t = opts.toolchain ?? newToolchain(opts.env ?? (process.env as Record<string, string>));
  const media = t.probe(videoPath);
  if (!media.video) throw new Error(`频闪检测失败：视频没有视频流（${videoPath}）`);
  const fps = opts.fps && opts.fps > 0 ? opts.fps : videoFPS(media.video);
  if (!(fps > 0)) throw new Error(`频闪检测需要有效帧率，无法从 ${videoPath} 确定`);

  const targetW = opts.scanWidth && opts.scanWidth > 0 ? opts.scanWidth : DefaultBlinkScanWidth;
  const { width, height } = computeScanSize(media.video.width_px, media.video.height_px, targetW);
  const acc = new BlinkMapAccumulator({
    width,
    height,
    fps,
    knownCutFrames: opts.knownCutFrames,
    spikeDeltaThreshold: opts.spikeDeltaThreshold,
    chromaSpikeThreshold: opts.chromaSpikeThreshold,
    returnTolerance: opts.returnTolerance,
    returnMadTolerance: opts.returnMadTolerance,
    whiteFlashLuma: opts.whiteFlashLuma,
    blackFlashLuma: opts.blackFlashLuma,
    flickerStepThreshold: opts.flickerStepThreshold,
    flickerWindowFrames: opts.flickerWindowFrames,
    minAlternations: opts.minAlternations,
    failScoreThreshold: opts.failScoreThreshold,
  });

  let pending = Buffer.alloc(0);
  const res = await runStream(
    t.ffmpegPath(),
    [
      '-hide_banner',
      '-nostats',
      '-nostdin',
      '-i',
      videoPath,
      '-an',
      '-sn',
      '-dn',
      '-vf',
      `scale=${width}:${height}:flags=area,format=rgb24`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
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
    throw new Error(`频闪检测扫描失败：${videoPath}（${firstLine(res.stderrTail || res.error)}）`);
  }

  const sha = hashFileSha256(videoPath) ?? undefined;
  const report = acc.finalize({ path: videoPath, videoSha256: sha });

  if (opts.contactStripPath && report.flickerFrames.length > 0) {
    // 选取最具代表性的前 6 个闪烁帧（含前后对比帧），输出带帧号徽章的诊断联系条带。
    const picked = new Set<number>();
    for (const ev of report.events) {
      if (ev.peak_frame > 0) picked.add(ev.peak_frame - 1);
      picked.add(ev.peak_frame);
      if (ev.peak_frame + 1 < report.total_frames) picked.add(ev.peak_frame + 1);
      if (picked.size >= 6) break;
    }
    const sorted = [...picked].sort((a, b) => a - b).slice(0, 6);
    labeledContactSheetFromVideo(
      t,
      videoPath,
      sorted.map((frame) => ({ frame, atSeconds: frame / fps })),
      opts.contactStripPath,
      { columns: Math.min(3, sorted.length), tileWidth: 320 },
    );
    report.contactStripPath = opts.contactStripPath;
  }

  if (opts.outPath) {
    report.reportPath = opts.outPath;
    writeBlinkMapReportJSON(report, opts.outPath);
  }
  return report;
}
