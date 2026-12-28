/**
 * Camera-tracked 3D spatial audio listener with Woodworth ITD, ILD stereo panning,
 * inverse-distance attenuation, and automatic hard-cut detection with cosine crossfade de-chirp.
 * Inspired by MIT sfxwright v0.36.1; no upstream code or assets are copied.
 */
import { formatFixed, goRound } from '../gofmt';
import { encodePcm16Int16Wav, parsePcm16Wav, sha256Hex, toMonoFloat64 } from './pcm_wav';
import {
  type CameraPoseInput,
  type CameraTrajectoryInput,
  clamp,
  computeListenerRelative,
  DefaultCutCrossfadeMs,
  DefaultCutPositionThresholdM,
  DefaultCutThresholdDeg,
  type DetectedCameraCut,
  detectCameraCuts,
  type ListenerRelativeAngles,
  type NormalizedCameraPose,
  parseCameraTrajectory,
  parseSourcePosition,
  poseFromYawPitchRoll,
  sampleSegmentPose,
  type Vec3,
} from './spatial_camera';

export {
  type CameraPoseInput,
  type CameraTrajectoryInput,
  computeListenerRelative,
  DefaultCutCrossfadeMs,
  DefaultCutPositionThresholdM,
  DefaultCutThresholdDeg,
  type DetectedCameraCut,
  detectCameraCuts,
  type ListenerRelativeAngles,
  type NormalizedCameraPose,
  parseCameraTrajectory,
  parseSourcePosition,
  poseFromYawPitchRoll,
  type Vec3,
};

export const DefaultSpatialSampleRate = 48_000;
export const DefaultRefDistanceM = 1.0;
export const DefaultMaxDistanceM = 50.0;

const SpeedOfSoundMps = 343.0;
const HeadRadiusM = 0.0875;
const BaseDelaySamples = 4;

export interface SpatializeOptions {
  sampleRate?: number;
  fps?: number;
  cutThresholdDeg?: number;
  cutPositionThresholdM?: number;
  crossfadeMs?: number;
  refDistanceM?: number;
  maxDistanceM?: number;
  rolloffFactor?: number;
  ceilingLinear?: number;
}

export interface SpatializeResult {
  left: Float64Array;
  right: Float64Array;
  sample_rate: number;
  frames: number;
  cuts: DetectedCameraCut[];
  min_azimuth_deg: number;
  max_azimuth_deg: number;
  min_distance_m: number;
  max_distance_m: number;
  peak_linear: number;
  peak_dbfs: number;
  normalized: boolean;
}

export interface SpatializeWavResult {
  wav: Buffer;
  wav_sha256: string;
  report: Omit<SpatializeResult, 'left' | 'right'>;
}

interface TapParams {
  delayL: number;
  delayR: number;
  gainL: number;
  gainR: number;
  azimuth_deg: number;
  distance_m: number;
}

function computeTap(
  pose: NormalizedCameraPose,
  source: Vec3,
  sampleRate: number,
  refDist: number,
  maxDist: number,
  rolloff: number,
): TapParams {
  const rel = computeListenerRelative(pose, source);
  const dClamped = clamp(rel.distance_m, refDist, maxDist);
  const distGain = refDist / (refDist + rolloff * (dClamped - refDist));
  const sinTheta = clamp(Math.sin(rel.azimuth_rad) * Math.cos(rel.elevation_rad), -1, 1);
  const theta = Math.asin(sinTheta);
  const itdSamples = (HeadRadiusM / SpeedOfSoundMps) * (theta + sinTheta) * sampleRate;
  const p = (sinTheta + 1) * 0.5;
  const rearAtten = 1 - 0.12 * Math.max(0, -Math.cos(rel.azimuth_rad));
  return {
    delayL: BaseDelaySamples + Math.max(0, itdSamples),
    delayR: BaseDelaySamples + Math.max(0, -itdSamples),
    gainL: (0.2 + 0.8 * Math.cos(p * Math.PI * 0.5)) * distGain * rearAtten,
    gainR: (0.2 + 0.8 * Math.sin(p * Math.PI * 0.5)) * distGain * rearAtten,
    azimuth_deg: rel.azimuth_deg,
    distance_m: rel.distance_m,
  };
}

function readFractional(src: Float64Array, pos: number): number {
  if (pos < 0 || pos >= src.length) return 0;
  const i = Math.floor(pos);
  const f = pos - i;
  const sample = (idx: number): number => (idx >= 0 && idx < src.length ? src[idx]! : 0);
  const y0 = sample(i - 1);
  const y1 = sample(i);
  const y2 = sample(i + 1);
  const y3 = sample(i + 2);
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return y1 + f * (c1 + f * (c2 + f * c3));
}

