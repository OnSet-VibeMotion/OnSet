import { commandError, firstLine } from '../mediaprobe/run';
import type { Toolchain } from '../mediaprobe/toolchain';
import type { VideoMeasurement } from './diff_measure';
import type { MimicShot } from './types';

function expression(frames: number[]): string {
  return `select=${frames.map((frame) => `eq(n\\,${frame})`).join('+')}`;
}

/** Render one side-by-side row per sampled shot without copying source media into the report. */
export async function writeDiffStrip(
  t: Toolchain,
  reference: VideoMeasurement,
  candidate: VideoMeasurement,
  shots: MimicShot[],
  target: string,
  signal?: AbortSignal,
): Promise<void> {
  const selected = shots.slice(0, 6);
  const referenceFrames = selected.map((shot) => Math.floor((shot.startFrame + shot.endFrame - 1) / 2));
  const candidateFrames = selected.map((shot) =>
    Math.max(0, Math.min(candidate.frameCount - 1, Math.floor(((shot.startSec + shot.endSec) / 2) * candidate.fps))),
  );
  const filter =
    `[0:v]${expression(referenceFrames)},settb=AVTB,setpts=N,scale=160:90:force_original_aspect_ratio=decrease,` +
    'pad=160:90:(ow-iw)/2:(oh-ih)/2:color=0x181818,setsar=1[r];' +
    `[1:v]${expression(candidateFrames)},settb=AVTB,setpts=N,scale=160:90:force_original_aspect_ratio=decrease,` +
    'pad=160:90:(ow-iw)/2:(oh-ih)/2:color=0x181818,setsar=1[c];' +
    `[r][c]hstack=inputs=2,tile=1x${selected.length}:margin=8:padding=8:color=0x202020[out]`;
  signal?.throwIfAborted();
  const ran = await t.runAsync(
    t.ffmpegPath(),
    [
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-i',
      reference.path,
      '-i',
      candidate.path,
      '-filter_complex',
      filter,
      '-map',
      '[out]',
      '-frames:v',
      '1',
      '-fps_mode',
      'vfr',
      target,
    ],
    { signal, captureStderr: true },
  );
  signal?.throwIfAborted();
  if (ran.error) throw new Error(`mimic diff 联系条生成失败（${firstLine(commandError(ran))}）`);
}
