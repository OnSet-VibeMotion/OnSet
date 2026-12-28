/**
 * Core monotonic-safe 3-frame swing pop detector, exposure pump / regional flicker analyzer,
 * and 3-row (y = 25%, 50%, 75%) X-T slit-scan image renderer.
 *
 * Inspired by NVIDIA NVlabs/nanolize (harness/kit/qc/temporal.py), Apache-2.0.
 */
export { analyzeRun, emptyRun, meanEv, regionMeans };

export const DefaultXtScanWidth = 320;
export const DefaultXtGridRows = 6;
export const DefaultXtGridCols = 8;
export const DefaultXtPopCodes = 12.0;
export const DefaultXtPopLocalFactor = 1.6;
export const DefaultXtStepSide = 6;
export const DefaultXtPopReturn = 0.5;
export const DefaultXtPopCoherent = 0.6;
export const DefaultXtFlashCodes = 6.0;
export const DefaultXtFlickerCodes = 4.0;
export const DefaultXtMinReversals = 2;

const SrgbToLinearLut = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    lut[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
  return lut;
})();

export type XtFindingKind = 'pop' | 'pump' | 'flicker';

export interface XtTemporalFinding {
  kind: XtFindingKind;
  frames: [number, number];
  peak_frame: number;
  strength: number;
  why: string;
}

export interface XtSlitScanOptions {
  scanWidth?: number;
  /** 0-based first frame index after each edit cut (resets continuous temporal analysis). */
  cuts?: readonly number[];
  /** Optional output path for the 3-row X-T slit-scan image (`.jpg`/`.jpeg` or `.png`). */
  xtPath?: string;
  popCodes?: number;
  flickerCodes?: number;
  gridRows?: number;
  gridCols?: number;
  signal?: AbortSignal;
}

export interface XtSlitScanReport {
  ok: true;
  frame_count: number;
  scan_width: number;
  scan_height: number;
  cuts: number[];
  pop_frames: number[];
  pump_frames: number[];
  flicker_frames: number[];
  flagged_frames: number[];
  findings: XtTemporalFinding[];
  xt_path?: string;
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

function gridBounds(length: number, count: number): Int32Array {
  const k = Math.max(1, Math.min(length, count));
  const out = new Int32Array(k + 1);
  for (let i = 0; i <= k; i++) out[i] = Math.floor((i * length) / k);
  return out;
}

function regionMeans(data: Uint8Array | Float32Array, w: number, h: number, rows: number, cols: number): Float32Array {
  const rb = gridBounds(h, rows);
  const cb = gridBounds(w, cols);
  const rCount = rb.length - 1;
  const cCount = cb.length - 1;
  const out = new Float32Array(rCount * cCount * 3);
  for (let r = 0; r < rCount; r++) {
    for (let c = 0; c < cCount; c++) {
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      let cnt = 0;
      for (let y = rb[r]!; y < rb[r + 1]!; y++) {
        for (let x = cb[c]!; x < cb[c + 1]!; x++) {
          const i = (y * w + x) * 3;
          s0 += data[i]!;
          s1 += data[i + 1]!;
          s2 += data[i + 2]!;
          cnt++;
        }
      }
      const oi = (r * cCount + c) * 3;
      if (cnt > 0) {
        out[oi] = s0 / cnt;
        out[oi + 1] = s1 / cnt;
        out[oi + 2] = s2 / cnt;
      }
    }
  }
  return out;
}

/**
 * Pure 3-frame monotonic-safe excursion grid: `swing = (|A-B| + |B-C| - |A-C|) / 2`.
 * Strictly zero on any monotonically moving edge (`A <= B <= C` or `A >= B >= C`).
 */
export function computeMonotoneSafeSwingGrid(
  a: Uint8Array,
  b: Uint8Array,
  c: Uint8Array,
  width: number,
  height: number,
  rows = DefaultXtGridRows,
  cols = DefaultXtGridCols,
): Float32Array {
  const pixels = width * height;
  if (a.length !== pixels * 3 || b.length !== pixels * 3 || c.length !== pixels * 3) {
    throw new Error('computeMonotoneSafeSwingGrid: 帧字节长度不匹配');
  }
  const rb = gridBounds(height, rows);
  const cb = gridBounds(width, cols);
  const rCount = rb.length - 1;
  const cCount = cb.length - 1;
  const swing = new Float32Array(rCount * cCount);
  for (let r = 0; r < rCount; r++) {
    for (let col = 0; col < cCount; col++) {
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      let cnt = 0;
      for (let y = rb[r]!; y < rb[r + 1]!; y++) {
        for (let x = cb[col]!; x < cb[col + 1]!; x++) {
          const i = (y * width + x) * 3;
          s0 += (Math.abs(a[i]! - b[i]!) + Math.abs(b[i]! - c[i]!) - Math.abs(a[i]! - c[i]!)) * 0.5;
          s1 +=
            (Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(b[i + 1]! - c[i + 1]!) - Math.abs(a[i + 1]! - c[i + 1]!)) * 0.5;
          s2 +=
            (Math.abs(a[i + 2]! - b[i + 2]!) + Math.abs(b[i + 2]! - c[i + 2]!) - Math.abs(a[i + 2]! - c[i + 2]!)) * 0.5;
          cnt++;
        }
      }
      if (cnt > 0) swing[r * cCount + col] = Math.max(s0, s1, s2) / cnt;
    }
  }
  return swing;
}

function meanEv(rgb: Uint8Array): number | null {
  let sum = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    sum +=
      0.2126 * SrgbToLinearLut[rgb[i]!]! +
      0.7152 * SrgbToLinearLut[rgb[i + 1]!]! +
      0.0722 * SrgbToLinearLut[rgb[i + 2]!]!;
  }
  const mean = sum / Math.max(1, rgb.length / 3);
  return mean > 1e-7 ? Math.log2(mean) : null;
}

