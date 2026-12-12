/**
 * 纯 TypeScript 帧间亮度/色度突变与频闪（blink_map）核心分析器（零外部依赖）。
 *
 * 区分四类非预期视觉闪烁与正常单次切镜：
 * - single_frame_white_flash / single_frame_black_flash：单帧闪白/闪黑并立即回弹；
 * - two_frame_flash：持续 2 帧的短促脉冲闪烁；
 * - alternating_flicker：短窗口内高频交替亮度/色度闪烁（blink/strobe）；
 * - temporal_pop：单帧色度或亮度剧烈跳变并立即回弹；
 * 而正常单次硬切（k-1 -> k 跳变后 k..k+N 保持稳定）不会触发误报。
 */

import {
  type BlinkAnalyzerConfig,
  type BlinkEventKind,
  type BlinkMapEvent,
  type BlinkMapReport,
  BlinkMapSchemaVersion,
  DefaultBlackFlashLuma,
  DefaultChromaSpikeThreshold,
  DefaultFailScoreThreshold,
  DefaultFlickerStepThreshold,
  DefaultFlickerWindowFrames,
  DefaultMinAlternations,
  DefaultReturnMadTolerance,
  DefaultReturnTolerance,
  DefaultSpikeDeltaThreshold,
  DefaultWhiteFlashLuma,
  rgbMAD,
  rgbMeanStats,
  round2,
} from './blink_map_types';

export * from './blink_map_types';

interface FrameSample {
  index: number;
  meanY: number;
  meanCb: number;
  meanCr: number;
  signedLumaDelta: number;
  lumaDelta: number;
  chromaDelta: number;
  pixelMad: number;
}

/** 流式帧间亮度/色度突变累积器（每帧 O(1) 内存，仅保留最近 3 帧缩略缓冲用于区分硬切与闪帧）。 */
export class BlinkMapAccumulator {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly frameBytes: number;
  private readonly pixelCount: number;
  private readonly knownCuts: Set<number>;
  private readonly spikeDelta: number;
  private readonly chromaSpike: number;
  private readonly returnTol: number;
  private readonly returnMadTol: number;
  private readonly whiteLuma: number;
  private readonly blackLuma: number;
  private readonly flickerStep: number;
  private readonly windowFrames: number;
  private readonly minAlternations: number;
  private readonly failScore: number;

  private readonly samples: FrameSample[] = [];
  private readonly events: BlinkMapEvent[] = [];
  private readonly flaggedSet = new Set<number>();

  private prev1: Uint8Array | null = null;
  private prev2: Uint8Array | null = null;
  private prev3: Uint8Array | null = null;

  constructor(cfg: BlinkAnalyzerConfig) {
    this.width = Math.max(1, Math.trunc(cfg.width));
    this.height = Math.max(1, Math.trunc(cfg.height));
    this.fps = cfg.fps > 0 ? cfg.fps : 30;
    this.pixelCount = this.width * this.height;
    this.frameBytes = this.pixelCount * 3;
    this.knownCuts = new Set(cfg.knownCutFrames ?? []);
    this.spikeDelta = cfg.spikeDeltaThreshold ?? DefaultSpikeDeltaThreshold;
    this.chromaSpike = cfg.chromaSpikeThreshold ?? DefaultChromaSpikeThreshold;
    this.returnTol = cfg.returnTolerance ?? DefaultReturnTolerance;
    this.returnMadTol = cfg.returnMadTolerance ?? DefaultReturnMadTolerance;
    this.whiteLuma = cfg.whiteFlashLuma ?? DefaultWhiteFlashLuma;
    this.blackLuma = cfg.blackFlashLuma ?? DefaultBlackFlashLuma;
    this.flickerStep = cfg.flickerStepThreshold ?? DefaultFlickerStepThreshold;
    this.windowFrames = Math.max(4, cfg.flickerWindowFrames ?? DefaultFlickerWindowFrames);
    this.minAlternations = Math.max(2, cfg.minAlternations ?? DefaultMinAlternations);
    this.failScore = cfg.failScoreThreshold ?? DefaultFailScoreThreshold;
  }

