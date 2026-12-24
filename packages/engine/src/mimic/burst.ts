import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { writeLabeledContactSheet } from '../mediaprobe/contact_sheet';
import { decodePngRgb, encodePngRgb, type RgbImage } from '../mediaprobe/png_codec';
import { extractExactPngs } from '../mediaprobe/rgb_frames';
import type { Toolchain } from '../mediaprobe/toolchain';
import type { MimicShot, MimicTransition } from './types';

const pad = (n: number) => String(n).padStart(3, '0');
const posix = (...parts: string[]) => parts.join('/');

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

/** Build keyframes, temporal motion trails, and ±3-frame cut strips from exact frames. */
export function generateArtifacts(
  t: Toolchain,
  video: string,
  outDir: string,
  shots: MimicShot[],
  transitions: MimicTransition[],
  maxShots: number,
): void {
  for (const dir of ['keyframes', 'bursts', 'seams']) {
    const target = path.join(outDir, dir);
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
  }
  const work = fs.mkdtempSync(path.join(outDir, '.artifact-work-'));
  try {
    const limited = shots.slice(0, maxShots);
    for (const shot of limited) {
      const id = pad(shot.index + 1);
      const burstFrames = Array.from(
        { length: Math.min(6, shot.endFrame - shot.startFrame) },
        (_, i) => shot.startFrame + i,
      );
      const frames = [...new Set([shot.motion.peakFrame, ...burstFrames])];
      const files = extractExactPngs(t, video, frames, path.join(work, `shot-${id}`), 480);
      const byFrame = frameMap(frames, files);
      const keyRel = posix('keyframes', `shot-${id}.png`);
      const burstRel = posix('bursts', `shot-${id}-burst.png`);
      atomicWrite(path.join(outDir, keyRel), fs.readFileSync(byFrame.get(shot.motion.peakFrame)!), 0o644);
      atomicWrite(path.join(outDir, burstRel), blendBurst(burstFrames.map((frame) => byFrame.get(frame)!)), 0o644);
      shot.keyframePath = keyRel;
      shot.burstPath = burstRel;
    }
    for (const shot of limited) {
      if (shot.startFrame === 0) continue;
      const transition = transitions.find((cut) => cut.atFrame === shot.startFrame);
      if (!transition) continue;
      const frames = Array.from({ length: 7 }, (_, i) =>
        Math.max(0, Math.min(shots.at(-1)!.endFrame - 1, shot.startFrame + i - 3)),
      );
      const files = extractExactPngs(t, video, frames, path.join(work, `seam-${pad(shot.index)}`), 180);
      const byFrame = frameMap(frames, files);
      const seamRel = posix('seams', `cut-${pad(shot.index)}.png`);
      writeLabeledContactSheet(
        path.join(outDir, seamRel),
        frames.map((frame) => ({
          file: byFrame.get(frame)!,
          frame,
          label: frame < shot.startFrame ? 'OUT' : frame === shot.startFrame ? 'CUT' : 'IN',
        })),
        { columns: frames.length, tileWidth: 180, padding: 4, margin: 4 },
      );
      shot.seamSheetPath = seamRel;
      transition.seamSheetPath = seamRel;
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
