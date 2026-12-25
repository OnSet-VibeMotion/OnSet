import { goRound } from '../gofmt';
import { applyGestureOverlays, evaluateMotionPreset } from './evaluate';
import { motionPreset } from './presets';
import { createHumanoidBones } from './skeleton';
import type { GenerateMotionOptions, GestureOverlay, MotionClip, MotionFrame, ProceduralPose } from './types';
import { validateMotionClip } from './validate';

function finite(value: number, label: string, min: number, max: number): number {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} 必须是 [${min}, ${max}] 范围内的有限数字，收到 ${String(value)}`);
  }
  return value;
}

function normalizeGestures(gestures: readonly GestureOverlay[] | undefined): GestureOverlay[] {
  return (gestures ?? []).map((gesture, index) => {
    const label = `gestures[${index}]`;
    finite(gesture.atSec, `${label}.atSec`, 0, 86_400);
    finite(gesture.durationSec, `${label}.durationSec`, 1e-6, 600);
    finite(gesture.weight, `${label}.weight`, 0, 1);
    return {
      atSec: gesture.atSec,
      durationSec: gesture.durationSec,
      preset: motionPreset(gesture.preset).name,
      weight: gesture.weight,
    };
  });
}

function flattenPose(pose: ProceduralPose, bones: ReturnType<typeof createHumanoidBones>): number[] {
  const values: number[] = [];
  for (let i = 0; i < bones.length; i++) {
    const channels = bones[i]!.channels;
    const rotations = pose.rotations[i]!;
    for (const channel of channels) {
      if (channel === 'Xposition') values.push(pose.root[0]);
      else if (channel === 'Yposition') values.push(pose.root[1]);
      else if (channel === 'Zposition') values.push(pose.root[2]);
      else if (channel === 'Zrotation') values.push(rotations[0]!);
      else if (channel === 'Xrotation') values.push(rotations[1]!);
      else values.push(rotations[2]!);
    }
  }
  return values;
}

/** Generate an endpoint-inclusive, frame-quantized clip with reproducible numeric output. */
export function generateMotionClip(options: GenerateMotionOptions): MotionClip {
  const info = motionPreset(options.preset);
  const fps = options.fps ?? 30;
  if (!Number.isSafeInteger(fps) || fps < 1 || fps > 240) throw new Error('fps 必须是 1..240 的整数');
  const requestedDuration = finite(options.durationSec, 'durationSec', 1e-6, 600);
  const stride = finite(options.stride ?? 1, 'stride', 0, 100);
  const cadence = options.cadence === undefined || options.cadence === 0 ? info.defaultCadence : options.cadence;
  finite(cadence, 'cadence', 1e-6, 20);
  const seed = options.seed ?? 0;
  if (!Number.isSafeInteger(seed)) throw new Error('seed 必须是安全整数');
  const gestures = normalizeGestures(options.gestures);
  const intervals = Math.max(1, goRound(requestedDuration * fps));
  const durationSec = intervals / fps;
  const bones = createHumanoidBones();
  const frames: MotionFrame[] = [];
  for (let index = 0; index <= intervals; index++) {
    const timeSec = index / fps;
    const base = evaluateMotionPreset(info.name, timeSec, durationSec, stride, cadence, seed);
    const pose = applyGestureOverlays(base, timeSec, stride, seed, gestures);
    frames.push({ time_sec: timeSec, values: flattenPose(pose, bones) });
  }
  const clip: MotionClip = {
    schema: 1,
    preset: info.name,
    duration_sec: durationSec,
    fps,
    stride,
    cadence,
    seed,
    gestures,
    bones,
    frames,
  };
  validateMotionClip(clip);
  return clip;
}