  /** 推入一帧紧凑 RGB24 像素缓冲（长度至少 frameBytes）。 */
  pushFrame(buf: Uint8Array, offset = 0): void {
    const idx = this.samples.length;
    const stats = rgbMeanStats(buf, offset, this.pixelCount);
    let signedLumaDelta = 0;
    let lumaDelta = 0;
    let chromaDelta = 0;
    let pixelMad = 0;

    if (idx > 0 && this.prev1) {
      const prev = this.samples[idx - 1]!;
      signedLumaDelta = stats.y - prev.meanY;
      lumaDelta = Math.abs(signedLumaDelta);
      chromaDelta = Math.hypot(stats.cb - prev.meanCb, stats.cr - prev.meanCr);
      pixelMad = rgbMAD(this.prev1, buf, offset, this.frameBytes);
    }

    this.samples.push({
      index: idx,
      meanY: stats.y,
      meanCb: stats.cb,
      meanCr: stats.cr,
      signedLumaDelta,
      lumaDelta,
      chromaDelta,
      pixelMad,
    });

    // 检测单帧闪白 / 闪黑 / 瞬态跳变（以 idx-1 为候选峰帧，要求 idx 回弹到 idx-2 附近）
    if (idx >= 2 && this.prev2) {
      this.checkSingleFrameImpulse(idx - 1, buf, offset, this.prev2);
    }
    // 检测 2 帧短促脉冲闪烁（idx-2 与 idx-1 为闪帧，idx 回弹到 idx-3 附近）
    if (idx >= 3 && this.prev3) {
      this.checkTwoFrameImpulse(idx - 2, idx - 1, buf, offset, this.prev3);
    }

    this.prev3 = this.prev2;
    this.prev2 = this.prev1;
    this.prev1 = Uint8Array.from(buf.subarray(offset, offset + this.frameBytes));
  }

  private checkSingleFrameImpulse(
    peakIdx: number,
    afterBuf: Uint8Array,
    afterOffset: number,
    beforeBuf: Uint8Array,
  ): void {
    if (this.knownCuts.has(peakIdx) || this.knownCuts.has(peakIdx + 1)) return;
    const before = this.samples[peakIdx - 1]!;
    const peak = this.samples[peakIdx]!;
    const after = this.samples[peakIdx + 1]!;

    const lumaIn = peak.signedLumaDelta;
    const lumaOut = after.signedLumaDelta;
    const lumaOpposite = lumaIn * lumaOut < 0;
    const lumaReturn = Math.abs(after.meanY - before.meanY);
    const lumaSpike =
      lumaOpposite &&
      Math.abs(lumaIn) >= this.spikeDelta &&
      Math.abs(lumaOut) >= this.spikeDelta &&
      lumaReturn <= this.returnTol;

    const chromaReturn = Math.hypot(after.meanCb - before.meanCb, after.meanCr - before.meanCr);
    const chromaPulse =
      peak.chromaDelta >= this.chromaSpike && after.chromaDelta >= this.chromaSpike && chromaReturn <= this.returnTol;

    if (!lumaSpike && !chromaPulse) return;
    const bridgeMad = rgbMAD(beforeBuf, afterBuf, afterOffset, this.frameBytes);
    if (bridgeMad > this.returnMadTol) return;

    let kind: BlinkEventKind = 'temporal_pop';
    if (lumaSpike && peak.meanY >= this.whiteLuma && lumaIn > 0) kind = 'single_frame_white_flash';
    else if (lumaSpike && peak.meanY <= this.blackLuma && lumaIn < 0) kind = 'single_frame_black_flash';

    const peakDelta = round2(Math.max(Math.abs(lumaIn), Math.abs(lumaOut), peak.chromaDelta));
    this.flaggedSet.add(peakIdx);
    this.events.push({
      kind,
      start_frame: peakIdx,
      end_frame: peakIdx,
      peak_frame: peakIdx,
      peak_delta: peakDelta,
      chroma_delta: round2(peak.chromaDelta),
      peak_luma: round2(peak.meanY),
      duration_frames: 1,
      message: `第 ${peakIdx} 帧出现${kind === 'single_frame_white_flash' ? '单帧闪白' : kind === 'single_frame_black_flash' ? '单帧闪黑' : '单帧亮度/色度突变回弹'}（Δ=${peakDelta}，亮度 ${round2(peak.meanY)}）`,
    });
  }

