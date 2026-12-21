/**
 * 纯 Node + FFmpeg 低清（32×18 RGB24）镜间过渡剖面探针入口（join-profile）。
 *
 * 遵循 docs/dev/media-checks.md：所有 FFmpeg / ffprobe 调用集中在 mediaprobe 包内，
 * 零临时图片文件落地、零像素留存。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import {
  DefaultJoinProfileHeight,
  DefaultJoinProfileWidth,
  JoinProfileAccumulator,
  type JoinProfileConfig,
  type JoinProfileReport,
} from './join-profile-core';
import { videoFPS } from './mediaprobe';
import { firstLine, runStream } from './run';
import { newToolchain, type Toolchain } from './toolchain';

export * from './join-profile-core';

export interface JoinProfileOptions extends Partial<Omit<JoinProfileConfig, 'width' | 'height'>> {
  toolchain?: Toolchain;
  env?: Record<string, string>;
  /** 降采样宽度（像素），默认 32。 */
  width?: number;
  /** 降采样高度（像素），默认 18。 */
  height?: number;
  /** 可选：将 JSON 报告原子写出到此路径。 */
  outPath?: string;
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

/** 原子写出 join-profile.json 报告。 */
export function writeJoinProfileReportJSON(report: JoinProfileReport, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  atomicWrite(target, Buffer.from(marshalIndent(report) + '\n', 'utf8'), 0o644);
}

/** 单遍 FFmpeg 管道输出 32×18 RGB24 原始帧流并识别真实硬切与软过渡区间。 */
export async function analyzeJoinProfile(videoPath: string, opts: JoinProfileOptions = {}): Promise<JoinProfileReport> {
  const t = opts.toolchain ?? newToolchain(opts.env ?? (process.env as Record<string, string>));
  const media = t.probe(videoPath);
  if (!media.video) throw new Error(`镜间过渡剖面分析失败：视频没有视频流（${videoPath}）`);
  const fps = opts.fps && opts.fps > 0 ? opts.fps : videoFPS(media.video);
  if (!(fps > 0)) throw new Error(`镜间过渡剖面分析需要有效帧率，无法从 ${videoPath} 确定`);

  const width = opts.width && opts.width >= 8 ? Math.trunc(opts.width) : DefaultJoinProfileWidth;
  const height = opts.height && opts.height >= 8 ? Math.trunc(opts.height) : DefaultJoinProfileHeight;
  const acc = new JoinProfileAccumulator({
    width,
    height,
    fps,
    hardCutPeakThreshold: opts.hardCutPeakThreshold,
    activeDeltaThreshold: opts.activeDeltaThreshold,
    minSceneDelta: opts.minSceneDelta,
    minChangedCellRatio: opts.minChangedCellRatio,
    cellDiffThreshold: opts.cellDiffThreshold,
    gapToleranceFrames: opts.gapToleranceFrames,
    maxSoftJoinSeconds: opts.maxSoftJoinSeconds,
    hardCutMaxFrames: opts.hardCutMaxFrames,
  });

  const shaBefore = hashFileSha256(videoPath);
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
    throw new Error(`镜间过渡剖面扫描失败：${videoPath}（${firstLine(res.stderrTail || res.error)}）`);
  }

  const sha = hashFileSha256(videoPath);
  if (shaBefore === null || sha === null || shaBefore !== sha) {
    throw new Error(`镜间过渡剖面分析失败：扫描期间视频已变化或无法读取（${videoPath}）`);
  }
  const report = acc.finalize({ path: videoPath, videoSha256: sha });
  if (opts.outPath) writeJoinProfileReportJSON(report, opts.outPath);
  return report;
}
