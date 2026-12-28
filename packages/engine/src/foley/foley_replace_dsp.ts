/**
 * Energy-matching DSP and 6-band / 20ms-attack comparison metrics for CC0 foley replacement.
 * Shared by both standalone `replaceFoleyEventsEnergyMatched` and event-layer swapping in `renderFoleyBed`.
 */
import { formatFixed, goRound } from '../gofmt';
import { radix2FftInPlace } from './pcm_wav';

const SixBands = [
  [20, 60],
  [60, 250],
  [250, 1000],
  [1000, 4000],
  [4000, 12000],
  [12000, 24000],
] as const;

export interface FoleyBandShare {
  band: string;
  low_hz: number;
  high_hz: number;
  share: number;
}

export interface FoleyIntervalMetrics {
  rms_db: number;
  peak_db: number;
  attack_energy_share: number;
  bands: FoleyBandShare[];
}

export interface FoleySwapEdit {
  id: string;
  event_id?: string;
  start_sample: number;
  end_sample: number;
  clip_samples: number;
  gains: [number, number];
}

export interface FoleySwapComparison {
  attack_window_ms: number;
  before: FoleyIntervalMetrics;
  after: FoleyIntervalMetrics;
}

export interface FoleyPackSwapSummary {
  manifest_path: string;
  manifest_sha256: string;
  replaced_count: number;
  edits: FoleySwapEdit[];
  comparison: FoleySwapComparison;
}

const round2 = (v: number): number => Number(formatFixed(v, 2));
const round4 = (v: number): number => Number(formatFixed(v, 4));
const round6 = (v: number): number => Number(formatFixed(v, 6));
const toDb = (lin: number): number => (lin <= 1e-9 ? -120 : Math.max(-120, 20 * Math.log10(lin)));

/** Quantize float [-1, 1] stereo control slice to Int16Array using repo `goRound` convention. */
export function floatStereoToInt16(left: Float64Array, right: Float64Array): [Int16Array, Int16Array] {
  const n = Math.min(left.length, right.length);
  const outL = new Int16Array(n);
  const outR = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    outL[i] = goRound(Math.max(-1, Math.min(1, left[i]!)) * 32767);
    outR[i] = goRound(Math.max(-1, Math.min(1, right[i]!)) * 32767);
  }
  return [outL, outR];
}

/** Energy-match a mono int16 recording to a stereo int16 control slice per channel. */
export function energyMatchEventClip(
  ctrlL: Int16Array,
  ctrlR: Int16Array,
  clip: Int16Array,
  foleyId: string,
  rangeStart = 0,
  rangeEnd = ctrlL.length,
): { hitL: Int16Array; hitR: Int16Array; gains: [number, number] } {
  let eL = 0;
  let eR = 0;
  for (let k = rangeStart; k < rangeEnd; k++) {
    eL += ctrlL[k]! * ctrlL[k]!;
    eR += ctrlR[k]! * ctrlR[k]!;
  }
  if (eL + eR <= 0) throw new Error(`foley 事件 ${foleyId} 对应的控制音轨区间为静音`);
  let clipEnergy = 0;
  for (let k = 0; k < clip.length; k++) clipEnergy += clip[k]! * clip[k]!;
  if (clipEnergy <= 0) throw new Error(`foley 录音 ${foleyId} 能量为零`);
  const gainL = Math.sqrt(eL / clipEnergy);
  const gainR = Math.sqrt(eR / clipEnergy);
  const hitL = new Int16Array(clip.length);
  const hitR = new Int16Array(clip.length);
  let hasNonZero = false;
  for (let k = 0; k < clip.length; k++) {
    const sL = goRound(clip[k]! * gainL);
    const sR = goRound(clip[k]! * gainR);
    if (!Number.isFinite(sL) || !Number.isFinite(sR) || sL < -32768 || sL > 32767 || sR < -32768 || sR > 32767) {
      throw new Error(`foley 录音 ${foleyId} 能量匹配后超出 16-bit 动态范围，请降低控制音轨电平`);
    }
    if (sL !== 0 || sR !== 0) hasNonZero = true;
    hitL[k] = sL;
    hitR[k] = sR;
  }
  if (!hasNonZero) throw new Error(`foley 录音 ${foleyId} 能量匹配后量化为全静音`);
  return { hitL, hitR, gains: [round6(gainL), round6(gainR)] };
}

