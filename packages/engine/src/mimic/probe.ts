import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { marshalIndent } from '../gojson';
import { newToolchain, videoFPS } from '../mediaprobe';
import { analyzeAudio } from './audio';
import { generateArtifacts } from './burst';
import { detectCuts, floor6, frameSeconds, scanVideo } from './cuts';
import { parseStyleDNA } from './dna';
import { summarizeLayout, summarizeMotion, summarizeShotMotion } from './motion';
import { clusterPalette, shotPalette } from './palette';
import type { Cadence, MimicShot, ProbeOptions, ProbeResult, StyleDNA } from './types';
import { StyleDNASchemaVersion } from './types';
import { renderVideoMD } from './video_md';

function aspectOf(width: number, height: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(width, height);
  return `${width / divisor}:${height / divisor}`;
}

function cadenceOf(
  shots: readonly MimicShot[],
  audio?: { bpmHint?: number; energy: Cadence['audioEnergyProfile'] },
): Cadence {
  const durations = shots.map((shot) => shot.durationSec);
  const sorted = [...durations].sort((a, b) => a - b);
  const average = durations.reduce((sum, n) => sum + n, 0) / Math.max(1, durations.length);
  const duration = durations.reduce((sum, n) => sum + n, 0);
  const cutsPerMinute = duration > 0 ? floor6((Math.max(0, shots.length - 1) * 60) / duration) : 0;
  return {
    shotCount: shots.length,
    avgShotSec: floor6(average),
    medianShotSec: sorted.length === 0 ? 0 : sorted[Math.floor((sorted.length - 1) / 2)]!,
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

function safeOutDir(video: string, requested?: string): string {
  const out = path.resolve(requested ?? `${video}.mimic`);
  if (fs.existsSync(out)) {
    if (fs.lstatSync(out).isSymbolicLink() || !fs.statSync(out).isDirectory())
      throw new Error(`probe 输出目录不能是符号链接或文件：${out}`);
  } else {
    fs.mkdirSync(out, { recursive: true });
  }
  return fs.realpathSync(out);
}

export async function probeVideo(videoPath: string, options: ProbeOptions = {}): Promise<ProbeResult> {
  const { maxShots, sensitivity } = assertProbeOptions(options);
  const video = fs.realpathSync(path.resolve(videoPath));
  if (!fs.statSync(video).isFile()) throw new Error(`不是视频文件：${videoPath}`);
  const outDir = safeOutDir(video, options.outDir);
  const t = newToolchain(options.env ?? envMap());
  const media = t.probe(video);
  if (!media.video) throw new Error(`媒体文件不包含视频流：${video}`);
  const fps = videoFPS(media.video);
  if (!(fps > 0) || media.video.fps_num <= 0 || media.video.fps_den <= 0) throw new Error(`无法确定有效帧率：${video}`);
  const frameCount = t.countFrames(video);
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
    return {
      index,
      startFrame,
      endFrame,
      startSec: frameSeconds(startFrame, fps),
      endSec: frameSeconds(endFrame, fps),
      durationSec: frameSeconds(endFrame - startFrame, fps),
      paletteHex: shotPalette(
        scan.paletteFrames.filter((frame) => frame.frame >= startFrame && frame.frame < endFrame),
      ),
      motionLevel: motion.level,
      motion,
      seamInType: index === 0 ? 'none' : cuts[index - 1]!.type,
      keyframePath: '',
      burstPath: '',
      seamSheetPath: '',
    };
  });
  generateArtifacts(t, video, outDir, shots, cuts, maxShots);
  const audio = media.audio ? await analyzeAudio(t, video, frameCount / fps, options.signal) : undefined;
  const layout = summarizeLayout(scan.metrics);
  const dna: StyleDNA = {
    schema_version: StyleDNASchemaVersion,
    source_assets_copied: false,
    source: {
      filename: path.basename(video),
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
  const styleDNAPath = path.join(outDir, 'style-dna.json');
  const videoMDPath = path.join(outDir, 'VIDEO.md');
  atomicWrite(styleDNAPath, marshalIndent(dna) + '\n', 0o644);
  atomicWrite(videoMDPath, renderVideoMD(dna), 0o644);
  return { dna, outDir, styleDNAPath, videoMDPath };
}

export function readStyleDNA(probeDir: string): StyleDNA {
  const file = path.join(path.resolve(probeDir), 'style-dna.json');
  try {
    return parseStyleDNA(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    throw new Error(`${file} 无效：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
