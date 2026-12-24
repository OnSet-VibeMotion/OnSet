import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { marshalIndent } from '../gojson';
import { newToolchain, videoFPS } from '../mediaprobe';
import { analyzeAudio } from './audio';
import { commitStagedArtifacts, discardStagedArtifacts, stageArtifacts } from './burst';
import { detectCuts, floor6, frameSeconds, scanVideo } from './cuts';
import { parseStyleDNA } from './dna';
import { summarizeLayout, summarizeMotion, summarizeShotMotion } from './motion';
import { prepareProbeOutput } from './output_guard';
import { clusterPalette, shotPalette } from './palette';
import type { Cadence, MimicShot, ProbeOptions, ProbeResult, StyleDNA } from './types';
import { StyleDNASchemaVersion } from './types';
import { renderVideoMD } from './video_md';

function aspectOf(width: number, height: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(width, height);
  return `${width / divisor}:${height / divisor}`;
}

export function cadenceOf(
  shots: readonly Pick<MimicShot, 'durationSec'>[],
  audio?: { bpmHint?: number; energy: Cadence['audioEnergyProfile'] },
): Cadence {
  const durations = shots.map((shot) => shot.durationSec);
  const sorted = [...durations].sort((a, b) => a - b);
  const average = durations.reduce((sum, n) => sum + n, 0) / Math.max(1, durations.length);
  const duration = durations.reduce((sum, n) => sum + n, 0);
  const cutsPerMinute = duration > 0 ? floor6((Math.max(0, shots.length - 1) * 60) / duration) : 0;
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length === 0
      ? 0
      : sorted.length % 2 === 1
        ? sorted[middle]!
        : floor6((sorted[middle - 1]! + sorted[middle]!) / 2);
  return {
    shotCount: shots.length,
    avgShotSec: floor6(average),
    medianShotSec: median,
    minShotSec: sorted[0] ?? 0,
    maxShotSec: sorted.at(-1) ?? 0,
    cutsPerMinute,
    pacing: average < 1.6 ? 'fast' : average < 4 ? 'medium' : 'measured',
    ...(audio?.bpmHint !== undefined ? { bpmHint: audio.bpmHint } : {}),
    ...(audio?.energy ? { audioEnergyProfile: audio.energy } : {}),
  };
}

function assertProbeOptions(options: ProbeOptions): { maxShots: number; sensitivity: number } {
  const maxShots = options.maxShots ?? 24;
  const sensitivity = options.sensitivity ?? 0.45;
  if (!Number.isInteger(maxShots) || maxShots < 1 || maxShots > 100) throw new Error('maxShots 必须是 1..100 的整数');
  if (!Number.isFinite(sensitivity) || sensitivity < 0 || sensitivity > 1)
    throw new Error('sensitivity 必须在 0..1 之间');
  return { maxShots, sensitivity };
}

function safeSourceFilename(video: string): string {
  const cleaned = path.basename(video).replace(/[\x00-\x1f\x7f]/g, '_');
  const singleLine = [...cleaned].slice(0, 1024).join('').trim();
  return singleLine || 'reference-video';
}