/** Spatialize a mono emitter buffer along a camera trajectory with cut-seam de-chirp crossfades. */
export function spatializeMonoBuffer(
  mono: Float64Array,
  source: Vec3,
  trajectory: CameraTrajectoryInput,
  options: SpatializeOptions = {},
): SpatializeResult {
  const sampleRate = options.sampleRate ?? DefaultSpatialSampleRate;
  const refDist = Math.max(0.01, options.refDistanceM ?? DefaultRefDistanceM);
  const maxDist = Math.max(refDist, options.maxDistanceM ?? DefaultMaxDistanceM);
  const rolloff = Math.max(0, options.rolloffFactor ?? 1.0);
  const crossfadeMs = Math.max(0, options.crossfadeMs ?? DefaultCutCrossfadeMs);
  const ceilingLinear = clamp(options.ceilingLinear ?? 0.95, 0.1, 0.999);
  const { fps, poses } = parseCameraTrajectory(trajectory, options.fps ?? 30);
  const cuts = detectCameraCuts(poses, {
    fps,
    cutThresholdDeg: options.cutThresholdDeg,
    cutPositionThresholdM: options.cutPositionThresholdM,
    crossfadeMs,
  });

  const segments: NormalizedCameraPose[][] = [];
  const cutSet = new Set(cuts.map((c) => c.index));
  let cur: NormalizedCameraPose[] = [poses[0]!];
  for (let i = 1; i < poses.length; i++) {
    if (cutSet.has(i)) {
      segments.push(cur);
      cur = [poses[i]!];
    } else cur.push(poses[i]!);
  }
  segments.push(cur);

  const n = mono.length;
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const cutSamples = cuts.map((c) => clamp(goRound(c.time_sec * sampleRate), 0, n));
  const desiredFade = Math.max(0, goRound((crossfadeMs / 1000) * sampleRate));

  let minAz = Infinity;
  let maxAz = -Infinity;
  let minDist = Infinity;
  let maxDistSeen = -Infinity;
  let segIdx = 0;
  for (let s = 0; s < n; s++) {
    while (segIdx < cutSamples.length && s >= cutSamples[segIdx]!) segIdx++;
    const tap = computeTap(
      sampleSegmentPose(segments[segIdx]!, s / sampleRate),
      source,
      sampleRate,
      refDist,
      maxDist,
      rolloff,
    );
    if (tap.azimuth_deg < minAz) minAz = tap.azimuth_deg;
    if (tap.azimuth_deg > maxAz) maxAz = tap.azimuth_deg;
    if (tap.distance_m < minDist) minDist = tap.distance_m;
    if (tap.distance_m > maxDistSeen) maxDistSeen = tap.distance_m;
    let outL = readFractional(mono, s - tap.delayL) * tap.gainL;
    let outR = readFractional(mono, s - tap.delayR) * tap.gainR;
    if (segIdx > 0 && desiredFade > 0) {
      const cutSample = cutSamples[segIdx - 1]!;
      const nextBound = segIdx < cutSamples.length ? cutSamples[segIdx]! : n;
      const fadeLen = Math.min(desiredFade, nextBound - cutSample);
      const k = s - cutSample;
      if (k >= 0 && k < fadeLen) {
        const prevSeg = segments[segIdx - 1]!;
        const frozenOut = computeTap(prevSeg[prevSeg.length - 1]!, source, sampleRate, refDist, maxDist, rolloff);
        const w = fadeLen <= 1 ? 1 : 0.5 * (1 - Math.cos((Math.PI * k) / (fadeLen - 1)));
        outL = (1 - w) * readFractional(mono, s - frozenOut.delayL) * frozenOut.gainL + w * outL;
        outR = (1 - w) * readFractional(mono, s - frozenOut.delayR) * frozenOut.gainR + w * outR;
      }
    }
    if (!Number.isFinite(outL) || !Number.isFinite(outR)) throw new Error(`non-finite sample at index ${s}`);
    left[s] = outL;
    right[s] = outR;
  }

  let peak = 0;
  for (let s = 0; s < n; s++) peak = Math.max(peak, Math.abs(left[s]!), Math.abs(right[s]!));
  let normalized = false;
  if (peak > ceilingLinear && peak > 0) {
    const scale = ceilingLinear / peak;
    for (let s = 0; s < n; s++) {
      left[s] = left[s]! * scale;
      right[s] = right[s]! * scale;
    }
    peak = ceilingLinear;
    normalized = true;
  }
  const peakDb = peak > 1e-12 ? 20 * Math.log10(peak) : -120;
  return {
    left,
    right,
    sample_rate: sampleRate,
    frames: n,
    cuts,
    min_azimuth_deg: n > 0 ? Number(formatFixed(minAz, 3)) : 0,
    max_azimuth_deg: n > 0 ? Number(formatFixed(maxAz, 3)) : 0,
    min_distance_m: n > 0 ? Number(formatFixed(minDist, 4)) : 0,
    max_distance_m: n > 0 ? Number(formatFixed(maxDistSeen, 4)) : 0,
    peak_linear: Number(formatFixed(peak, 6)),
    peak_dbfs: Number(formatFixed(peakDb, 2)),
    normalized,
  };
}

/** Spatialize a 16-bit PCM WAV buffer (mono or stereo) into a deterministic stereo 16-bit PCM WAV. */
export function spatializeWavBuffer(
  wavInput: Buffer,
  source: Vec3,
  trajectory: CameraTrajectoryInput,
  options: SpatializeOptions = {},
): SpatializeWavResult {
  const parsed = parsePcm16Wav(wavInput, 'spatialize-input');
  const mono = toMonoFloat64(parsed);
  const res = spatializeMonoBuffer(mono, source, trajectory, { ...options, sampleRate: parsed.sample_rate });
  const chL = new Int16Array(res.frames);
  const chR = new Int16Array(res.frames);
  for (let i = 0; i < res.frames; i++) {
    chL[i] = goRound(clamp(res.left[i]!, -1, 1) * 32767);
    chR[i] = goRound(clamp(res.right[i]!, -1, 1) * 32767);
  }
  const wav = encodePcm16Int16Wav([chL, chR], res.sample_rate);
  const { left: _l, right: _r, ...report } = res;
  return { wav, wav_sha256: sha256Hex(wav), report };
}
