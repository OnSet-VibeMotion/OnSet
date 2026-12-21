// 跨节拍视觉连贯度探针（Continuity Probe）：纯 TS 轨迹分析器 + 无头 Chromium 采集入口。
import { formatFixed, goRound } from '../gofmt';
import { buildSampleTimestamps, withSceneSession } from './cdp_session';
import { buildContinuitySampleScript } from './film_browser_scripts';
import type {
  BeatBoundary,
  BoundaryKind,
  ContinuityOptions,
  ContinuityReport,
  ContinuitySample,
  ElementMotionTrack,
  ProbeContinuityOptions,
  ProbeContinuityResult,
  TrackedElement,
  TrackRect,
} from './film_qa_types';

export type { ContinuitySample, ElementMotionTrack, TrackedElement } from './film_qa_types';

export const ContinuitySchemaVersion = 1;

const round2 = (v: number): number => goRound(v * 100) / 100;
const round3 = (v: number): number => goRound(v * 1000) / 1000;

function clippedArea(r: TrackRect, w: number, h: number): number {
  const dx = Math.max(0, Math.min(w, r.right) - Math.max(0, Math.min(w, r.left)));
  const dy = Math.max(0, Math.min(h, r.bottom) - Math.max(0, Math.min(h, r.top)));
  return dx * dy;
}

