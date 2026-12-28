/**
 * Pure-Node audio onset detection, repeated grain similarity detector, and loop autocorrelation detector.
 * Inspired by NVIDIA NVlabs/nanolize, Apache-2.0.
 */
import { formatFixed } from '../gofmt';
import { sha256Hex } from './pcm_wav';

export const DefaultGrainSimilarityThreshold = 0.9;

export interface RepeatedGrainPair {
  a_sample: number;
  b_sample: number;
  a_s: number;
  b_s: number;
  similarity: number;
  exact: boolean;
}

export interface RepeatedGrainReport {
  grains_compared: number;
  eligible_grains: number;
  pairs_alike: number;
  most_alike: RepeatedGrainPair | null;
  flagged: boolean;
}

export interface LoopRepetitionReport {
  lag_samples: number;
  lag_s: number;
  alike: number;
  near_alike: number;
  loop: boolean;
}

const r3 = (v: number) => Number(formatFixed(v, 3));

export function detectAudioOnsetsEnergy(mono: Float64Array, sampleRate: number, riseDb = 6, floorDb = -60): number[] {
  const hop = Math.max(1, Math.round(sampleRate / 1000));
  const blocks = Math.floor(mono.length / hop);
  if (blocks < 3) return [];
  const cum = new Float64Array(blocks + 1);
  for (let b = 0; b < blocks; b++) {
    let sum = 0;
    for (let i = b * hop; i < (b + 1) * hop; i++) sum += mono[i]! * mono[i]!;
    cum[b + 1] = cum[b]! + sum / hop;
  }
  const rise = 10 ** (riseDb / 10);
  const floor = 10 ** (floorDb / 10);
  const out: number[] = [];
  let prev = false;
  let last = -10;
  for (let j = 0; j < blocks; j++) {
    const fEnd = Math.min(blocks, j + 2);
    const sStart = Math.max(0, j - 20);
    const fast = (cum[fEnd]! - cum[j]!) / Math.max(1, fEnd - j);
    const slow = j > sStart ? (cum[j]! - cum[sStart]!) / (j - sStart) : 0;
    const hot = fast >= Math.max(slow * rise, floor);
    if (hot && !prev && j - last >= 10) {
      out.push(j * hop);
      last = j;
    }
    prev = hot;
  }
  return out;
}

