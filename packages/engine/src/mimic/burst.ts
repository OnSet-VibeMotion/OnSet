import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { marshalIndent } from '../gojson';
import { writeLabeledContactSheet } from '../mediaprobe/contact_sheet';
import { decodePngRgb, encodePngRgb, type RgbImage } from '../mediaprobe/png_codec';
import { extractExactPngs } from '../mediaprobe/rgb_frames';
import type { Toolchain } from '../mediaprobe/toolchain';
import { cleanupWithWarning, type PathSwapEntry, swapPaths } from './directory_swap';
import { assertOwnedProbeOutput } from './output_guard';
import { shotPalette } from './palette';
import type { MimicShot, MimicTransition } from './types';

const pad = (n: number) => String(n).padStart(3, '0');
const posix = (...parts: string[]) => parts.join('/');
const artifactDirs = ['keyframes', 'bursts', 'seams'] as const;
const artifactMarker = '.onset-mimic-artifacts.json';

function blendBurst(files: readonly string[]): Buffer {
  if (files.length === 0) throw new Error('运动轨迹叠帧至少需要一个输入');
  const decoded = files.map((file) => decodePngRgb(fs.readFileSync(file)));
  const first = decoded[0]!;
  const output: RgbImage = { width: first.width, height: first.height, rgb: new Uint8Array(first.rgb.length) };
  let totalWeight = 0;
  const weights = decoded.map((_, index) => index + 1);
  for (const weight of weights) totalWeight += weight;
  for (let i = 0; i < output.rgb.length; i++) {
    let sum = 0;
    for (let frame = 0; frame < decoded.length; frame++) sum += decoded[frame]!.rgb[i]! * weights[frame]!;
    output.rgb[i] = goRound(sum / totalWeight);
  }
  return encodePngRgb(output);
}

function frameMap(frames: readonly number[], files: readonly string[]): Map<number, string> {
  const unique = [...new Set(frames)].sort((a, b) => a - b);
  return new Map(unique.map((frame, index) => [frame, files[index]!]));
}

function validateExistingTargets(outDir: string): void {
  for (const name of artifactDirs) {
    const target = path.join(outDir, name);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`产物目录不能是符号链接或文件：${target}`);
    try {
      const marker = JSON.parse(fs.readFileSync(path.join(target, artifactMarker), 'utf8')) as {
        schema_version?: unknown;
        kind?: unknown;
        name?: unknown;
      };
      if (marker.schema_version !== 1 || marker.kind !== 'onset-mimic-artifacts' || marker.name !== name)
        throw new Error();
    } catch {
      throw new Error(`拒绝替换不是 onset mimic 拥有的产物目录：${target}`);
    }
  }
}

function writeArtifactMarkers(next: string): void {
  for (const name of artifactDirs) {
    atomicWrite(
      path.join(next, name, artifactMarker),
      marshalIndent({ schema_version: 1, kind: 'onset-mimic-artifacts', name }) + '\n',
      0o644,
    );
  }
}

export interface StagedArtifacts {
  workDir: string;
  outDir: string;
  entries: PathSwapEntry[];
}