  private checkTwoFrameImpulse(
    f1Idx: number,
    f2Idx: number,
    afterBuf: Uint8Array,
    afterOffset: number,
    beforeBuf: Uint8Array,
  ): void {
    if (this.flaggedSet.has(f1Idx) || this.flaggedSet.has(f2Idx)) return;
    if (this.knownCuts.has(f1Idx) || this.knownCuts.has(f2Idx + 1)) return;
    const before = this.samples[f1Idx - 1]!;
    const f1 = this.samples[f1Idx]!;
    const f2 = this.samples[f2Idx]!;
    const after = this.samples[f2Idx + 1]!;

    const lumaIn = f1.signedLumaDelta;
    const lumaOut = after.signedLumaDelta;
    if (lumaIn * lumaOut >= 0) return;
    if (Math.abs(lumaIn) < this.spikeDelta || Math.abs(lumaOut) < this.spikeDelta) return;
    if (Math.abs(f2.meanY - f1.meanY) > this.returnTol) return;
    if (Math.abs(after.meanY - before.meanY) > this.returnTol) return;

    const bridgeMad = rgbMAD(beforeBuf, afterBuf, afterOffset, this.frameBytes);
    if (bridgeMad > this.returnMadTol) return;

    const peakDelta = round2(Math.max(Math.abs(lumaIn), Math.abs(lumaOut)));
    const peakLuma = Math.abs(f1.meanY - before.meanY) >= Math.abs(f2.meanY - before.meanY) ? f1.meanY : f2.meanY;
    this.flaggedSet.add(f1Idx);
    this.flaggedSet.add(f2Idx);
    this.events.push({
      kind: 'two_frame_flash',
      start_frame: f1Idx,
      end_frame: f2Idx,
      peak_frame: f1Idx,
      peak_delta: peakDelta,
      chroma_delta: round2(Math.max(f1.chromaDelta, f2.chromaDelta)),
      peak_luma: round2(peakLuma),
      duration_frames: 2,
      message: `第 ${f1Idx}–${f2Idx} 帧出现 2 帧短促闪烁（Δ=${peakDelta}，亮度 ${round2(peakLuma)}）`,
    });
  }

  private detectAlternatingFlicker(): void {
    const n = this.samples.length;
    if (n < 4) return;
    const active: Array<{ frame: number; sign: number; delta: number; chroma: number; luma: number }> = [];
    for (let i = 1; i < n; i++) {
      if (this.knownCuts.has(i)) continue;
      const s = this.samples[i]!;
      if (s.lumaDelta >= this.flickerStep) {
        active.push({
          frame: i,
          sign: s.signedLumaDelta >= 0 ? 1 : -1,
          delta: s.lumaDelta,
          chroma: s.chromaDelta,
          luma: s.meanY,
        });
      }
    }
    if (active.length <= this.minAlternations) return;

    let run = {
      start: -1,
      end: -1,
      reversals: 0,
      peakDelta: 0,
      peakChroma: 0,
      peakFrame: 0,
      peakLuma: 0,
      frames: [] as number[],
    };
    const flushRun = () => {
      if (run.reversals >= this.minAlternations && run.start >= 0) {
        for (const f of run.frames) this.flaggedSet.add(f);
        const dur = run.end - run.start + 1;
        this.events.push({
          kind: 'alternating_flicker',
          start_frame: run.start,
          end_frame: run.end,
          peak_frame: run.peakFrame,
          peak_delta: round2(run.peakDelta),
          chroma_delta: round2(run.peakChroma),
          peak_luma: round2(run.peakLuma),
          duration_frames: dur,
          message: `第 ${run.start}–${run.end} 帧出现高频交替频闪（${run.reversals} 次反向跳变，峰值 Δ=${round2(run.peakDelta)}）`,
        });
      }
      run = { start: -1, end: -1, reversals: 0, peakDelta: 0, peakChroma: 0, peakFrame: 0, peakLuma: 0, frames: [] };
    };

    for (let i = 1; i < active.length; i++) {
      const prev = active[i - 1]!;
      const cur = active[i]!;
      const reverses =
        cur.sign === -prev.sign && cur.frame - prev.frame <= Math.max(2, Math.floor(this.windowFrames / 2));
      if (reverses) {
        if (run.start < 0) {
          run = {
            start: prev.frame,
            end: prev.frame,
            reversals: 0,
            peakDelta: prev.delta,
            peakChroma: prev.chroma,
            peakFrame: prev.frame,
            peakLuma: prev.luma,
            frames: [prev.frame],
          };
        }
        run.end = cur.frame;
        run.reversals++;
        run.frames.push(cur.frame);
        if (cur.delta > run.peakDelta) {
          run.peakDelta = cur.delta;
          run.peakFrame = cur.frame;
          run.peakLuma = cur.luma;
        }
        if (cur.chroma > run.peakChroma) run.peakChroma = cur.chroma;
      } else if (run.start >= 0 && cur.frame - run.end > this.windowFrames) {
        flushRun();
      }
    }
    flushRun();
  }