export function detectRepeatedGrains(
  mono: Float64Array,
  sampleRate: number,
  onsetsSamples?: readonly number[],
  options: { grainMs?: number; shiftMs?: number; threshold?: number; maxGrains?: number } = {},
): RepeatedGrainReport {
  const grainLen = Math.max(16, Math.round((sampleRate * (options.grainMs ?? 40)) / 1000));
  const maxShift = Math.max(1, Math.round((sampleRate * (options.shiftMs ?? 2)) / 1000));
  const thresh = options.threshold ?? DefaultGrainSimilarityThreshold;
  const maxG = options.maxGrains ?? 256;
  const eligible = [
    ...new Set(
      (onsetsSamples ?? detectAudioOnsetsEnergy(mono, sampleRate)).filter((s) => s >= 0 && s + grainLen <= mono.length),
    ),
  ].sort((a, b) => a - b);
  const picks =
    eligible.length <= maxG
      ? eligible
      : Array.from({ length: maxG }, (_, i) => eligible[Math.floor((i * (eligible.length - 1)) / (maxG - 1))]!);
  let pairs = 0;
  let best: RepeatedGrainPair | null = null;
  const seen = new Map<string, number>();
  for (const pos of eligible) {
    const sl = mono.subarray(pos, pos + grainLen);
    let e = 0;
    for (let k = 0; k < grainLen; k++) e += sl[k]! * sl[k]!;
    if (e <= 1e-12) continue;
    const key = sha256Hex(Buffer.from(sl.buffer, sl.byteOffset, sl.byteLength));
    const prev = seen.get(key);
    if (prev !== undefined) {
      pairs++;
      best = {
        a_sample: prev,
        b_sample: pos,
        a_s: r3(prev / sampleRate),
        b_s: r3(pos / sampleRate),
        similarity: 1,
        exact: true,
      };
    } else seen.set(key, pos);
  }
  const stride = Math.max(1, Math.floor(grainLen / 480));
  const shift = Math.max(1, Math.round(maxShift / stride));
  const vecs = picks
    .map((pos) => {
      const len = Math.floor(grainLen / stride);
      const v = new Float64Array(len);
      let n2 = 0;
      for (let i = 0; i < len; i++) {
        const s = mono[pos + i * stride]!;
        v[i] = s;
        n2 += s * s;
      }
      return { pos, v, norm: Math.sqrt(n2) };
    })
    .filter((g) => g.norm > 1e-9);
  for (let i = 0; i < vecs.length; i++) {
    for (let j = i + 1; j < vecs.length; j++) {
      if (best?.exact && vecs[i]!.pos === best.a_sample && vecs[j]!.pos === best.b_sample) continue;
      let maxSim = -1;
      for (let lag = -shift; lag <= shift; lag++) {
        let dot = 0;
        for (let k = Math.max(0, -lag); k < Math.min(vecs[i]!.v.length, vecs[j]!.v.length - lag); k++) {
          dot += vecs[i]!.v[k]! * vecs[j]!.v[k + lag]!;
        }
        maxSim = Math.max(maxSim, dot / (vecs[i]!.norm * vecs[j]!.norm));
      }
      if (maxSim > thresh) {
        pairs++;
        if (!best || maxSim > best.similarity) {
          best = {
            a_sample: vecs[i]!.pos,
            b_sample: vecs[j]!.pos,
            a_s: r3(vecs[i]!.pos / sampleRate),
            b_s: r3(vecs[j]!.pos / sampleRate),
            similarity: r3(maxSim),
            exact: false,
          };
        }
      }
    }
  }
  return {
    grains_compared: vecs.length,
    eligible_grains: eligible.length,
    pairs_alike: pairs,
    most_alike: best,
    flagged: pairs > 0,
  };
}

export function detectLoopRepetition(
  mono: Float64Array,
  sampleRate: number,
  options: { minLagS?: number; periodS?: number } = {},
): LoopRepetitionReport | null {
  const minLagS = options.minLagS ?? 0.25;
  const ds = Math.max(1, Math.round(sampleRate / 1200));
  const rate = sampleRate / ds;
  const n = Math.floor(mono.length / ds);
  const lo = Math.floor(minLagS * rate);
  const hi = Math.floor(n / 2);
  if (hi <= lo + 2) return null;
  const sig = new Float64Array(n);
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    sig[i] = mono[i * ds]!;
    cum[i + 1] = cum[i]! + sig[i]! * sig[i]!;
  }
  const totalE = cum[n]!;
  if (totalE <= 1e-12) return null;
  const corr = (lag: number): number => {
    const d = Math.sqrt(cum[n - lag]! * (totalE - cum[lag]!));
    if (d <= 1e-9 * totalE) return 0;
    let dot = 0;
    for (let i = 0; i < n - lag; i++) dot += sig[i]! * sig[i + lag]!;
    return dot / d;
  };
  let near = -1;
  let far = -1;
  let bestLag = lo;
  for (let lag = Math.max(1, Math.floor(lo / 4)); lag < lo; lag++) near = Math.max(near, corr(lag));
  for (let lag = lo; lag <= hi; lag++) {
    if (options.periodS && options.periodS > 0) {
      const k = Math.round(lag / (options.periodS * rate));
      if (k >= 1 && Math.abs(lag - k * options.periodS * rate) <= Math.max(0.002 * rate, 0.01 * lag)) continue;
    }
    const val = corr(lag);
    if (val > far + 1e-4) {
      far = val;
      bestLag = lag;
    }
  }
  return {
    lag_samples: bestLag * ds,
    lag_s: r3(bestLag / rate),
    alike: r3(far),
    near_alike: r3(near),
    loop: far >= 0.5 && far - near >= 0.3,
  };
}
