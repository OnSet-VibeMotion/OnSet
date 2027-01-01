// 3D / 透视文字可读性与叠加安全区契约探针（Legibility Probe）：纯 TS 评估器 + 无头 Chromium 采集入口。
import { goRound } from '../gofmt';
import { buildSampleTimestamps, withSceneSession } from './cdp_session';
import { buildLegibilitySampleScript } from './film_browser_scripts';
import type { LegibilitySample, OverlaySafeZone, ProbeLegibilityOptions, ProbeLegibilityResult } from './film_qa_types';
import { analyzeLegibility } from './legibility_analyze';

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

export { analyzeLegibility };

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