  finalize(meta: { path: string; videoSha256?: string }): BlinkMapReport {
    this.detectAlternatingFlicker();

    let maxLumaDelta = 0;
    let maxChromaDelta = 0;
    for (let i = 1; i < this.samples.length; i++) {
      if (this.knownCuts.has(i)) continue;
      const s = this.samples[i]!;
      if (s.lumaDelta > maxLumaDelta) maxLumaDelta = s.lumaDelta;
      if (s.chromaDelta > maxChromaDelta) maxChromaDelta = s.chromaDelta;
    }
    const maxDelta = round2(Math.max(maxLumaDelta, maxChromaDelta));
    const flickerFrames = [...this.flaggedSet].sort((a, b) => a - b);

    let score = 0;
    for (const ev of this.events) {
      if (ev.kind === 'single_frame_white_flash' || ev.kind === 'single_frame_black_flash') {
        score += Math.min(45, 22 + ev.peak_delta * 0.14);
      } else if (ev.kind === 'two_frame_flash') {
        score += Math.min(40, 20 + ev.peak_delta * 0.12);
      } else if (ev.kind === 'alternating_flicker') {
        score += Math.min(65, 25 + ev.duration_frames * 3.5 + ev.peak_delta * 0.15);
      } else {
        score += Math.min(38, 16 + ev.peak_delta * 0.12);
      }
    }
    const flickerScore = round2(Math.min(100, score));
    const passed = flickerFrames.length === 0 && flickerScore < this.failScore;

    this.events.sort((a, b) => a.start_frame - b.start_frame || a.end_frame - b.end_frame);
    const summary = passed
      ? `频闪检测通过（${this.samples.length} 帧，maxDelta=${maxDelta}，flickerScore=${flickerScore}）`
      : `检测到 ${this.events.length} 处闪烁/频闪异常（${flickerFrames.length} 帧受影响，flickerScore=${flickerScore}，maxDelta=${maxDelta}）`;

    return {
      schema_version: BlinkMapSchemaVersion,
      path: meta.path,
      ...(meta.videoSha256 ? { video_sha256: meta.videoSha256 } : {}),
      fps: this.fps,
      total_frames: this.samples.length,
      scan_width: this.width,
      scan_height: this.height,
      maxDelta,
      maxLumaDelta: round2(maxLumaDelta),
      maxChromaDelta: round2(maxChromaDelta),
      flickerFrames,
      flickerScore,
      passed,
      events: this.events,
      summary,
    };
  }
}

/** 内存 RGB24 帧数组直接分析入口（便于单元测试与 sceneqa 复用）。 */
export function analyzeBlinkFrames(
  frames: readonly Uint8Array[],
  width: number,
  height: number,
  opts: Partial<BlinkAnalyzerConfig> & { path?: string } = {},
): BlinkMapReport {
  const acc = new BlinkMapAccumulator({
    width,
    height,
    fps: opts.fps ?? 30,
    knownCutFrames: opts.knownCutFrames,
    spikeDeltaThreshold: opts.spikeDeltaThreshold,
    chromaSpikeThreshold: opts.chromaSpikeThreshold,
    returnTolerance: opts.returnTolerance,
    returnMadTolerance: opts.returnMadTolerance,
    whiteFlashLuma: opts.whiteFlashLuma,
    blackFlashLuma: opts.blackFlashLuma,
    flickerStepThreshold: opts.flickerStepThreshold,
    flickerWindowFrames: opts.flickerWindowFrames,
    minAlternations: opts.minAlternations,
    failScoreThreshold: opts.failScoreThreshold,
  });
  for (const frame of frames) acc.pushFrame(frame, 0);
  return acc.finalize({ path: opts.path ?? '<memory>' });
}