/** Measure RMS, peak, 20ms attack energy share, and 6-band spectral shares across intervals. */
export function measureIntervals(
  left: Int16Array,
  right: Int16Array,
  windows: readonly (readonly [number, number])[],
  sampleRate: number,
  attackSamples: number,
): FoleyIntervalMetrics {
  const totalLen = windows.reduce((sum, [a, b]) => sum + Math.max(0, b - a), 0);
  let totalPower = 0;
  let earlyPower = 0;
  let peak = 0;
  for (const [a, b] of windows) {
    const attackEnd = Math.min(b, a + attackSamples);
    for (let i = a; i < b; i++) {
      const l = left[i]! / 32768;
      const r = right[i]! / 32768;
      const p = l * l + r * r;
      totalPower += p;
      if (i < attackEnd) earlyPower += p;
      const mag = Math.max(Math.abs(l), Math.abs(r));
      if (mag > peak) peak = mag;
    }
  }
  const size = 2048;
  const bandEnergy = new Float64Array(SixBands.length);
  const real = new Float64Array(size);
  const imag = new Float64Array(size);
  const hann = new Float64Array(size);
  for (let i = 0; i < size; i++) hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
  for (const [a, b] of windows) {
    for (let pos = a; pos < b; pos += size) {
      real.fill(0);
      imag.fill(0);
      const stop = Math.min(b, pos + size);
      for (let i = pos; i < stop; i++) {
        real[i - pos] = ((left[i]! + right[i]!) / 32768) * 0.5 * hann[i - pos]!;
      }
      radix2FftInPlace(real, imag);
      for (let bin = 0; bin <= size / 2; bin++) {
        const hz = (bin * sampleRate) / size;
        const p = real[bin]! * real[bin]! + imag[bin]! * imag[bin]!;
        for (let bi = 0; bi < SixBands.length; bi++) {
          const [lo, hi] = SixBands[bi]!;
          if (hz >= lo && (hz < hi || (bi === SixBands.length - 1 && hz <= hi))) {
            bandEnergy[bi] = bandEnergy[bi]! + p;
            break;
          }
        }
      }
    }
  }
  let bandTotal = 0;
  for (let bi = 0; bi < bandEnergy.length; bi++) bandTotal += bandEnergy[bi]!;
  const bands: FoleyBandShare[] = SixBands.map(([lo, hi], bi) => ({
    band: `${lo}-${hi}`,
    low_hz: lo,
    high_hz: hi,
    share: bandTotal > 0 ? round4(bandEnergy[bi]! / bandTotal) : 0,
  }));
  const rms = totalLen > 0 ? Math.sqrt(totalPower / (2 * totalLen)) : 0;
  return {
    rms_db: round2(toDb(rms)),
    peak_db: round2(toDb(peak)),
    attack_energy_share: totalPower > 0 ? round4(earlyPower / totalPower) : 0,
    bands,
  };
}

/** Combine per-event control/replaced pairs into aggregate 6-band + 20ms attack comparison metrics. */
export function buildEventSwapSummary(
  manifestPath: string,
  manifestSha256: string,
  edits: FoleySwapEdit[],
  pairs: readonly { beforeL: Int16Array; beforeR: Int16Array; afterL: Int16Array; afterR: Int16Array }[],
  sampleRate: number,
  attackWindowMs = 20,
): FoleyPackSwapSummary {
  const totalLen = pairs.reduce((sum, p) => sum + Math.max(p.beforeL.length, p.afterL.length), 0);
  const bL = new Int16Array(totalLen);
  const bR = new Int16Array(totalLen);
  const aL = new Int16Array(totalLen);
  const aR = new Int16Array(totalLen);
  const windows: Array<[number, number]> = [];
  let offset = 0;
  for (const p of pairs) {
    const len = Math.max(p.beforeL.length, p.afterL.length);
    bL.set(p.beforeL, offset);
    bR.set(p.beforeR, offset);
    aL.set(p.afterL, offset);
    aR.set(p.afterR, offset);
    windows.push([offset, offset + len]);
    offset += len;
  }
  const attackSamples = Math.max(1, goRound((sampleRate * attackWindowMs) / 1000));
  return {
    manifest_path: manifestPath,
    manifest_sha256: manifestSha256,
    replaced_count: edits.length,
    edits,
    comparison: {
      attack_window_ms: attackWindowMs,
      before: measureIntervals(bL, bR, windows, sampleRate, attackSamples),
      after: measureIntervals(aL, aR, windows, sampleRate, attackSamples),
    },
  };
}

export interface EventSwapTracker {
  manifestPath: string;
  manifestSha256: string;
  items: Map<string, { parsed: { channel_data: Int16Array[] } }>;
  usedIds: Set<string>;
  pairs: Array<{ beforeL: Int16Array; beforeR: Int16Array; afterL: Int16Array; afterR: Int16Array }>;
  edits: FoleySwapEdit[];
}

export function createEventSwapTracker(pack?: {
  manifest_path: string;
  manifest_sha256: string;
  items: Map<string, { parsed: { channel_data: Int16Array[] } }>;
}): EventSwapTracker | undefined {
  if (!pack) return undefined;
  return {
    manifestPath: pack.manifest_path,
    manifestSha256: pack.manifest_sha256,
    items: pack.items,
    usedIds: new Set<string>(),
    pairs: [],
    edits: [],
  };
}

