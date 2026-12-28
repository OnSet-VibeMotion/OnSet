import { describe, expect, it } from 'vitest';
import { encodePcm16Int16Wav, parsePcm16Wav } from './pcm_wav';
import { assertFiniteNonClippingSamples } from './sound_audit';
import {
  computeListenerRelative,
  detectCameraCuts,
  parseCameraTrajectory,
  parseSourcePosition,
  poseFromYawPitchRoll,
  spatializeMonoBuffer,
  spatializeWavBuffer,
} from './spatial_listener';

const SR = 48_000;

function makeSine(frames: number, hz: number, amp = 0.5): Float64Array {
  const out = new Float64Array(frames);
  for (let i = 0; i < frames; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return out;
}

function makeNoiseBurst(frames: number): Float64Array {
  const out = new Float64Array(frames);
  let seed = 0x12345678;
  for (let i = 0; i < frames; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const env = i < 4000 ? 1 : 0;
    out[i] = ((seed / 4294967296) * 2 - 1) * 0.45 * env;
  }
  return out;
}

function rms(buf: Float64Array, start = 0, end = buf.length): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum += buf[i]! * buf[i]!;
  return Math.sqrt(sum / Math.max(1, end - start));
}

function crossCorrelationLag(ref: Float64Array, target: Float64Array, maxLag: number): number {
  let bestLag = 0;
  let bestCorr = -Infinity;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = maxLag; i < ref.length - maxLag; i++) {
      sum += ref[i]! * target[i + lag]!;
    }
    if (sum > bestCorr) {
      bestCorr = sum;
      bestLag = lag;
    }
  }
  return bestLag;
}

