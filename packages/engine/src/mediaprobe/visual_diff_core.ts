/**
 * Pure 16-bit RGB 5-metric visual regression types, thresholds, same-image predicate, and accumulator.
 *
 * Inspired by NVIDIA NVlabs/nanolize (nanolize/product_visual.py & harness/common/ask.py), Apache-2.0.
 */

export const VisualDiffBlockSize = 16;
export const VisualDiffFarLevel = 8;
export const VisualDiffLevel16 = 257; // 65535 / 255 exact 8-bit -> 16-bit multiplier
export const DefaultSameImageMean = 0.1;
export const DefaultSameImagePeak = 2;

const MaxRetainedFrameRows = 2000;
const EdgeDeltaThreshold = 12;

export type VisualDiffMetricName = 'largest_block' | 'mean_block' | 'mean_pixel' | 'far_pixels' | 'flicker';

export interface VisualDiffBounds {
  largest_block: number;
  mean_block: number;
  mean_pixel: number;
  far_pixels: number;
  flicker: number;
}

export const DefaultVisualDiffBounds: Readonly<VisualDiffBounds> = {
  largest_block: 2.0,
  mean_block: 0.5,
  mean_pixel: 1.0,
  far_pixels: 0.5,
  flicker: 2.0,
};

export interface VisualDiffFrameMetrics {
  frame: number;
  largest_block: number;
  mean_block: number;
  mean_pixel: number;
  far_pixels: number;
  flicker: number;
  same_mean: number;
  same_peak: number;
  ref_mean_luma: number;
  cand_mean_luma: number;
  ref_luma_stddev: number;
  cand_luma_stddev: number;
  ref_edge_density: number;
  cand_edge_density: number;
}

export interface VisualDiffFigureSummary {
  reading: number;
  bound: number;
  share: number;
  passed: boolean;
  worst_frames: number[];
}

export interface VisualDiffSummary {
  largest_block: number;
  mean_block: number;
  mean_pixel: number;
  far_pixels: number;
  flicker: number;
  same_mean: number;
  same_peak: number;
  share_over_8: number;
  ref_mean_luma: number;
  cand_mean_luma: number;
  luma_ratio: number;
  ref_luma_stddev: number;
  cand_luma_stddev: number;
  ref_edge_density: number;
  cand_edge_density: number;
  detail_ratio: number;
}

export interface VisualDiffReport {
  ok: true;
  passed: boolean;
  same_image: boolean;
  reference: string;
  candidate: string;
  width: number;
  height: number;
  blocks_x: number;
  blocks_y: number;
  frame_count: number;
  bounds: VisualDiffBounds;
  summary: VisualDiffSummary;
  figures: Record<VisualDiffMetricName, VisualDiffFigureSummary>;
  frames: VisualDiffFrameMetrics[];
}

export interface VisualDiffOptions {
  bounds?: Partial<VisualDiffBounds>;
  sameMean?: number;
  samePeak?: number;
  signal?: AbortSignal;
}

export interface SameImageOptions {
  mean?: number;
  peak?: number;
  signal?: AbortSignal;
}

export interface SameImageResult {
  same: boolean;
  mean: number;
  peak: number;
  share_over_8: number;
  width: number;
  height: number;
  reason?: string;
}

const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;

/** Pure same-image threshold predicate on 0..255 luma-weighted diff scale. */
export function isSameImageMetrics(mean: number, peak: number, opts?: { mean?: number; peak?: number }): boolean {
  const meanBound = opts?.mean ?? DefaultSameImageMean;
  const peakBound = opts?.peak ?? DefaultSameImagePeak;
  return Number.isFinite(mean) && Number.isFinite(peak) && mean < meanBound && peak <= peakBound;
}

