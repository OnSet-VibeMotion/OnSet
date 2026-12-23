/**
 * 电影级 J-Cut / L-Cut 音频桥接引擎（零配音重叠保证）。
 *
 * 仅作用于相邻的分镜氛围/拟音音床（`kind === 'sfx' && isBed === true`）：
 * - J-Cut：下一镜头的氛围/拟音音床提前 0.3–0.6s 柔化切入（lead-in），引领观众进入新空间；
 * - L-Cut：上一镜头的氛围/拟音音床延后 0.3–0.6s 柔化拖尾淡出（tail carry），平滑承载情绪余韵；
 * - 全程绝不触碰、不平移、不复制人声配音轨（`voice.wav`），严格保证配音重叠为 0.0ms；
 * - 当项目只有单条连续旁白轨或少于 2 条分镜音床时，默认 auto 模式自动严格旁通（no-op）。
 */
import { formatFixed, goRound } from '../gofmt';

export type SeamAudioBridgeMode = 'auto' | 'j-cut' | 'l-cut' | 'off';
export const SeamAudioBridgeModes = ['auto', 'j-cut', 'l-cut', 'off'] as const;

export const DefaultSeamAudioBridgeSeconds = 0.45;
export const MinSeamAudioBridgeSeconds = 0.3;
export const MaxSeamAudioBridgeSeconds = 0.6;

export function isSeamAudioBridgeMode(value: string): value is SeamAudioBridgeMode {
  return (SeamAudioBridgeModes as readonly string[]).includes(value);
}

export interface BridgableAudioCue {
  kind: 'music' | 'sfx';
  file: string;
  start: number;
  length: number;
  sourceStart: number;
  gainDB: number;
  fadeIn: number;
  fadeOut: number;
  allowClip?: boolean;
  isBed?: boolean;
  /** 可选：该源音频文件的总采样数，用于严格防越界钳制。 */
  sourceDurationSamples?: number;
}

export interface VoiceoverSpan {
  startSample: number;
  endSample: number;
}

export interface SeamAudioBridgeRecord {
  cut_sample: number;
  cut_seconds: number;
  mode: 'j-cut' | 'l-cut';
  duration_seconds: number;
  duration_samples: number;
  outgoing_cue_index: number;
  incoming_cue_index: number;
  /** 契约不变量：音频桥接只作用于氛围/拟音音床，人声配音重叠恒为 0.0ms。 */
  voiceover_overlap_ms: 0;
}

export interface ApplySeamAudioBridgesOptions {
  totalSamples: number;
  fps: number;
  sampleRate: number;
  mode?: SeamAudioBridgeMode;
  /** 桥接时长（秒），钳制在 [0.3, 0.6]，默认 0.45s。 */
  durationSeconds?: number;
  /** 可选：人声分句区间，用于验证 0.0ms 配音重叠不变量。 */
  voiceSpans?: readonly VoiceoverSpan[];
}

export interface ApplySeamAudioBridgesResult<T extends BridgableAudioCue> {
  cues: T[];
  bridges: SeamAudioBridgeRecord[];
  voiceover_overlap_ms: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** 计算人声区间的最大重叠时长（ms）；单条非重叠人声轨恒返回 0。 */
export function measureVoiceoverOverlapMs(spans: readonly VoiceoverSpan[], sampleRate: number): number {
  if (spans.length <= 1 || !(sampleRate > 0)) return 0;
  const sorted = [...spans].sort((a, b) => a.startSample - b.startSample || a.endSample - b.endSample);
  let maxOverlapSamples = 0;
  let prevEnd = sorted[0]!.endSample;
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]!;
    if (cur.startSample < prevEnd) {
      const overlap = Math.min(prevEnd, cur.endSample) - cur.startSample;
      if (overlap > maxOverlapSamples) maxOverlapSamples = overlap;
    }
    if (cur.endSample > prevEnd) prevEnd = cur.endSample;
  }
  return maxOverlapSamples <= 0 ? 0 : Number(formatFixed((maxOverlapSamples / sampleRate) * 1000, 3));
}

function clampFadesToLength(cue: BridgableAudioCue): void {
  if (cue.fadeIn + cue.fadeOut <= cue.length) return;
  const overflow = cue.fadeIn + cue.fadeOut - cue.length;
  if (cue.fadeOut >= cue.fadeIn) {
    cue.fadeOut = Math.max(0, cue.fadeOut - overflow);
  } else {
    cue.fadeIn = Math.max(0, cue.fadeIn - overflow);
  }
  if (cue.fadeIn + cue.fadeOut > cue.length) {
    const half = Math.floor(cue.length / 2);
    cue.fadeIn = Math.min(cue.fadeIn, half);
    cue.fadeOut = Math.min(cue.fadeOut, cue.length - cue.fadeIn);
  }
}

/**
 * 对相邻的分镜氛围/拟音音床（`kind === 'sfx' && isBed === true`）应用电影级 J-Cut / L-Cut 桥接：
 * - 不触碰任何配音或非音床音乐/点状音效；
 * - 严格钳制在 `[0, totalSamples]` 与源素材可用长度之内，绝不越界；
 * - 只有单条连续旁白轨或少于 2 条分镜音床时零改动旁通。
 */