export function finalizeEventSwapSummary(
  tracker: EventSwapTracker | undefined,
  sampleRate: number,
): FoleyPackSwapSummary | undefined {
  if (!tracker) return undefined;
  return buildEventSwapSummary(tracker.manifestPath, tracker.manifestSha256, tracker.edits, tracker.pairs, sampleRate);
}

export function mixEventWithOptionalSwap(args: {
  tracker?: EventSwapTracker;
  bus: [Float64Array, Float64Array];
  clip: [Float64Array, Float64Array];
  startSample: number;
  totalSamples: number;
  gainLinear: number;
  pan: number;
  sampleRate: number;
  foleyId?: string;
  eventId?: string;
  mixInto: (
    bus: [Float64Array, Float64Array],
    clip: [Float64Array, Float64Array],
    startSample: number,
    gainLinear: number,
    pan: number,
    sampleRate: number,
  ) => { written: number; activeSpan: [number, number] | null; peakSample?: number };
}): { written: number; activeSpan: [number, number] | null; peakSample?: number } {
  const { tracker, bus, clip, startSample, totalSamples, gainLinear, pan, sampleRate, foleyId, eventId, mixInto } =
    args;
  const swapId = tracker ? (foleyId ?? (eventId && tracker.items.has(eventId) ? eventId : null)) : null;
  if (!tracker || swapId === null) {
    return mixInto(bus, clip, startSample, gainLinear, pan, sampleRate);
  }
  const cap = Math.min(totalSamples - startSample, clip[0].length);
  const ctrlBuf: [Float64Array, Float64Array] = [new Float64Array(cap), new Float64Array(cap)];
  const ctrlMixed = mixInto(ctrlBuf, clip, 0, gainLinear, pan, sampleRate);
  const swapped = mixReplacedEventIntoBus({
    tracker,
    bus,
    ctrlBuf,
    ctrlLen: ctrlMixed.written,
    startSample,
    totalSamples,
    swapId,
    eventId,
  });
  return {
    written: swapped.written,
    activeSpan: [startSample, startSample + swapped.written],
    peakSample: swapped.peakSample,
  };
}

/**
 * Replace one isolated procedural control clip in place onto the foley bus BEFORE reverb,
 * ambience mixing, DC removal, and true-peak limiting. Preserves same-frame and overlapping events.
 */
export function mixReplacedEventIntoBus(args: {
  tracker: EventSwapTracker;
  bus: [Float64Array, Float64Array];
  ctrlBuf: [Float64Array, Float64Array];
  ctrlLen: number;
  startSample: number;
  totalSamples: number;
  swapId: string;
  eventId?: string;
}): { written: number; peakSample?: number } {
  const { tracker, bus, ctrlBuf, ctrlLen, startSample, totalSamples, swapId, eventId } = args;
  const item = tracker.items.get(swapId);
  if (!item) throw new Error(`未在 foley pack 中找到 ID：${swapId}`);
  if (tracker.usedIds.has(swapId)) throw new Error(`foley ID 不能在一次替换中重复使用：${swapId}`);
  const rec = item.parsed.channel_data[0]!;
  if (rec.length > totalSamples - startSample) {
    throw new Error(`foley 录音 ${swapId}（${rec.length} 采样）超出事件区间（${totalSamples - startSample} 采样）`);
  }
  const len = Math.max(1, ctrlLen);
  const [beforeL, beforeR] = floatStereoToInt16(ctrlBuf[0].subarray(0, len), ctrlBuf[1].subarray(0, len));
  const matched = energyMatchEventClip(beforeL, beforeR, rec, swapId, 0, beforeL.length);
  let maxMag = 0;
  let peakSample: number | undefined;
  for (let k = 0; k < rec.length; k++) {
    const sL = matched.hitL[k]! / 32768;
    const sR = matched.hitR[k]! / 32768;
    bus[0][startSample + k] += sL;
    bus[1][startSample + k] += sR;
    const mag = Math.max(Math.abs(sL), Math.abs(sR));
    if (mag > maxMag) {
      maxMag = mag;
      peakSample = startSample + k;
    }
  }
  tracker.usedIds.add(swapId);
  tracker.pairs.push({ beforeL, beforeR, afterL: matched.hitL, afterR: matched.hitR });
  tracker.edits.push({
    id: swapId,
    ...(eventId ? { event_id: eventId } : {}),
    start_sample: startSample,
    end_sample: startSample + Math.max(len, rec.length),
    clip_samples: rec.length,
    gains: matched.gains,
  });
  return { written: rec.length, peakSample };
}