describe('camera-tracked 3D spatial audio listener', () => {
  it('computes listener-relative azimuth and elevation within 0.01° error', () => {
    const origin = poseFromYawPitchRoll([0, 0, 0], 0, 0, 0);
    const cases: Array<{ source: [number, number, number]; az: number; el: number }> = [
      { source: [0, 0, -2], az: 0, el: 0 },
      { source: [2, 0, 0], az: 90, el: 0 },
      { source: [-2, 0, 0], az: -90, el: 0 },
      { source: [2, 0, -2], az: 45, el: 0 },
      { source: [0, 0, 2], az: 180, el: 0 },
      { source: [0, 2, -2], az: 0, el: 45 },
    ];
    for (const c of cases) {
      const rel = computeListenerRelative(origin, c.source);
      expect(Math.abs(rel.azimuth_deg - c.az)).toBeLessThanOrEqual(0.01);
      expect(Math.abs(rel.elevation_deg - c.el)).toBeLessThanOrEqual(0.01);
    }
    const turnedRight = poseFromYawPitchRoll([0, 0, 0], 90, 0, 0);
    const relTurned = computeListenerRelative(turnedRight, [3, 0, 0]);
    expect(Math.abs(relTurned.azimuth_deg)).toBeLessThanOrEqual(0.01);
    expect(parseSourcePosition('1.5, -0.5, 3')).toEqual([1.5, -0.5, 3]);
    expect(() => parseSourcePosition('1,bad,3')).toThrow(/invalid/);
  });

  it('applies inverse-distance attenuation, Woodworth ITD lag, and mirrored ILD stereo panning', () => {
    const mono = makeNoiseBurst(12_000);
    const staticPose = [{ time_sec: 0, position: [0, 0, 0] as [number, number, number], yaw_deg: 0 }];
    const rightRes = spatializeMonoBuffer(mono, [2, 0, 0], staticPose);
    const leftRes = spatializeMonoBuffer(mono, [-2, 0, 0], staticPose);
    const farRes = spatializeMonoBuffer(mono, [10, 0, 0], staticPose);
    const zeroDist = spatializeMonoBuffer(makeSine(2000, 440), [0, 0, 0], staticPose);

    expect(rms(rightRes.right)).toBeGreaterThan(rms(rightRes.left) * 2.5);
    expect(rms(leftRes.left)).toBeGreaterThan(rms(leftRes.right) * 2.5);
    expect(rms(farRes.right)).toBeLessThan(rms(rightRes.right) * 0.4);
    expect(Number.isFinite(zeroDist.peak_linear)).toBe(true);

    // At az=+90°, Woodworth ITD ≈ 31.48 samples at 48 kHz; left ear lags right ear.
    const rightLag = crossCorrelationLag(rightRes.right, rightRes.left, 45);
    expect(Math.abs(rightLag - 31)).toBeLessThanOrEqual(1);
    const leftLag = crossCorrelationLag(leftRes.left, leftRes.right, 45);
    expect(Math.abs(leftLag - 31)).toBeLessThanOrEqual(1);
  });

  it('detects hard cuts automatically, leaves smooth pans uncut, and eliminates cut-seam clicks/chirps', () => {
    const smoothFrames = Array.from({ length: 30 }, (_, i) => ({
      frame: i,
      position: [0, 0, 0] as [number, number, number],
      yaw_deg: i * 3,
    }));
    const smoothParsed = parseCameraTrajectory({ fps: 30, frames: smoothFrames });
    expect(detectCameraCuts(smoothParsed.poses, { fps: 30, cutThresholdDeg: 35 })).toHaveLength(0);

    const cutFrames = Array.from({ length: 30 }, (_, i) => ({
      frame: i,
      position: [0, 0, 0] as [number, number, number],
      yaw_deg: i < 15 ? -90 : 90,
    }));
    const cutParsed = parseCameraTrajectory({ fps: 30, frames: cutFrames });
    const cuts = detectCameraCuts(cutParsed.poses, { fps: 30, cutThresholdDeg: 35 });
    expect(cuts).toHaveLength(1);
    expect(cuts[0]!.index).toBe(15);

    const tone = makeSine(SR, 1000, 0.5);
    const res = spatializeMonoBuffer(tone, [0, 0, -2], { fps: 30, frames: cutFrames }, { crossfadeMs: 12 });
    expect(res.cuts).toHaveLength(1);
    // Max adjacent sample jump across a 1 kHz sine at 48 kHz (even with fade) stays well below a step click.
    const cutSample = 24_000;
    let maxJump = 0;
    for (let s = cutSample - 20; s < cutSample + 620; s++) {
      maxJump = Math.max(
        maxJump,
        Math.abs(res.left[s]! - res.left[s - 1]!),
        Math.abs(res.right[s]! - res.right[s - 1]!),
      );
    }
    expect(maxJump).toBeLessThan(0.12);

    // Check channel polarity flips cleanly across the cut: before cut source is on +X (right), after cut on -X (left).
    expect(rms(res.right, 4000, 20000)).toBeGreaterThan(rms(res.left, 4000, 20000) * 2.0);
    expect(rms(res.left, 28000, 44000)).toBeGreaterThan(rms(res.right, 28000, 44000) * 2.0);
  });

  it('produces byte-for-byte deterministic finite non-clipping stereo WAV output', () => {
    const mono = makeSine(SR / 2, 660, 0.9);
    const int16 = new Int16Array(mono.length);
    for (let i = 0; i < mono.length; i++) int16[i] = Math.round(mono[i]! * 32767);
    const inputWav = encodePcm16Int16Wav([int16], SR);
    const trajectory = [
      { time_sec: 0, position: [0, 0, 0] as [number, number, number], yaw_deg: -40 },
      { time_sec: 0.5, position: [0, 0, 0] as [number, number, number], yaw_deg: 40 },
    ];
    const runA = spatializeWavBuffer(inputWav, [0, 0, -2], trajectory);
    const runB = spatializeWavBuffer(inputWav, [0, 0, -2], trajectory);
    expect(runA.wav_sha256).toBe(runB.wav_sha256);
    expect(runA.wav.equals(runB.wav)).toBe(true);
    const parsed = parsePcm16Wav(runA.wav);
    const sanity = assertFiniteNonClippingSamples(parsed.channel_data, { mode: 'int16', label: 'spatial-out' });
    expect(sanity.ok).toBe(true);
    expect(sanity.non_finite_count).toBe(0);
    expect(sanity.overflow_count).toBe(0);
    expect(sanity.clipping_runs).toBe(0);
  });
});