function centerOf(r: TrackRect): [number, number] {
  return [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
}

interface ResolvedEl {
  el: TrackedElement;
  area: number;
}
type BgSpan = {
  bg: boolean;
  seen: number;
  minRatio: number;
  xs: [number, number];
  ys: [number, number];
  ws: [number, number];
  hs: [number, number];
};

/** 识别静默全画幅背景元素：贯穿采样周期（>=85% 样本）、覆盖视口 >=85% 且几乎静止，或显式标记为 background。 */
function detectBackgroundIds(samples: readonly ContinuitySample[], widthPx: number, heightPx: number): Set<string> {
  const vpArea = Math.max(1, widthPx * heightPx);
  const scale1080 = 1080 / Math.max(1, heightPx);
  const stats = new Map<string, BgSpan>();
  for (const s of samples) {
    const seenInSample = new Set<string>();
    for (const el of s.elements) {
      if (el.opacity <= 0.05) continue;
      const area = el.area !== undefined ? Math.max(0, el.area) : clippedArea(el.rect, widthPx, heightPx);
      if (area <= 4) continue;
      const [cx, cy] = centerOf(el.rect);
      const explicit = el.is_background === true || el.role === 'background';
      const cur = stats.get(el.id);
      if (!cur) {
        seenInSample.add(el.id);
        stats.set(el.id, {
          bg: explicit,
          seen: 1,
          minRatio: area / vpArea,
          xs: [cx, cx],
          ys: [cy, cy],
          ws: [el.rect.width, el.rect.width],
          hs: [el.rect.height, el.rect.height],
        });
      } else {
        cur.bg ||= explicit;
        if (!seenInSample.has(el.id)) {
          seenInSample.add(el.id);
          cur.seen++;
        }
        cur.minRatio = Math.min(cur.minRatio, area / vpArea);
        cur.xs = [Math.min(cur.xs[0], cx), Math.max(cur.xs[1], cx)];
        cur.ys = [Math.min(cur.ys[0], cy), Math.max(cur.ys[1], cy)];
        cur.ws = [Math.min(cur.ws[0], el.rect.width), Math.max(cur.ws[1], el.rect.width)];
        cur.hs = [Math.min(cur.hs[0], el.rect.height), Math.max(cur.hs[1], el.rect.height)];
      }
    }
  }
  const bgIds = new Set<string>();
  const totalSamples = samples.length;
  for (const [id, st] of stats) {
    const move = Math.hypot(st.xs[1] - st.xs[0], st.ys[1] - st.ys[0]) * scale1080;
    const wDelta = st.ws[1] > 0 ? (st.ws[1] - st.ws[0]) / st.ws[1] : 0;
    const hDelta = st.hs[1] > 0 ? (st.hs[1] - st.hs[0]) / st.hs[1] : 0;
    const persistent = totalSamples > 0 && st.seen / totalSamples >= 0.85;
    if (st.bg || (persistent && st.minRatio >= 0.85 && move < 8 && wDelta < 0.03 && hDelta < 0.03)) bgIds.add(id);
  }
  return bgIds;
}

function foregroundMap(
  sample: ContinuitySample,
  bgIds: ReadonlySet<string>,
  widthPx: number,
  heightPx: number,
): Map<string, ResolvedEl> {
  const map = new Map<string, ResolvedEl>();
  for (const el of sample.elements) {
    if (bgIds.has(el.id) || el.opacity <= 0.05) continue;
    const area = el.area !== undefined ? Math.max(0, el.area) : clippedArea(el.rect, widthPx, heightPx);
    if (area <= 4) continue;
    map.set(el.id, { el, area });
  }
  return map;
}

function computeTurnover(a: Map<string, ResolvedEl>, b: Map<string, ResolvedEl>): number {
  let areaA = 0;
  let areaB = 0;
  let exitArea = 0;
  let enterArea = 0;
  for (const [id, item] of a) {
    areaA += item.area;
    if (!b.has(id)) exitArea += item.area;
  }
  for (const [id, item] of b) {
    areaB += item.area;
    if (!a.has(id)) enterArea += item.area;
  }
  if (areaA <= 0 || areaB <= 0) return 0;
  return Math.min(1, (exitArea + enterArea) / Math.max(areaA + areaB, 1));
}

/** 从采样序列提取非背景元素的运动轨迹（供 rhythm.ts 计算 t80 动效曲线爆发度）。 */
export function extractMotionTracks(
  samples: readonly ContinuitySample[],
  widthPx = 1920,
  heightPx = 1080,
): ElementMotionTrack[] {
  const sorted = samples.slice().sort((a, b) => a.t - b.t);
  const bgIds = detectBackgroundIds(sorted, widthPx, heightPx);
  const scale1080 = 1080 / Math.max(1, heightPx);
  const byId = new Map<string, ElementMotionTrack>();
  for (const s of sorted) {
    for (const el of s.elements) {
      if (bgIds.has(el.id) || el.opacity <= 0.05) continue;
      const area = el.area !== undefined ? Math.max(0, el.area) : clippedArea(el.rect, widthPx, heightPx);
      if (area <= 4) continue;
      const [cx, cy] = centerOf(el.rect);
      let track = byId.get(el.id);
      if (!track) {
        track = { id: el.id, kind: el.kind, samples: [] };
        byId.set(el.id, track);
      }
      track.samples.push({
        t: s.t,
        x: round2(cx * scale1080),
        y: round2(cy * scale1080),
        width: round2(el.rect.width * scale1080),
        height: round2(el.rect.height * scale1080),
        opacity: round3(el.opacity),
      });
    }
  }
  return [...byId.values()].filter((tr) => tr.samples.length >= 2);
}

/** 纯 TS 跨节拍视觉连贯度分析器：检测视觉节拍切换点、分类 carried/anchored/bare 并计算 carryScore。 */
export function analyzeContinuity(
  samplesInput: readonly ContinuitySample[],
  opts: ContinuityOptions = {},
): ContinuityReport {
  const widthPx = opts.widthPx && opts.widthPx > 0 ? opts.widthPx : 1920;
  const heightPx = opts.heightPx && opts.heightPx > 0 ? opts.heightPx : 1080;
  const windowSeconds = opts.windowSeconds && opts.windowSeconds > 0 ? opts.windowSeconds : 0.4;
  const turnoverThreshold = opts.turnoverThreshold ?? 0.4;
  const minBeatGapSeconds = opts.minBeatGapSeconds ?? 0.3;
  const minCarryMovePx = opts.minCarryMovePx ?? 18;
  const minCarryScaleDelta = opts.minCarryScaleDelta ?? 0.08;
  const staccatoMaxGapSeconds = opts.staccatoMaxGapSeconds ?? 0.65;
  const minCarryScore = opts.minCarryScore ?? 0.5;
  const scale1080 = 1080 / Math.max(1, heightPx);

  const samples = samplesInput.slice().sort((a, b) => a.t - b.t);
  const durationSeconds = samples.length >= 2 ? Math.max(0, samples[samples.length - 1]!.t - samples[0]!.t) : 0;
  const endCardTailSeconds = opts.endCardTailSeconds ?? Math.min(1.5, durationSeconds * 0.2);

  const bgIds = samples.length >= 2 ? detectBackgroundIds(samples, widthPx, heightPx) : new Set<string>();
  const fgMaps = samples.length >= 2 ? samples.map((s) => foregroundMap(s, bgIds, widthPx, heightPx)) : [];

  const seenPairs = new Set<string>();
  const candidates: Array<{ i: number; j: number; turnover: number; tMid: number }> = [];
  for (let i = 0; i < fgMaps.length - 1; i++) {
    if (fgMaps[i]!.size === 0) continue;
    let j = i + 1;
    while (j + 1 < samples.length && samples[j]!.t - samples[i]!.t < windowSeconds) j++;
    while (j < samples.length && fgMaps[j]!.size === 0 && samples[j]!.t - samples[i]!.t <= windowSeconds * 2.5) j++;
    if (j >= samples.length || fgMaps[j]!.size === 0 || computeTurnover(fgMaps[i]!, fgMaps[j]!) < turnoverThreshold) {
      continue;
    }
    let tightI = i;
    let tightJ = j;
    while (
      tightJ - 1 > tightI &&
      fgMaps[tightJ - 1]!.size > 0 &&
      computeTurnover(fgMaps[tightI]!, fgMaps[tightJ - 1]!) >= turnoverThreshold
    ) {
      tightJ--;
    }
    while (
      tightI + 1 < tightJ &&
      fgMaps[tightI + 1]!.size > 0 &&
      computeTurnover(fgMaps[tightI + 1]!, fgMaps[tightJ]!) >= turnoverThreshold
    ) {
      tightI++;
    }
    const pairKey = `${tightI}:${tightJ}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    const turnover = computeTurnover(fgMaps[tightI]!, fgMaps[tightJ]!);
    candidates.push({ i: tightI, j: tightJ, turnover, tMid: (samples[tightI]!.t + samples[tightJ]!.t) / 2 });
  }
  candidates.sort((a, b) => a.tMid - b.tMid || a.i - b.i);

  const clusters: Array<typeof candidates> = [];
  for (const c of candidates) {
    const last = clusters[clusters.length - 1];
    if (last && (c.tMid - last[last.length - 1]!.tMid <= minBeatGapSeconds || c.i < last[last.length - 1]!.j)) {
      last.push(c);
    } else {
      clusters.push([c]);
    }
  }

  const rawBoundaries: BeatBoundary[] = clusters.map((cluster, idx) => {
    let peak = cluster[0]!;
    for (const c of cluster) if (c.turnover > peak.turnover) peak = c;
    const preIdx = cluster[0]!.i;
    const postIdx = cluster[cluster.length - 1]!.j;
    const preMap = fgMaps[preIdx]!;
    const postMap = fgMaps[postIdx]!;
    // 为平滑形变/位移动画提供前后半窗测量跨度（限制在前后边界中点内，避免跨节拍串扰）。
    const halfWin = windowSeconds * 0.6;
    const prevLimit = idx > 0 ? clusters[idx - 1]![clusters[idx - 1]!.length - 1]!.j : 0;
    const nextLimit = idx + 1 < clusters.length ? clusters[idx + 1]![0]!.i : samples.length - 1;
    let motionPreIdx = preIdx;
    while (motionPreIdx > prevLimit && samples[preIdx]!.t - samples[motionPreIdx - 1]!.t <= halfWin) motionPreIdx--;
    let motionPostIdx = postIdx;
    while (motionPostIdx < nextLimit && samples[motionPostIdx + 1]!.t - samples[postIdx]!.t <= halfWin) motionPostIdx++;

    const carriedIds: string[] = [];
    const anchoredIds: string[] = [];
    const exitingIds: string[] = [];
    const enteringIds: string[] = [];
    let maxDisp = 0;
    let maxScale = 0;

    for (const [id, pre] of preMap) {
      const post = postMap.get(id);
      if (!post) {
        exitingIds.push(id);
        continue;
      }
      const mPre = fgMaps[motionPreIdx]?.get(id) ?? pre;
      const mPost = fgMaps[motionPostIdx]?.get(id) ?? post;
      const [x1, y1] = centerOf(mPre.el.rect);
      const [x2, y2] = centerOf(mPost.el.rect);
      const dispNorm = Math.hypot(x2 - x1, y2 - y1) * scale1080;
      const wDelta =
        Math.abs(mPost.el.rect.width - mPre.el.rect.width) / Math.max(mPre.el.rect.width, mPost.el.rect.width, 1);
      const hDelta =
        Math.abs(mPost.el.rect.height - mPre.el.rect.height) / Math.max(mPre.el.rect.height, mPost.el.rect.height, 1);
      const scaleDelta = Math.max(wDelta, hDelta);
      const morphed = Boolean(
        mPre.el.morph_signature && mPost.el.morph_signature && mPre.el.morph_signature !== mPost.el.morph_signature,
      );
      if (dispNorm > maxDisp) maxDisp = dispNorm;
      if (scaleDelta > maxScale) maxScale = scaleDelta;
      if (dispNorm >= minCarryMovePx || scaleDelta >= minCarryScaleDelta || morphed) carriedIds.push(id);
      else anchoredIds.push(id);
    }
    for (const id of postMap.keys()) if (!preMap.has(id)) enteringIds.push(id);

    const classification: BoundaryKind =
      carriedIds.length > 0 ? 'carried' : anchoredIds.length > 0 ? 'anchored' : 'bare';
    const note =
      classification === 'carried'
        ? `连续承接（${carriedIds.join(', ')} 移动 ${round2(maxDisp)}px / 缩放 ${formatFixed(maxScale * 100, 1)}%）`
        : classification === 'anchored'
          ? `静态锚定框体（${anchoredIds.join(', ')} 保持不动，内部内容切换）`
          : `零承接硬切（${exitingIds.length} 出 / ${enteringIds.length} 入，幻灯片感）`;

    return {
      index: idx + 1,
      t_start: round3(samples[preIdx]!.t),
      t_end: round3(samples[postIdx]!.t),
      t_mid: round3((samples[peak.i]!.t + samples[peak.j]!.t) / 2),
      turnover_ratio: round3(peak.turnover),
      classification,
      carried_ids: carriedIds,
      anchored_ids: anchoredIds,
      entering_ids: enteringIds,
      exiting_ids: exitingIds,
      max_carry_displacement_px: round2(maxDisp),
      max_carry_scale_delta: round3(maxScale),
      note,
    };
  });

  if (rawBoundaries.length >= 3) {
    let runStart = 0;
    for (let i = 1; i <= rawBoundaries.length; i++) {
      const contiguous =
        i < rawBoundaries.length && rawBoundaries[i]!.t_mid - rawBoundaries[i - 1]!.t_mid <= staccatoMaxGapSeconds;
      if (!contiguous) {
        if (i - runStart >= 3) for (let k = runStart; k < i; k++) rawBoundaries[k]!.exempt = 'staccato_burst';
        runStart = i;
      }
    }
  }
  const endT = samples.length > 0 ? samples[samples.length - 1]!.t : 0;
  for (let i = 0; i < rawBoundaries.length; i++) {
    const b = rawBoundaries[i]!;
    if (b.exempt) continue;
    const hasEndCardTag = b.entering_ids.some((id) => /(end[-_]?card|outro|logo[-_]?card)/i.test(id));
    const inTail =
      i === rawBoundaries.length - 1 &&
      durationSeconds >= 4 &&
      b.t_mid >= samples[0]!.t + durationSeconds * 0.85 &&
      endT - b.t_mid <= endCardTailSeconds;
    if (hasEndCardTag || inTail) b.exempt = 'end_card';
  }

  const active = rawBoundaries.filter((b) => !b.exempt);
  const exemptCount = rawBoundaries.length - active.length;
  const carriedCount = active.filter((b) => b.classification === 'carried').length;
  const anchoredCount = active.filter((b) => b.classification === 'anchored').length;
  const bareCount = active.length - carriedCount - anchoredCount;
  const considered = active.length;
  const carryScore = considered > 0 ? round3((carriedCount + 0.5 * anchoredCount) / considered) : 1;
  const ok = carryScore >= minCarryScore;

  const beatDurations: number[] = [];
  if (samples.length >= 2) {
    let cursor = samples[0]!.t;
    for (const b of rawBoundaries) {
      if (b.t_mid - cursor >= 0.1) beatDurations.push(round3(b.t_mid - cursor));
      cursor = b.t_mid;
    }
    if (endT - cursor >= 0.1) beatDurations.push(round3(endT - cursor));
  } else if (durationSeconds > 0) {
    beatDurations.push(round3(durationSeconds));
  }

  const summary =
    considered === 0
      ? `检测到 ${rawBoundaries.length} 处边界（全部豁免），carryScore=1.00。`
      : `连贯度 carryScore=${formatFixed(carryScore, 2)}（阈值 >=${formatFixed(minCarryScore, 2)}，${ok ? 'PASS' : 'FAIL'}）：` +
        `有效边界 ${considered} 处（carried ${carriedCount} / anchored ${anchoredCount} / bare ${bareCount}` +
        `${exemptCount > 0 ? `，豁免 ${exemptCount}` : ''}）。`;

  return {
    schema_version: ContinuitySchemaVersion,
    ok,
    width_px: widthPx,
    height_px: heightPx,
    duration_seconds: round3(durationSeconds),
    samples_count: samples.length,
    boundaries_total: rawBoundaries.length,
    considered_boundaries: considered,
    exempt_boundaries: exemptCount,
    carried_count: carriedCount,
    anchored_count: anchoredCount,
    bare_count: bareCount,
    carry_score: carryScore,
    min_carry_score: minCarryScore,
    boundaries: rawBoundaries,
    beat_durations_seconds: beatDurations,
    summary,
  };
}

/** 启动无头 Chromium 沿时间轴采样可见元素与 window.__onsetTrack 轨迹，产出跨节拍连贯度报告。 */
export async function probeContinuity(options: ProbeContinuityOptions): Promise<ProbeContinuityResult> {
  const sampleHz = options.sampleHz && options.sampleHz > 0 ? options.sampleHz : 5;
  const maxSamples = options.maxSamples && options.maxSamples > 0 ? options.maxSamples : 120;
  return withSceneSession(options, async (session) => {
    const timestamps = buildSampleTimestamps(session.durationSeconds, sampleHz, maxSamples);
    const samples: ContinuitySample[] = [];
    for (const t of timestamps) {
      const frame = goRound(t * session.fps);
      const sample = await session.evaluate<ContinuitySample>(buildContinuitySampleScript(frame, t));
      samples.push(sample ?? { t, frame, elements: [] });
    }
    const report = analyzeContinuity(samples, { ...options, widthPx: session.widthPx, heightPx: session.heightPx });
    const tracks = extractMotionTracks(samples, session.widthPx, session.heightPx);
    return { report, samples, tracks };
  });
}