interface RunState {
  startFrame: number;
  evs: Array<number | null>;
  deltas: Float32Array[];
  changes: Float32Array[];
  swings: Float32Array[];
  acrossMax: Float32Array[];
}

const emptyRun = (startFrame: number): RunState => ({
  startFrame,
  evs: [],
  deltas: [],
  changes: [],
  swings: [],
  acrossMax: [],
});

function analyzeRun(
  run: RunState,
  cells: number,
  popCodes: number,
  flickerCodes: number,
  findings: XtTemporalFinding[],
): void {
  const n = run.evs.length;
  if (n < 3) return;
  const pumpSteps = new Set<number>();
  const dEv: number[] = [0];
  for (let i = 1; i < n; i++) {
    const p = run.evs[i - 1];
    const c = run.evs[i];
    dEv.push(p !== null && c !== null ? c - p : Number.NaN);
  }
  const coherentMoves: number[] = [];
  for (let i = 1; i < n; i++) {
    const d = dEv[i]!;
    if (!Number.isFinite(d) || d === 0) continue;
    const sign = d > 0 ? 1 : -1;
    const reg = run.deltas[i - 1]!;
    let agree = 0;
    for (let cell = 0; cell < cells; cell++) {
      const ci = cell * 3;
      if ((0.2126 * reg[ci]! + 0.7152 * reg[ci + 1]! + 0.0722 * reg[ci + 2]!) * sign >= DefaultXtFlashCodes) agree++;
    }
    if (agree / Math.max(1, cells) >= DefaultXtPopCoherent) coherentMoves.push(i);
  }
  for (let m = 0; m + 1 < coherentMoves.length; m++) {
    const a = coherentMoves[m]!;
    const b = coherentMoves[m + 1]!;
    if (b - a > DefaultXtStepSide || dEv[a]! * dEv[b]! >= 0) continue;
    const hi = Math.max(Math.abs(dEv[a]!), Math.abs(dEv[b]!));
    if (Math.min(Math.abs(dEv[a]!), Math.abs(dEv[b]!)) < DefaultXtPopReturn * hi) continue;
    for (let s = a; s <= b; s++) pumpSteps.add(s);
    findings.push({
      kind: 'pump',
      frames: [run.startFrame + a - 1, run.startFrame + b],
      peak_frame: run.startFrame + a,
      strength: round3(hi),
      why: `全局曝光在 ${b - a + 1} 帧内反向回弹（${round3(dEv[a]!)} -> ${round3(dEv[b]!)} EV）`,
    });
  }

  const flickeredFrames = new Set<number>();
  const flickerHit = new Uint8Array(n);
  for (let cell = 0; cell < cells; cell++) {
    for (let ch = 0; ch < 3; ch++) {
      const steps: number[] = [];
      for (let s = 0; s < run.deltas.length; s++) {
        if (pumpSteps.has(s + 1)) continue;
        const idx = cell * 3 + ch;
        if (Math.abs(run.deltas[s]![idx]!) >= Math.max(flickerCodes, DefaultXtPopCoherent * run.changes[s]![idx]!)) {
          steps.push(s);
        }
      }
      let rev = 0;
      let first = -1;
      let last = -1;
      let peakStep = -1;
      let peakMag = 0;
      for (let i = 0; i + 1 < steps.length; i++) {
        const s0 = steps[i]!;
        const s1 = steps[i + 1]!;
        const d0 = run.deltas[s0]![cell * 3 + ch]!;
        const d1 = run.deltas[s1]![cell * 3 + ch]!;
        if (s1 - s0 <= DefaultXtStepSide && d0 * d1 < 0) {
          if (first < 0) first = s0;
          last = s1 + 1;
          rev++;
          const mag = Math.min(Math.abs(d0), Math.abs(d1));
          if (mag > peakMag) {
            peakMag = mag;
            peakStep = s0 + 1;
          }
        }
      }
      if (rev >= DefaultXtMinReversals && first >= 0 && peakStep >= 0 && !flickerHit[peakStep]) {
        flickerHit[peakStep] = 1;
        for (let f = first; f <= last; f++) flickeredFrames.add(run.startFrame + f);
        findings.push({
          kind: 'flicker',
          frames: [run.startFrame + first, run.startFrame + last],
          peak_frame: run.startFrame + peakStep,
          strength: round3(peakMag),
          why: `局部区域重复反向闪烁（${rev} 次翻转）`,
        });
      }
    }
  }

  for (let i = 0; i < run.swings.length; i++) {
    const mid = run.startFrame + i + 1;
    if (pumpSteps.has(i + 1) || flickeredFrames.has(mid)) continue;
    const sw = run.swings[i]!;
    const ac = run.acrossMax[i]!;
    let best = 0;
    for (let cell = 0; cell < cells; cell++) {
      const val = sw[cell]!;
      if (val < popCodes || (n === 3 && val <= ac[cell]!)) continue;
      const nearby = i > 0 ? Math.max(...run.swings[i - 1]!) : 0;
      if (i > 0 && run.swings.length > 2 && val <= DefaultXtPopLocalFactor * nearby * 0.5 && nearby >= popCodes)
        continue;
      if (val > best) best = val;
    }
    if (best > 0) {
      findings.push({
        kind: 'pop',
        frames: [mid - 1, mid + 1],
        peak_frame: mid,
        strength: round3(best),
        why: `单帧异常跳变（monotonic-safe swing=${round3(best)}）`,
      });
    }
  }
}
