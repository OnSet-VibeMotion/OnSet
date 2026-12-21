// 3D / 透视文字可读性与叠加安全区契约探针（Legibility Probe）：纯 TS 评估器 + 无头 Chromium 采集入口。
import { formatFixed, goRound } from '../gofmt';
import { buildSampleTimestamps, withSceneSession } from './cdp_session';
import { buildLegibilitySampleScript } from './film_browser_scripts';
import type {
  LegibilityIssue,
  LegibilityItemReport,
  LegibilityOptions,
  LegibilityReport,
  LegibilitySample,
  OverlaySafeZone,
  ProbeLegibilityOptions,
  ProbeLegibilityResult,
  RawLegibleItem,
  SafeZoneCollision,
  TrackRect,
} from './film_qa_types';

export type {
  LegibilityIssue,
  LegibilityIssueCode,
  LegibilityItemReport,
  LegibilityOptions,
  LegibilityReport,
  LegibilitySample,
  OverlaySafeZone,
  ProbeLegibilityOptions,
  ProbeLegibilityResult,
  RawLegibleItem,
  SafeZoneCollision,
} from './film_qa_types';

export const LegibilitySchemaVersion = 1;
export const DefaultMinEmHeightPx = 24;
export const DefaultMinAspectSquash = 0.6;
export const DefaultSafeZoneOverlapThreshold = 0.02;
export const DefaultLegibilityFrameTolerancePx = 4;
export const DefaultLegibilitySampleHz = 6;

export const DefaultOverlaySafeZones: readonly OverlaySafeZone[] = [
  { name: 'subtitle_band', rect: [0, 0.82, 1, 1], exempt_roles: ['subtitle'] },
];

const round2 = (v: number): number => goRound(v * 100) / 100;
const round3 = (v: number): number => goRound(v * 1000) / 1000;

