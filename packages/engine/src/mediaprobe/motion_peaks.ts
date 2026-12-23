/**
 * Deterministic silent-picture motion analysis. The algorithm is implemented independently
 * in TypeScript after studying the motion-energy concept in MIT-licensed
 * Aymendjmax/Resol-ui-motion-sound-skill (Copyright 2026 Resolui contributors).
 * No Python or reference-repository code is executed or copied.
 */
import { formatFixed, formatG, goRound } from '../gofmt';
import { videoFPS } from './model';
import { firstLine, runStream } from './run';
import type { Toolchain } from './toolchain';

export const DefaultMotionAnalysisWidth = 160;
export const DefaultMotionAnalysisHeight = 90;
export const DefaultMotionPeakProminence = 0.7;
export const DefaultMotionPeakDistanceFrames = 4;
export const DefaultSceneChangeEnergy = 22;

export interface MotionEnergyFrame {
  frame: number;
  time_s: number;
  energy: number;
}

export interface MotionPeak {
  frame: number;
  time_s: number;
  time_ms: number;
  start_sample: number;
  energy: number;
  prominence: number;
  kind: 'motion' | 'scene_change';
}

export interface MotionPeakAnalysis {
  schema: 1;
  video: string;
  fps: number;
  sample_rate: number;
  samples_per_frame: number;
  frame_count: number;
  duration_seconds: number;
  analysis_width: number;
  analysis_height: number;
  frames: MotionEnergyFrame[];
  motion_peaks: MotionPeak[];
  scene_changes: MotionPeak[];
}

export interface MotionPeakOptions {
  sampleRate?: number;
  minProminence?: number;
  minDistanceFrames?: number;
  sceneChangeEnergy?: number;
  signal?: AbortSignal;
}

function round3(value: number): number {
  return Number(formatFixed(value, 3));
}

function requirePositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} 必须是有限正数`);
}

/** Nominal samples per frame; exact event positions use sampleAtFrame to avoid NTSC drift. */
export function samplesPerFrame(sampleRate: number, fps: number): number {
  return sampleAtFrame(1, sampleRate, fps);
}

/** Sample-locked cumulative clock: exactly 1600 samples per frame at 48 kHz / 30 fps. */
export function sampleAtFrame(frame: number, sampleRate: number, fps: number): number {
  if (!Number.isSafeInteger(frame) || frame < 0) throw new Error('帧号必须是非负安全整数');
  requirePositive(sampleRate, '采样率');
  requirePositive(fps, '帧率');
  return goRound((frame * sampleRate) / fps);
}

/** Pure peak picker, exported so synthetic energy curves can be tested without FFmpeg. */
export function pickMotionPeaks(
  energies: readonly number[],
  fps: number,
  sampleRate = 48_000,
  options: Pick<MotionPeakOptions, 'minProminence' | 'minDistanceFrames' | 'sceneChangeEnergy'> = {},
): MotionPeak[] {
  requirePositive(fps, '帧率');
  requirePositive(sampleRate, '采样率');
  const minProminence = options.minProminence ?? DefaultMotionPeakProminence;
  const minDistance = Math.max(1, goRound(options.minDistanceFrames ?? DefaultMotionPeakDistanceFrames));
  const sceneEnergy = options.sceneChangeEnergy ?? DefaultSceneChangeEnergy;
  requirePositive(minProminence, '运动峰显著度');
  requirePositive(sceneEnergy, '场景切换阈值');
  const candidates: MotionPeak[] = [];
  const radius = Math.max(2, minDistance * 2);

  for (let i = 1; i < energies.length; i++) {
    const energy = energies[i]!;
    const previous = energies[i - 1]!;
    const next = energies[i + 1] ?? 0;
    if (!(energy > previous && energy >= next) || energy < minProminence) continue;
    let leftMin = energy;
    let rightMin = energy;
    for (let j = Math.max(0, i - radius); j < i; j++) leftMin = Math.min(leftMin, energies[j]!);
    for (let j = i + 1; j <= Math.min(energies.length - 1, i + radius); j++) {
      rightMin = Math.min(rightMin, energies[j]!);
    }
    const prominence = energy - (i === energies.length - 1 ? leftMin : Math.max(leftMin, rightMin));
    if (prominence < minProminence) continue;
    candidates.push({
      frame: i,
      time_s: round3(i / fps),
      time_ms: round3((i / fps) * 1000),
      start_sample: sampleAtFrame(i, sampleRate, fps),
      energy: round3(energy),
      prominence: round3(prominence),
      kind: energy >= sceneEnergy ? 'scene_change' : 'motion',
    });
  }

  const accepted: MotionPeak[] = [];
  for (const peak of candidates) {
    const previous = accepted[accepted.length - 1];
    if (previous && peak.frame - previous.frame < minDistance) {
      if (peak.prominence > previous.prominence) accepted[accepted.length - 1] = peak;
    } else {
      accepted.push(peak);
    }
  }
  return accepted;
}

/**
 * Decode a small gray frame stream with FFmpeg and retain only the previous picture plus
 * scalar energies. Memory use is independent of clip duration, unlike a whole-frame decode.
 */
export async function detectMotionPeaks(
  toolchain: Toolchain,
  video: string,
  options: MotionPeakOptions = {},
): Promise<MotionPeakAnalysis> {
  const media = toolchain.probe(video);
  if (!media.video) throw new Error(`文件不含视频流：${video}`);
  const fps = videoFPS(media.video);
  requirePositive(fps, '视频帧率');
  const sampleRate = options.sampleRate ?? 48_000;
  const perFrame = samplesPerFrame(sampleRate, fps);
  const width = DefaultMotionAnalysisWidth;
  const height = DefaultMotionAnalysisHeight;
  const frameBytes = width * height;
  const filter = `fps=${formatG(fps)},scale=${width}:${height}:flags=area,format=gray`;
  const previous = Buffer.alloc(frameBytes);
  const current = Buffer.alloc(frameBytes);
  const energies: number[] = [0];
  let filled = 0;
  let frameIndex = 0;

  const consumeFrame = () => {
    if (frameIndex > 0) {
      let difference = 0;
      for (let i = 0; i < frameBytes; i++) difference += Math.abs(current[i]! - previous[i]!);
      energies.push(difference / frameBytes);
    }
    current.copy(previous);
    frameIndex++;
  };
  const completed = await runStream(
    toolchain.ffmpegPath(),
    [
      '-v',
      'error',
      '-nostdin',
      '-i',
      video,
      '-map',
      '0:v:0',
      '-an',
      '-sn',
      '-dn',
      '-vf',
      filter,
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    toolchain.env,
    {
      signal: options.signal,
      onStdout: (chunk) => {
        let offset = 0;
        while (offset < chunk.length) {
          const count = Math.min(frameBytes - filled, chunk.length - offset);
          chunk.copy(current, filled, offset, offset + count);
          filled += count;
          offset += count;
          if (filled === frameBytes) {
            consumeFrame();
            filled = 0;
          }
        }
      },
    },
  );
  options.signal?.throwIfAborted();
  if (completed.error) throw new Error(`无法解码视频运动帧：${video}（${completed.error}）`);
  if (completed.stderrTail.trim())
    throw new Error(`无法解码视频运动帧：${video}（${firstLine(completed.stderrTail)}）`);
  if (filled !== 0 || frameIndex < 2) throw new Error(`视频没有足够可解码帧：${video}`);

  const peaks = pickMotionPeaks(energies, fps, sampleRate, options);
  return {
    schema: 1,
    video,
    fps,
    sample_rate: sampleRate,
    samples_per_frame: perFrame,
    frame_count: frameIndex,
    duration_seconds: round3(frameIndex / fps),
    analysis_width: width,
    analysis_height: height,
    frames: energies.map((energy, frame) => ({ frame, time_s: round3(frame / fps), energy: round3(energy) })),
    motion_peaks: peaks,
    scene_changes: peaks.filter((peak) => peak.kind === 'scene_change'),
  };
}