export function applySeamAudioBridgesToCues<T extends BridgableAudioCue>(
  cues: readonly T[],
  opts: ApplySeamAudioBridgesOptions,
): ApplySeamAudioBridgesResult<T> {
  const mode: SeamAudioBridgeMode = opts.mode ?? 'auto';
  const sampleRate = opts.sampleRate;
  const totalSamples = Math.max(0, Math.trunc(opts.totalSamples));
  const voiceoverOverlapMs = measureVoiceoverOverlapMs(opts.voiceSpans ?? [], sampleRate);
  const cloned = cues.map((cue) => ({ ...cue }));

  if (mode === 'off' || !(sampleRate > 0) || totalSamples <= 0) {
    return { cues: cloned, bridges: [], voiceover_overlap_ms: voiceoverOverlapMs };
  }

  const bedIndices: number[] = [];
  for (let i = 0; i < cloned.length; i++) {
    const cue = cloned[i]!;
    if (cue.kind === 'sfx' && cue.isBed === true) bedIndices.push(i);
  }
  if (bedIndices.length < 2) {
    return { cues: cloned, bridges: [], voiceover_overlap_ms: voiceoverOverlapMs };
  }

  bedIndices.sort((ia, ib) => cloned[ia]!.start - cloned[ib]!.start || ia - ib);
  const origBounds = new Map<number, { start: number; end: number; length: number }>();
  for (const idx of bedIndices) {
    const c = cloned[idx]!;
    origBounds.set(idx, { start: c.start, end: c.start + c.length, length: c.length });
  }

  const bridgeSec = clamp(
    opts.durationSeconds ?? DefaultSeamAudioBridgeSeconds,
    MinSeamAudioBridgeSeconds,
    MaxSeamAudioBridgeSeconds,
  );
  const minSamples = goRound(MinSeamAudioBridgeSeconds * sampleRate);
  const targetSamples = Math.max(minSamples, goRound(bridgeSec * sampleRate));
  const cutTolerance = Math.max(1, Math.ceil(sampleRate / Math.max(1, opts.fps)));
  const bridges: SeamAudioBridgeRecord[] = [];

  for (let p = 0; p + 1 < bedIndices.length; p++) {
    const idxA = bedIndices[p]!;
    const idxB = bedIndices[p + 1]!;
    const a = cloned[idxA]!;
    const b = cloned[idxB]!;
    const origA = origBounds.get(idxA)!;
    const origB = origBounds.get(idxB)!;
    const cutSample = origA.end;
    if (Math.abs(origB.start - cutSample) > cutTolerance) continue;

    // 单侧桥接严格 < min(A, B) / 3，避免连续双切点相互挤压，同时在所有余量约束后严格满足 ≥ 0.3s 下限。
    const safeMax = Math.floor((Math.min(origA.length, origB.length) - 1) / 3);
    if (safeMax < minSamples) continue;
    const desired = Math.min(targetSamples, safeMax);

    // J-Cut 只能使用入镜床真实的前导余量（b.sourceStart），绝不把素材尾部余量当作前导以免平移床内事件时间。
    const bPreRollRoom = Math.max(0, b.sourceStart);
    const jHeadroom = Math.min(desired, b.start, bPreRollRoom);

    const aTimelineRoom = Math.max(0, totalSamples - (a.start + a.length));
    const aSourceRoom =
      a.sourceDurationSamples !== undefined
        ? Math.max(0, a.sourceDurationSamples - (a.sourceStart + a.length))
        : desired;
    const lHeadroom = Math.min(desired, aTimelineRoom, aSourceRoom);

    const jValid = jHeadroom >= minSamples;
    const lValid = lHeadroom >= minSamples;

    let chosen: 'j-cut' | 'l-cut' | null = null;
    if (mode === 'j-cut') {
      if (jValid) chosen = 'j-cut';
    } else if (mode === 'l-cut') {
      if (lValid) chosen = 'l-cut';
    } else {
      // auto：仅选择满足 ≥ 0.3s 下限的方向；双侧都满足时优先 J-Cut 并交替 L-Cut，均不足时旁通。
      if (jValid && lValid) {
        chosen = bridges.length % 2 === 0 ? 'j-cut' : 'l-cut';
      } else if (jValid) {
        chosen = 'j-cut';
      } else if (lValid) {
        chosen = 'l-cut';
      }
    }
    if (!chosen) continue;

    if (chosen === 'j-cut') {
      const lead = jHeadroom;
      b.sourceStart -= lead;
      b.start -= lead;
      b.length += lead;
      b.fadeIn = Math.max(b.fadeIn, lead);
      a.fadeOut = Math.max(a.fadeOut, Math.min(lead, a.length));
      clampFadesToLength(a);
      clampFadesToLength(b);
      bridges.push({
        cut_sample: cutSample,
        cut_seconds: Number(formatFixed(cutSample / sampleRate, 3)),
        mode: 'j-cut',
        duration_seconds: Number(formatFixed(lead / sampleRate, 3)),
        duration_samples: lead,
        outgoing_cue_index: idxA,
        incoming_cue_index: idxB,
        voiceover_overlap_ms: 0,
      });
    } else {
      const carry = lHeadroom;
      a.length += carry;
      a.fadeOut = Math.max(a.fadeOut, carry);
      b.fadeIn = Math.max(b.fadeIn, Math.min(carry, b.length));
      clampFadesToLength(a);
      clampFadesToLength(b);
      bridges.push({
        cut_sample: cutSample,
        cut_seconds: Number(formatFixed(cutSample / sampleRate, 3)),
        mode: 'l-cut',
        duration_seconds: Number(formatFixed(carry / sampleRate, 3)),
        duration_samples: carry,
        outgoing_cue_index: idxA,
        incoming_cue_index: idxB,
        voiceover_overlap_ms: 0,
      });
    }
  }

  return { cues: cloned, bridges, voiceover_overlap_ms: voiceoverOverlapMs };
}
