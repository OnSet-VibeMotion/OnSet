import fs from 'node:fs';
import path from 'node:path';
import { goRound } from '../gofmt';
import { videoFPS } from '../mediaprobe';
import type { RgbFrame } from '../mediaprobe/rgb_frames';
import type { Toolchain } from '../mediaprobe/toolchain';
import { detectCuts, type FrameMetric, scanVideo } from './cuts';
import { summarizeMotion, summarizeShotMotion } from './motion';
import { clusterPalette, shotPalette } from './palette';
import { cadenceOf, readStyleDNA } from './probe';
import type { Cadence, MimicShot, MimicTransition, MotionProfile, StyleDNA, StylePalette } from './types';

export interface VideoMeasurement {
  path: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  frameCount: number;
  metrics: FrameMetric[];
  paletteFrames: RgbFrame[];
  shots: MimicShot[];
  cuts: MimicTransition[];
  palette: StylePalette;
  cadence: Cadence;
  motion: MotionProfile;
}

export interface ReferenceMeasurement {
  kind: 'video' | 'probe';
  path: string;
  dna?: StyleDNA;
  video?: VideoMeasurement;
  palette: StylePalette;
  cadence: Cadence;
  motion: MotionProfile;
  shots: MimicShot[];
  cuts: MimicTransition[];
  durationSec: number;
}

export async function measureVideo(
  t: Toolchain,
  input: string,
  signal: AbortSignal | undefined,
  sensitivity: number,
): Promise<VideoMeasurement> {
  signal?.throwIfAborted();
  const video = fs.realpathSync(path.resolve(input));
  if (!fs.statSync(video).isFile()) throw new Error(`不是视频文件：${input}`);
  const media = t.probe(video);
  if (!media.video) throw new Error(`媒体文件不包含视频流：${video}`);
  const fps = videoFPS(media.video);
  if (!(fps > 0)) throw new Error(`无法确定有效帧率：${video}`);
  const frameCount = await t.countFramesAsync(video, signal);
  const scan = await scanVideo(t, video, media.video.width_px, media.video.height_px, frameCount, {
    sensitivity,
    signal,
  });
  if (scan.metrics.length !== frameCount)
    throw new Error(`帧数不一致：ffprobe ${frameCount}，解码 ${scan.metrics.length}`);
  const cuts = detectCuts(scan, fps, sensitivity);
  const bounds = [0, ...cuts.map((cut) => cut.atFrame), frameCount];
  const globalPalette = clusterPalette(scan.paletteFrames);
  const shots: MimicShot[] = bounds.slice(0, -1).map((startFrame, index) => {
    const endFrame = bounds[index + 1]!;
    const motion = summarizeShotMotion(scan.metrics, startFrame, endFrame, fps);
    const frames = scan.paletteFrames.filter((frame) => frame.frame >= startFrame && frame.frame < endFrame);
    return {
      index,
      startFrame,
      endFrame,
      startSec: goRound((startFrame / fps) * 1e6) / 1e6,
      endSec: goRound((endFrame / fps) * 1e6) / 1e6,
      durationSec: goRound(((endFrame - startFrame) / fps) * 1e6) / 1e6,
      paletteHex: frames.length > 0 ? shotPalette(frames) : globalPalette.swatches.slice(0, 3).map((s) => s.hex),
      motionLevel: motion.level,
      motion,
      seamInType: index === 0 ? 'none' : cuts[index - 1]!.type,
      keyframePath: '',
      burstPath: '',
      seamSheetPath: '',
    };
  });
  return {
    path: video,
    width: media.video.width_px,
    height: media.video.height_px,
    fps,
    durationSec: goRound((frameCount / fps) * 1e6) / 1e6,
    frameCount,
    metrics: scan.metrics,
    paletteFrames: scan.paletteFrames,
    shots,
    cuts,
    palette: globalPalette,
    cadence: cadenceOf(shots),
    motion: summarizeMotion(shots.map((shot) => shot.motion)),
  };
}

function siblingSource(probeDir: string, dna: StyleDNA): string | undefined {
  if (path.basename(dna.source.filename) !== dna.source.filename) return undefined;
  const candidate = path.join(path.dirname(probeDir), dna.source.filename);
  try {
    return fs.statSync(candidate).isFile() ? candidate : undefined;
  } catch {
    return undefined;
  }
}

export async function measureReference(
  t: Toolchain,
  input: string,
  signal: AbortSignal | undefined,
  sensitivity: number,
): Promise<ReferenceMeasurement> {
  const resolved = fs.realpathSync(path.resolve(input));
  const probeDir = fs.statSync(resolved).isDirectory()
    ? resolved
    : path.basename(resolved) === 'style-dna.json'
      ? path.dirname(resolved)
      : undefined;
  if (!probeDir) {
    const video = await measureVideo(t, resolved, signal, sensitivity);
    return {
      kind: 'video',
      path: video.path,
      video,
      palette: video.palette,
      cadence: video.cadence,
      motion: video.motion,
      shots: video.shots,
      cuts: video.cuts,
      durationSec: video.durationSec,
    };
  }
  const dna = readStyleDNA(probeDir);
  const source = siblingSource(probeDir, dna);
  const measured = source ? await measureVideo(t, source, signal, sensitivity) : undefined;
  const video =
    measured &&
    measured.width === dna.source.width &&
    measured.height === dna.source.height &&
    measured.frameCount === dna.source.frameCount &&
    Math.abs(measured.fps - dna.source.fps) < 0.000001
      ? measured
      : undefined;
  return {
    kind: 'probe',
    path: probeDir,
    dna,
    video,
    palette: dna.palette,
    cadence: dna.cadence,
    motion: dna.motion,
    shots: dna.shots,
    cuts: dna.transitions.cuts,
    durationSec: dna.source.durationSec,
  };
}