/** Stage keyframes, temporal motion trails, and ±3-frame cut strips without changing the visible output. */
export async function stageArtifacts(
  t: Toolchain,
  video: string,
  outDir: string,
  shots: MimicShot[],
  transitions: MimicTransition[],
  maxShots: number,
  signal?: AbortSignal,
): Promise<StagedArtifacts> {
  assertOwnedProbeOutput(outDir, video);
  validateExistingTargets(outDir);
  signal?.throwIfAborted();
  const limited = shots.slice(0, maxShots);
  const burstFrames = new Map<number, number[]>();
  const frames480 = new Set<number>();
  const frames180 = new Set<number>();
  const seamFrames = new Map<number, { frames: number[]; transition: MimicTransition }>();
  for (const shot of limited) {
    const frames = Array.from({ length: Math.min(6, shot.endFrame - shot.startFrame) }, (_, i) => shot.startFrame + i);
    burstFrames.set(shot.index, frames);
    frames480.add(shot.motion.peakFrame);
    for (const frame of frames) frames480.add(frame);
  }
  for (const shot of shots) if (shot.paletteHex.length === 0) frames480.add(shot.motion.peakFrame);
  for (const shot of limited) {
    if (shot.startFrame === 0) continue;
    const transition = transitions.find((cut) => cut.atFrame === shot.startFrame);
    if (!transition) continue;
    const frames = Array.from({ length: 7 }, (_, i) =>
      Math.max(0, Math.min(shots.at(-1)!.endFrame - 1, shot.startFrame + i - 3)),
    );
    seamFrames.set(shot.index, { frames, transition });
    for (const frame of frames) frames180.add(frame);
  }

  const work = fs.mkdtempSync(path.join(outDir, '.artifact-work-'));
  try {
    const files480 = await extractExactPngs(t, video, [...frames480], path.join(work, 'frames-480'), 480, signal);
    signal?.throwIfAborted();
    const by480 = frameMap([...frames480], files480);
    const files180 = frames180.size
      ? await extractExactPngs(t, video, [...frames180], path.join(work, 'frames-180'), 180, signal)
      : [];
    signal?.throwIfAborted();
    const by180 = frameMap([...frames180], files180);
    const next = path.join(work, 'next');
    for (const name of artifactDirs) fs.mkdirSync(path.join(next, name), { recursive: true });

    for (const shot of shots) {
      if (shot.paletteHex.length > 0) continue;
      const file = by480.get(shot.motion.peakFrame)!;
      const image = decodePngRgb(fs.readFileSync(file));
      shot.paletteHex = shotPalette([
        { frame: shot.motion.peakFrame, width: image.width, height: image.height, rgb: image.rgb },
      ]);
    }
    for (const shot of limited) {
      signal?.throwIfAborted();
      const id = pad(shot.index + 1);
      const keyRel = posix('keyframes', `shot-${id}.png`);
      const burstRel = posix('bursts', `shot-${id}-burst.png`);
      atomicWrite(path.join(next, keyRel), fs.readFileSync(by480.get(shot.motion.peakFrame)!), 0o644);
      const frames = burstFrames.get(shot.index)!;
      atomicWrite(path.join(next, burstRel), blendBurst(frames.map((frame) => by480.get(frame)!)), 0o644);
      shot.keyframePath = keyRel;
      shot.burstPath = burstRel;
    }
    for (const shot of limited) {
      const request = seamFrames.get(shot.index);
      if (!request) continue;
      signal?.throwIfAborted();
      const seamRel = posix('seams', `cut-${pad(shot.index)}.png`);
      writeLabeledContactSheet(
        path.join(next, seamRel),
        request.frames.map((frame) => ({
          file: by180.get(frame)!,
          frame,
          label: frame < shot.startFrame ? 'OUT' : frame === shot.startFrame ? 'CUT' : 'IN',
        })),
        { columns: request.frames.length, tileWidth: 180, padding: 4, margin: 4 },
      );
      shot.seamSheetPath = seamRel;
      request.transition.seamSheetPath = seamRel;
    }
    writeArtifactMarkers(next);
    signal?.throwIfAborted();
    validateExistingTargets(outDir);
    return {
      workDir: work,
      outDir,
      entries: artifactDirs.map((name) => ({ staging: path.join(next, name), target: path.join(outDir, name) })),
    };
  } catch (error) {
    cleanupWithWarning('图像暂存目录清理未完成', () => fs.rmSync(work, { recursive: true, force: true }));
    throw error;
  }
}

export function commitStagedArtifacts(staged: StagedArtifacts, reports: readonly PathSwapEntry[] = []): void {
  validateExistingTargets(staged.outDir);
  const swap = swapPaths([...staged.entries, ...reports]);
  cleanupWithWarning('probe 旧产物备份清理未完成', () => swap.cleanup());
}

export function discardStagedArtifacts(staged: StagedArtifacts): void {
  cleanupWithWarning('probe 暂存目录清理未完成', () => fs.rmSync(staged.workDir, { recursive: true, force: true }));
}

/** Build and commit artifact images for callers that do not need to include reports in the transaction. */
export async function generateArtifacts(
  t: Toolchain,
  video: string,
  outDir: string,
  shots: MimicShot[],
  transitions: MimicTransition[],
  maxShots: number,
  signal?: AbortSignal,
): Promise<void> {
  const staged = await stageArtifacts(t, video, outDir, shots, transitions, maxShots, signal);
  try {
    commitStagedArtifacts(staged);
  } finally {
    discardStagedArtifacts(staged);
  }
}