function truncateLabel(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const chars = [...clean];
  return chars.length > 28 ? chars.slice(0, 28).join('') + '…' : clean;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function resolveEmHeight1080p(item: RawLegibleItem, heightPx: number): number {
  const scale1080 = 1080 / Math.max(1, heightPx);
  if (item.em_height_px !== undefined && Number.isFinite(item.em_height_px)) {
    return Math.max(0, item.em_height_px) * scale1080;
  }
  if (item.font_size_px !== undefined && Number.isFinite(item.font_size_px)) {
    const sy = item.scale_y !== undefined && Number.isFinite(item.scale_y) ? Math.max(0, item.scale_y) : 1;
    return Math.max(0, item.font_size_px) * sy * scale1080;
  }
  return Math.max(0, item.rect.height) * scale1080;
}

function resolveAspectSquash(item: RawLegibleItem): number {
  if (item.aspect_squash !== undefined && Number.isFinite(item.aspect_squash)) {
    return Math.max(0, Math.min(1, item.aspect_squash));
  }
  if (
    item.scale_x !== undefined &&
    item.scale_y !== undefined &&
    Number.isFinite(item.scale_x) &&
    Number.isFinite(item.scale_y)
  ) {
    const sx = Math.abs(item.scale_x);
    const sy = Math.abs(item.scale_y);
    if (sx <= 1e-6 || sy <= 1e-6) return 0;
    return Math.max(0, Math.min(1, Math.min(sx / sy, sy / sx)));
  }
  return 1;
}

function zoneOverlapRatio(rect: TrackRect, zone: OverlaySafeZone, widthPx: number, heightPx: number): number {
  const itemArea = Math.max(0, rect.width) * Math.max(0, rect.height);
  if (itemArea <= 0) return 0;
  const zl = zone.rect[0] * widthPx;
  const zt = zone.rect[1] * heightPx;
  const zr = zone.rect[2] * widthPx;
  const zb = zone.rect[3] * heightPx;
  const ix = Math.max(0, Math.min(rect.right, zr) - Math.max(rect.left, zl));
  const iy = Math.max(0, Math.min(rect.bottom, zb) - Math.max(rect.top, zt));
  return (ix * iy) / itemArea;
}

/** 解析 CLI/配置传入的叠加安全区 JSON（支持对象数组或归一化四元组数组 [[x0,y0,x1,y1]]）。 */
export function parseOverlaySafeZones(raw: string): OverlaySafeZone[] {
  const trimmed = raw.trim();
  if (!trimmed) return [...DefaultOverlaySafeZones];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`safe_zones 不是合法 JSON：${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  if (!Array.isArray(parsed)) throw new Error('safe_zones 必须是 JSON 数组');
  return parsed.map((entry, idx) => {
    let name = `zone-${idx + 1}`;
    let rectRaw: unknown;
    let exemptRoles: string[] | undefined;
    if (Array.isArray(entry)) {
      rectRaw = entry;
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      if (typeof obj.name === 'string' && obj.name.trim() !== '') name = obj.name.trim();
      rectRaw = obj.rect;
      if (Array.isArray(obj.exempt_roles)) {
        exemptRoles = obj.exempt_roles.filter((r): r is string => typeof r === 'string' && r.trim() !== '');
      }
    } else {
      throw new Error(`safe_zones[${idx}] 必须是 [x0,y0,x1,y1] 或含 rect 字段的对象`);
    }
    if (!Array.isArray(rectRaw) || rectRaw.length !== 4) {
      throw new Error(`safe_zones[${idx}].rect 必须是 4 个归一化坐标 [x0, y0, x1, y1]`);
    }
    const nums = rectRaw.map(Number);
    if (!nums.every(Number.isFinite)) throw new Error(`safe_zones[${idx}].rect 含非有限数字`);
    const [x0, y0, x1, y1] = nums as [number, number, number, number];
    if (x0 < 0 || y0 < 0 || x1 > 1 || y1 > 1 || x1 <= x0 || y1 <= y0) {
      throw new Error(`safe_zones[${idx}].rect 须满足 0 <= x0 < x1 <= 1 且 0 <= y0 < y1 <= 1`);
    }
    return { name, rect: [x0, y0, x1, y1], ...(exemptRoles?.length ? { exempt_roles: exemptRoles } : {}) };
  });
}

/** 纯 TS 3D/透视文字可读性评估器：按阅读窗口检查 1080p 归一化字高、透视压扁比、视口包容与安全区碰撞。 */
export function analyzeLegibility(
  samplesInput: readonly LegibilitySample[],
  opts: LegibilityOptions & { sampleHz?: number; requestedSampleHz?: number; samplingCapped?: boolean } = {},
): LegibilityReport {
  const widthPx = opts.widthPx && opts.widthPx > 0 ? opts.widthPx : 1920;
  const heightPx = opts.heightPx && opts.heightPx > 0 ? opts.heightPx : 1080;
  const minEmHeightPx = opts.minEmHeightPx ?? DefaultMinEmHeightPx;
  const minAspectSquash = opts.minAspectSquash ?? DefaultMinAspectSquash;
  const tolPx = opts.frameTolerancePx ?? DefaultLegibilityFrameTolerancePx;
  const overlapTh = opts.safeZoneOverlapThreshold ?? DefaultSafeZoneOverlapThreshold;
  const minOpacity = opts.minOpacity ?? 0.15;
  const safeZones: OverlaySafeZone[] = (opts.safeZones ?? DefaultOverlaySafeZones).map((z) => ({
    name: z.name,
    rect: [...z.rect] as [number, number, number, number],
    ...(z.exempt_roles ? { exempt_roles: [...z.exempt_roles] } : {}),
  }));

  const samples = samplesInput.slice().sort((a, b) => a.t - b.t);
  const durationSeconds = samples.length >= 2 ? Math.max(0, samples[samples.length - 1]!.t - samples[0]!.t) : 0;
  const sampleHz =
    opts.sampleHz && opts.sampleHz > 0
      ? opts.sampleHz
      : durationSeconds > 0 && samples.length > 1
        ? round2((samples.length - 1) / durationSeconds)
        : DefaultLegibilitySampleHz;

  type Obs = { t: number; item: RawLegibleItem };
  type ObsSeg = { id: string; normText: string; winKey: string; lastIdx: number; lastT: number; obs: Obs[] };
  const steps: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i]!.t - samples[i - 1]!.t;
    if (dt > 1e-6) steps.push(dt);
  }
  const maxGap = steps.length > 0 ? Math.max(median(steps) * 3, 0.5) : Infinity;

  const segments: ObsSeg[] = [];
  const activeById = new Map<string, ObsSeg>();
  for (let idx = 0; idx < samples.length; idx++) {
    const s = samples[idx]!;
    for (const item of s.items) {
      if ((item.opacity ?? 1) < minOpacity) continue;
      const normText = item.text ? item.text.replace(/\s+/g, ' ').trim() : '';
      if (!normText) continue;
      const winKey = item.read_window ? `${item.read_window[0]}:${item.read_window[1]}` : '';
      const prev = activeById.get(item.id);
      if (
        prev &&
        idx <= prev.lastIdx + 1 &&
        s.t - prev.lastT <= maxGap &&
        prev.normText === normText &&
        prev.winKey === winKey
      ) {
        prev.obs.push({ t: s.t, item });
        prev.lastIdx = idx;
        prev.lastT = s.t;
      } else {
        const seg: ObsSeg = { id: item.id, normText, winKey, lastIdx: idx, lastT: s.t, obs: [{ t: s.t, item }] };
        segments.push(seg);
        activeById.set(item.id, seg);
      }
    }
  }

  const itemReports: LegibilityItemReport[] = [];
  const issues: LegibilityIssue[] = [];

  for (const { id, obs: obsList } of segments) {
    const firstT = obsList[0]!.t;
    const lastT = obsList[obsList.length - 1]!.t;
    const span = lastT - firstT;
    const explicitWin = obsList.find((o) => o.item.read_window)?.item.read_window;

    let winStart = firstT;
    let winEnd = lastT;
    if (explicitWin) {
      winStart = explicitWin[0];
      winEnd = explicitWin[1];
    } else if (obsList.length >= 3 && span >= 0.4) {
      // 裁去入场/退场过渡边沿（首尾各 15%，上限 0.25s），在稳定阅读窗内评估可读性。
      const pad = Math.min(0.25, span * 0.15);
      winStart = firstT + pad;
      winEnd = lastT - pad;
    }

    let active = obsList.filter((o) => o.t >= winStart - 1e-4 && o.t <= winEnd + 1e-4);
    if (active.length === 0) active = obsList;

    const repItem = active[Math.floor(active.length / 2)]!.item;
    const role = repItem.role ?? 'text';
    const source = repItem.source ?? 'dom';

    const emHeights: number[] = [];
    let minEm = Infinity;
    let minEmAt = active[0]!.t;
    let minSquash = Infinity;
    let minSquashAt = active[0]!.t;
    let outOfFrameAt: number | null = null;
    let worstOutPx = 0;
    const worstCollisions = new Map<string, SafeZoneCollision>();

    for (const { t, item } of active) {
      const em = resolveEmHeight1080p(item, heightPx);
      emHeights.push(em);
      if (em < minEm) {
        minEm = em;
        minEmAt = t;
      }
      const sq = resolveAspectSquash(item);
      if (sq < minSquash) {
        minSquash = sq;
        minSquashAt = t;
      }
      const r = item.rect;
      const outPx = Math.max(-r.left, -r.top, r.right - widthPx, r.bottom - heightPx);
      if (outPx > tolPx && outPx > worstOutPx) {
        worstOutPx = outPx;
        outOfFrameAt = t;
      }
      for (const zone of safeZones) {
        if (zone.exempt_roles?.includes(role)) continue;
        const ratio = zoneOverlapRatio(r, zone, widthPx, heightPx);
        if (ratio <= overlapTh) continue;
        const prev = worstCollisions.get(zone.name);
        if (!prev || ratio > prev.overlap_ratio) {
          worstCollisions.set(zone.name, { zone: zone.name, overlap_ratio: round3(ratio), at_seconds: round3(t) });
        }
      }
    }

    const collisions = [...worstCollisions.values()];
    const inFrame = outOfFrameAt === null;
    const tooSmall = minEm < minEmHeightPx;
    const squashed = minSquash < minAspectSquash;
    const ok = !tooSmall && !squashed && inFrame && collisions.length === 0;
    const label = truncateLabel(repItem.text);

    if (tooSmall) {
      issues.push({
        code: 'legibility.too_small',
        id,
        text: repItem.text,
        at_seconds: round3(minEmAt),
        message: `文字 "${label}"（${id}）在 ${formatFixed(minEmAt, 2)}s 等效 1080p 字高仅 ${formatFixed(minEm, 1)}px < ${minEmHeightPx}px`,
        metric: { em_height_1080p: round2(minEm), threshold: minEmHeightPx },
      });
    }
    if (squashed) {
      issues.push({
        code: 'legibility.aspect_squash',
        id,
        text: repItem.text,
        at_seconds: round3(minSquashAt),
        message: `文字 "${label}"（${id}）在 ${formatFixed(minSquashAt, 2)}s 透视压扁比 ${formatFixed(minSquash, 2)} < ${formatFixed(minAspectSquash, 2)}`,
        metric: { aspect_squash: round3(minSquash), threshold: minAspectSquash },
      });
    }
    if (!inFrame && outOfFrameAt !== null) {
      issues.push({
        code: 'legibility.out_of_frame',
        id,
        text: repItem.text,
        at_seconds: round3(outOfFrameAt),
        message: `文字 "${label}"（${id}）在 ${formatFixed(outOfFrameAt, 2)}s 越出画幅边缘 ${Math.round(worstOutPx)}px`,
        metric: { overflow_px: Math.round(worstOutPx) },
      });
    }
    for (const col of collisions) {
      issues.push({
        code: 'legibility.safe_zone_collision',
        id,
        text: repItem.text,
        at_seconds: col.at_seconds,
        message: `文字 "${label}"（${id}）在 ${formatFixed(col.at_seconds, 2)}s 侵入叠加安全区 ${col.zone}（重叠 ${formatFixed(col.overlap_ratio * 100, 1)}%）`,
        metric: { zone: col.zone, overlap_ratio: col.overlap_ratio },
      });
    }

    itemReports.push({
      id,
      text: repItem.text,
      role,
      source,
      read_window: [round3(winStart), round3(winEnd)],
      samples_in_window: active.length,
      min_em_height_1080p: round2(minEm),
      median_em_height_1080p: round2(median(emHeights)),
      min_aspect_squash: round3(minSquash),
      in_frame: inFrame,
      safe_zone_collisions: collisions,
      ok,
    });
  }

  const passedCount = itemReports.filter((i) => i.ok).length;
  const failedCount = itemReports.length - passedCount;
  const ok = failedCount === 0;
  const capNote = opts.samplingCapped
    ? `（采样受限：实际 ${formatFixed(sampleHz, 2)}Hz < 请求 ${formatFixed(opts.requestedSampleHz ?? sampleHz, 2)}Hz）`
    : '';
  const summary =
    itemReports.length === 0
      ? `未采集到可见文字项（PASS）${capNote}。`
      : `3D/透视文字可读性（${ok ? 'PASS' : 'FAIL'}）：评估 ${itemReports.length} 项（通过 ${passedCount} / 失败 ${failedCount}，问题 ${issues.length} 条）${capNote}。`;

  return {
    schema_version: LegibilitySchemaVersion,
    ok,
    width_px: widthPx,
    height_px: heightPx,
    duration_seconds: round3(durationSeconds),
    sample_hz: sampleHz,
    ...(opts.samplingCapped ? { requested_sample_hz: opts.requestedSampleHz ?? sampleHz, sampling_capped: true } : {}),
    samples_count: samples.length,
    thresholds: {
      min_em_height_px: minEmHeightPx,
      min_aspect_squash: minAspectSquash,
      max_safe_zone_overlap: overlapTh,
    },
    safe_zones: safeZones,
    items_evaluated: itemReports.length,
    passed_count: passedCount,
    failed_count: failedCount,
    items: itemReports,
    issues,
    summary,
  };
}

/** 启动无头 Chromium 按指定频率采样 CSS-3D DOM 文字与 window.__onsetLegible(t)，评估 3D 可读性与安全区碰撞。 */
export async function probeLegibility(options: ProbeLegibilityOptions): Promise<ProbeLegibilityResult> {
  const sampleHz = options.sampleHz && options.sampleHz > 0 ? options.sampleHz : DefaultLegibilitySampleHz;
  const explicitMax = options.maxSamples && options.maxSamples > 0 ? Math.floor(options.maxSamples) : undefined;
  return withSceneSession(options, async (session) => {
    const needed = session.durationSeconds > 0 ? Math.max(1, Math.ceil(session.durationSeconds * sampleHz)) + 1 : 1;
    const maxSamples = explicitMax ?? needed;
    const timestamps = buildSampleTimestamps(session.durationSeconds, sampleHz, maxSamples);
    const samplingCapped = explicitMax !== undefined && timestamps.length < needed;
    const effectiveHz =
      samplingCapped && session.durationSeconds > 0 && timestamps.length > 1
        ? round2((timestamps.length - 1) / session.durationSeconds)
        : sampleHz;
    const samples: LegibilitySample[] = [];
    for (const t of timestamps) {
      const frame = goRound(t * session.fps);
      const sample = await session.evaluate<LegibilitySample>(buildLegibilitySampleScript(frame, t));
      samples.push(sample ?? { t, frame, items: [] });
    }
    const report = analyzeLegibility(samples, {
      ...options,
      widthPx: session.widthPx,
      heightPx: session.heightPx,
      sampleHz: effectiveHz,
      ...(samplingCapped ? { samplingCapped: true, requestedSampleHz: sampleHz } : {}),
    });
    return { report, samples };
  });
}