/** Pure in-memory 16-bit RGB 5-metric accumulator (reusable by unit tests and streaming decoder). */
export class VisualDiffAccumulator {
  readonly blocksX: number;
  readonly blocksY: number;
  readonly totalBlocks: number;
  private readonly totalPixels: number;
  private readonly pixelBlock: Int32Array;
  private readonly blockCounts: Int32Array;
  private readonly refSum: Float64Array;
  private readonly candSum: Float64Array;
  private readonly prevSigned: Float64Array;
  private readonly refLumaRow: Float64Array;
  private readonly candLumaRow: Float64Array;
  private readonly prevRefLumaRow: Float64Array;
  private readonly prevCandLumaRow: Float64Array;
  private hasPrev = false;
  private frameIndex = 0;
  readonly rows: VisualDiffFrameMetrics[] = [];

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new Error(`VisualDiffAccumulator 尺寸无效：${width}x${height}`);
    }
    this.blocksX = Math.max(1, Math.floor(width / VisualDiffBlockSize));
    this.blocksY = Math.max(1, Math.floor(height / VisualDiffBlockSize));
    this.totalBlocks = this.blocksX * this.blocksY;
    this.totalPixels = width * height;
    this.pixelBlock = new Int32Array(this.totalPixels);
    this.blockCounts = new Int32Array(this.totalBlocks);
    for (let y = 0; y < height; y++) {
      const by = Math.floor((y * this.blocksY) / height);
      for (let x = 0; x < width; x++) {
        const bx = Math.floor((x * this.blocksX) / width);
        const b = by * this.blocksX + bx;
        this.pixelBlock[y * width + x] = b;
        this.blockCounts[b] = (this.blockCounts[b] ?? 0) + 1;
      }
    }
    this.refSum = new Float64Array(this.totalBlocks * 3);
    this.candSum = new Float64Array(this.totalBlocks * 3);
    this.prevSigned = new Float64Array(this.totalBlocks * 3);
    this.refLumaRow = new Float64Array(width);
    this.candLumaRow = new Float64Array(width);
    this.prevRefLumaRow = new Float64Array(width);
    this.prevCandLumaRow = new Float64Array(width);
  }

  /** Push one pair of 16-bit RGB frames (`width * height * 3` samples in 0..65535). */
  pushFrame(refRgb16: Uint16Array, candRgb16: Uint16Array): VisualDiffFrameMetrics {
    const expected = this.totalPixels * 3;
    if (refRgb16.length !== expected || candRgb16.length !== expected) {
      throw new Error(`RGB48 帧样本数不匹配：期望 ${expected}`);
    }
    this.refSum.fill(0);
    this.candSum.fill(0);
    const farThreshold16 = VisualDiffFarLevel * VisualDiffLevel16;
    let absR = 0;
    let absG = 0;
    let absB = 0;
    let farCount = 0;
    let sameLumaSum = 0;
    let samePeak16 = 0;
    let refLumaSum = 0;
    let candLumaSum = 0;
    let refLumaSq = 0;
    let candLumaSq = 0;
    let refEdges = 0;
    let candEdges = 0;

    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        const px = y * this.width + x;
        const i = px * 3;
        const b3 = this.pixelBlock[px]! * 3;
        const rr = refRgb16[i]!;
        const rg = refRgb16[i + 1]!;
        const rb = refRgb16[i + 2]!;
        const cr = candRgb16[i]!;
        const cg = candRgb16[i + 1]!;
        const cb = candRgb16[i + 2]!;
        this.refSum[b3] = this.refSum[b3]! + rr;
        this.refSum[b3 + 1] = this.refSum[b3 + 1]! + rg;
        this.refSum[b3 + 2] = this.refSum[b3 + 2]! + rb;
        this.candSum[b3] = this.candSum[b3]! + cr;
        this.candSum[b3 + 1] = this.candSum[b3 + 1]! + cg;
        this.candSum[b3 + 2] = this.candSum[b3 + 2]! + cb;

        const dr = Math.abs(cr - rr);
        const dg = Math.abs(cg - rg);
        const db = Math.abs(cb - rb);
        absR += dr;
        absG += dg;
        absB += db;
        const maxC = dr >= dg ? (dr >= db ? dr : db) : dg >= db ? dg : db;
        if (maxC >= farThreshold16) farCount++;
        if (maxC > samePeak16) samePeak16 = maxC;
        sameLumaSum += 0.299 * dr + 0.587 * dg + 0.114 * db;

        const rL = (0.2126 * rr + 0.7152 * rg + 0.0722 * rb) / VisualDiffLevel16;
        const cL = (0.2126 * cr + 0.7152 * cg + 0.0722 * cb) / VisualDiffLevel16;
        this.refLumaRow[x] = rL;
        this.candLumaRow[x] = cL;
        refLumaSum += rL;
        candLumaSum += cL;
        refLumaSq += rL * rL;
        candLumaSq += cL * cL;
        const rEdge =
          (x > 0 && Math.abs(rL - this.refLumaRow[x - 1]!) >= EdgeDeltaThreshold) ||
          (y > 0 && Math.abs(rL - this.prevRefLumaRow[x]!) >= EdgeDeltaThreshold);
        const cEdge =
          (x > 0 && Math.abs(cL - this.candLumaRow[x - 1]!) >= EdgeDeltaThreshold) ||
          (y > 0 && Math.abs(cL - this.prevCandLumaRow[x]!) >= EdgeDeltaThreshold);
        if (rEdge) refEdges++;
        if (cEdge) candEdges++;
      }
      this.prevRefLumaRow.set(this.refLumaRow);
      this.prevCandLumaRow.set(this.candLumaRow);
    }

    let largestBlock16 = 0;
    let maxMeanBlock16 = 0;
    let flicker16 = 0;
    for (let c = 0; c < 3; c++) {
      let sumAbsBlock = 0;
      for (let b = 0; b < this.totalBlocks; b++) {
        const b3 = b * 3 + c;
        const cnt = this.blockCounts[b]!;
        const signed = (this.candSum[b3]! - this.refSum[b3]!) / cnt;
        const absVal = Math.abs(signed);
        if (absVal > largestBlock16) largestBlock16 = absVal;
        sumAbsBlock += absVal;
        if (this.hasPrev) {
          const delta = Math.abs(signed - this.prevSigned[b3]!);
          if (delta > flicker16) flicker16 = delta;
        }
        this.prevSigned[b3] = signed;
      }
      const meanB = sumAbsBlock / this.totalBlocks;
      if (meanB > maxMeanBlock16) maxMeanBlock16 = meanB;
    }
    this.hasPrev = true;

    const meanPixel16 = Math.max(absR, absG, absB) / this.totalPixels;
    const refMeanL = refLumaSum / this.totalPixels;
    const candMeanL = candLumaSum / this.totalPixels;
    const metrics: VisualDiffFrameMetrics = {
      frame: this.frameIndex++,
      largest_block: round4(largestBlock16 / VisualDiffLevel16),
      mean_block: round4(maxMeanBlock16 / VisualDiffLevel16),
      mean_pixel: round4(meanPixel16 / VisualDiffLevel16),
      far_pixels: round4((farCount / this.totalPixels) * 100),
      flicker: round4(flicker16 / VisualDiffLevel16),
      same_mean: round4(sameLumaSum / this.totalPixels / VisualDiffLevel16),
      same_peak: round4(samePeak16 / VisualDiffLevel16),
      ref_mean_luma: round4(refMeanL),
      cand_mean_luma: round4(candMeanL),
      ref_luma_stddev: round4(Math.sqrt(Math.max(0, refLumaSq / this.totalPixels - refMeanL * refMeanL))),
      cand_luma_stddev: round4(Math.sqrt(Math.max(0, candLumaSq / this.totalPixels - candMeanL * candMeanL))),
      ref_edge_density: round4(refEdges / this.totalPixels),
      cand_edge_density: round4(candEdges / this.totalPixels),
    };
    this.rows.push(metrics);
    return metrics;
  }

  finish(reference: string, candidate: string, opts?: VisualDiffOptions): VisualDiffReport {
    const bounds: VisualDiffBounds = { ...DefaultVisualDiffBounds, ...opts?.bounds };
    const names: VisualDiffMetricName[] = ['largest_block', 'mean_block', 'mean_pixel', 'far_pixels', 'flicker'];
    const figures = {} as Record<VisualDiffMetricName, VisualDiffFigureSummary>;
    let allPassed = true;
    for (const name of names) {
      let maxVal = 0;
      for (const r of this.rows) if (r[name] > maxVal) maxVal = r[name];
      const bound = bounds[name];
      const worst = this.rows
        .filter((r) => r[name] > 0)
        .sort((a, b) => b[name] - a[name] || a.frame - b.frame)
        .slice(0, 5)
        .map((r) => r.frame);
      const passed = maxVal <= bound;
      if (!passed) allPassed = false;
      figures[name] = {
        reading: round4(maxVal),
        bound,
        share: bound > 0 ? round4(maxVal / bound) : 0,
        passed,
        worst_frames: worst,
      };
    }
    const maxOf = (fn: (r: VisualDiffFrameMetrics) => number) => this.rows.reduce((m, r) => Math.max(m, fn(r)), 0);
    const meanOf = (fn: (r: VisualDiffFrameMetrics) => number) =>
      this.rows.length > 0 ? this.rows.reduce((s, r) => s + fn(r), 0) / this.rows.length : 0;
    const refMeanL = meanOf((r) => r.ref_mean_luma);
    const candMeanL = meanOf((r) => r.cand_mean_luma);
    const refEdge = meanOf((r) => r.ref_edge_density);
    const candEdge = meanOf((r) => r.cand_edge_density);
    const sameMean = maxOf((r) => r.same_mean);
    const samePeak = maxOf((r) => r.same_peak);
    const summary: VisualDiffSummary = {
      largest_block: figures.largest_block.reading,
      mean_block: figures.mean_block.reading,
      mean_pixel: figures.mean_pixel.reading,
      far_pixels: figures.far_pixels.reading,
      flicker: figures.flicker.reading,
      same_mean: round4(sameMean),
      same_peak: round4(samePeak),
      share_over_8: round4(figures.far_pixels.reading / 100),
      ref_mean_luma: round4(refMeanL),
      cand_mean_luma: round4(candMeanL),
      luma_ratio: refMeanL > 0 ? round4(candMeanL / refMeanL) : candMeanL === 0 ? 1 : 999,
      ref_luma_stddev: round4(meanOf((r) => r.ref_luma_stddev)),
      cand_luma_stddev: round4(meanOf((r) => r.cand_luma_stddev)),
      ref_edge_density: round4(refEdge),
      cand_edge_density: round4(candEdge),
      detail_ratio: refEdge > 0 ? round4(candEdge / refEdge) : candEdge === 0 ? 1 : 999,
    };
    const same = isSameImageMetrics(sameMean, samePeak, { mean: opts?.sameMean, peak: opts?.samePeak });
    const retained =
      this.rows.length <= MaxRetainedFrameRows
        ? this.rows
        : [...this.rows]
            .sort((a, b) => b.largest_block - a.largest_block || a.frame - b.frame)
            .slice(0, MaxRetainedFrameRows)
            .sort((a, b) => a.frame - b.frame);
    return {
      ok: true,
      passed: allPassed,
      same_image: same,
      reference,
      candidate,
      width: this.width,
      height: this.height,
      blocks_x: this.blocksX,
      blocks_y: this.blocksY,
      frame_count: this.rows.length,
      bounds,
      summary,
      figures,
      frames: retained,
    };
  }
}