export async function probeVideo(videoPath: string, options: ProbeOptions = {}): Promise<ProbeResult> {
  options.signal?.throwIfAborted();
  const { maxShots, sensitivity } = assertProbeOptions(options);
  const video = fs.realpathSync(path.resolve(videoPath));
  if (!fs.statSync(video).isFile()) throw new Error(`不是视频文件：${videoPath}`);
  const outDir = prepareProbeOutput(video, options.outDir);
  const t = newToolchain(options.env ?? envMap());
  const media = t.probe(video);
  options.signal?.throwIfAborted();
  if (!media.video) throw new Error(`媒体文件不包含视频流：${video}`);
  const fps = videoFPS(media.video);
  if (!(fps > 0) || media.video.fps_num <= 0 || media.video.fps_den <= 0) throw new Error(`无法确定有效帧率：${video}`);
  const frameCount = await t.countFramesAsync(video, options.signal);
  if (frameCount < 1) throw new Error(`视频没有帧：${video}`);
  const scan = await scanVideo(t, video, media.video.width_px, media.video.height_px, frameCount, {
    sensitivity,
    signal: options.signal,
  });
  if (scan.metrics.length !== frameCount)
    throw new Error(`帧数不一致：ffprobe ${frameCount}，解码 ${scan.metrics.length}`);
  const cuts = detectCuts(scan, fps, sensitivity);
  const bounds = [0, ...cuts.map((cut) => cut.atFrame), frameCount];
  const shots: MimicShot[] = bounds.slice(0, -1).map((startFrame, index) => {
    const endFrame = bounds[index + 1]!;
    const motion = summarizeShotMotion(scan.metrics, startFrame, endFrame, fps);
    const paletteFrames = scan.paletteFrames.filter((frame) => frame.frame >= startFrame && frame.frame < endFrame);
    return {
      index,
      startFrame,
      endFrame,
      startSec: frameSeconds(startFrame, fps),
      endSec: frameSeconds(endFrame, fps),
      durationSec: frameSeconds(endFrame - startFrame, fps),
      paletteHex: paletteFrames.length > 0 ? shotPalette(paletteFrames) : [],
      motionLevel: motion.level,
      motion,
      seamInType: index === 0 ? 'none' : cuts[index - 1]!.type,
      keyframePath: '',
      burstPath: '',
      seamSheetPath: '',
    };
  });
  const staged = await stageArtifacts(t, video, outDir, shots, cuts, maxShots, options.signal);
  const styleDNAPath = path.join(outDir, 'style-dna.json');
  const videoMDPath = path.join(outDir, 'VIDEO.md');
  try {
    options.signal?.throwIfAborted();
    const audio = media.audio ? await analyzeAudio(t, video, frameCount / fps, options.signal) : undefined;
    options.signal?.throwIfAborted();
    const layout = summarizeLayout(scan.metrics);
    const dna: StyleDNA = {
      schema_version: StyleDNASchemaVersion,
      source_assets_copied: false,
      source: {
        filename: safeSourceFilename(video),
        width: media.video.width_px,
        height: media.video.height_px,
        fps: goRound(fps * 1e6) / 1e6 + 0,
        fpsRational: `${media.video.fps_num}/${media.video.fps_den}`,
        durationSec: frameSeconds(frameCount, fps),
        frameCount,
        aspect: aspectOf(media.video.width_px, media.video.height_px),
        hasAudio: media.audio !== null,
      },
      palette: clusterPalette(scan.paletteFrames),
      cadence: cadenceOf(shots, audio),
      motion: summarizeMotion(shots.map((shot) => shot.motion)),
      transitions: {
        hard_cut: cuts.filter((cut) => cut.type === 'hard_cut').length,
        soft_dissolve: cuts.filter((cut) => cut.type === 'soft_dissolve').length,
        flash_cut: cuts.filter((cut) => cut.type === 'flash_cut').length,
        whip_or_motion_cut: cuts.filter((cut) => cut.type === 'whip_or_motion_cut').length,
        cuts,
      },
      typography: layout.typography,
      layout: layout.layout,
      shots,
    };
    const validated = parseStyleDNA(dna);
    const stagedDNAPath = path.join(staged.workDir, 'style-dna.json');
    const stagedVideoMDPath = path.join(staged.workDir, 'VIDEO.md');
    atomicWrite(stagedDNAPath, marshalIndent(validated) + '\n', 0o644);
    atomicWrite(stagedVideoMDPath, renderVideoMD(validated), 0o644);
    options.signal?.throwIfAborted();
    commitStagedArtifacts(staged, [
      { staging: stagedDNAPath, target: styleDNAPath },
      { staging: stagedVideoMDPath, target: videoMDPath },
    ]);
    return { dna: validated, outDir, styleDNAPath, videoMDPath };
  } finally {
    discardStagedArtifacts(staged);
  }
}

export function readStyleDNA(probeDir: string): StyleDNA {
  const file = path.join(path.resolve(probeDir), 'style-dna.json');
  try {
    return parseStyleDNA(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    throw new Error(`${file} 无效：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
