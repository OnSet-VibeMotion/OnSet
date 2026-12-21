/**
 * 乐谱通用校验辅助与情绪强度曲线求值（@onset/engine/musicscore）。
 */
import { formatFixed } from '../gofmt';
import { MusicScoreError, type NormalizedIntensityPoint } from './types';

const AllowedIntensityKeys = new Set(['bar', 'time_sec', 'timeSec', 'value']);
const round4 = (v: number): number => Number(formatFixed(v, 4));
const IntensityFadeSpan = 0.15;

/** 按情绪强度曲线在任意小节位置做分段线性插值（首尾端点外钳位）。 */
export function evaluateIntensity(curve: readonly NormalizedIntensityPoint[], bar: number): number {
  if (curve.length === 0) return 1;
  if (bar <= curve[0]!.bar) return curve[0]!.value;
  const last = curve[curve.length - 1]!;
  if (bar >= last.bar) return last.value;
  for (let i = 0; i < curve.length - 1; i++) {
    const a = curve[i]!;
    const b = curve[i + 1]!;
    if (bar >= a.bar && bar <= b.bar) {
      const span = b.bar - a.bar;
      return span <= 1e-9 ? b.value : a.value + (b.value - a.value) * ((bar - a.bar) / span);
    }
  }
  return last.value;
}

/** 计算轨道在当前情绪强度下的平滑声部分层增益（低于 minIntensity 严格为 0，之上经升余弦顺滑淡入至 1）。 */
export function evaluateLayerGain(intensity: number, minIntensity: number): number {
  if (minIntensity <= 0) return 1;
  if (intensity < minIntensity) return 0;
  if (minIntensity >= 0.999) return 1;
  const span = Math.min(IntensityFadeSpan, 1 - minIntensity);
  if (span <= 1e-6) return 1;
  const u = Math.max(0, Math.min(1, (intensity - minIntensity) / span));
  return 0.5 * (1 - Math.cos(Math.PI * u));
}

export function readAliased(
  obj: Record<string, unknown>,
  snake: string,
  camel: string,
  pathPrefix: string,
  track?: string,
): unknown {
  const hasSnake = obj[snake] !== undefined;
  const hasCamel = obj[camel] !== undefined;
  if (hasSnake && hasCamel) {
    throw new MusicScoreError(`不能同时提供 ${snake} 与 ${camel}`, {
      path: pathPrefix ? `${pathPrefix}.${snake}` : snake,
      track,
      field: snake,
    });
  }
  return hasSnake ? obj[snake] : obj[camel];
}

export function expectNumber(
  raw: unknown,
  path: string,
  min: number,
  max: number,
  opts: { track?: string; field?: string; integer?: boolean } = {},
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new MusicScoreError(`必须是 [${min}, ${max}] 范围内的有限数字，收到 ${String(raw)}`, {
      path,
      track: opts.track,
      field: opts.field,
    });
  }
  if (opts.integer && !Number.isInteger(raw)) {
    throw new MusicScoreError(`必须是整数，收到 ${String(raw)}`, {
      path,
      track: opts.track,
      field: opts.field,
    });
  }
  return raw;
}

export function optNum(
  raw: unknown,
  fallback: number,
  path: string,
  min: number,
  max: number,
  track: string,
  field: string,
  integer = false,
): number {
  return raw !== undefined ? expectNumber(raw, path, min, max, { track, field, integer }) : fallback;
}

function locateJsonError(text: string, errMsg: string): { line: number; column: number } {
  const lcMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(errMsg);
  if (lcMatch) return { line: Number(lcMatch[1]), column: Number(lcMatch[2]) };
  const posMatch = /position\s+(\d+)/i.exec(errMsg);
  if (posMatch) {
    const lines = text.slice(0, Math.min(text.length, Number(posMatch[1]))).split('\n');
    return { line: lines.length, column: lines[lines.length - 1]!.length + 1 };
  }
  // V8 12+（Node 22+）SyntaxError 不再输出 position，用上下文片段定位首个异常位置
  const ctxMatch = /"([^"]+)"\s+is not valid JSON/.exec(errMsg);
  if (ctxMatch) {
    const snippet = ctxMatch[1]!.replace(/^\.\.\./, '').replace(/\.\.\.$/, '');
    const idx = snippet ? text.indexOf(snippet) : -1;
    if (idx >= 0) {
      const lines = text.slice(0, idx).split('\n');
      return { line: lines.length, column: lines[lines.length - 1]!.length + 1 };
    }
  }
  return { line: 1, column: 1 };
}

export function parseJsonWithLocation(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    const msg = (err as Error).message;
    const { line, column } = locateJsonError(text, msg);
    throw new MusicScoreError(`乐谱 JSON 语法错误：${msg}`, { path: 'score', line, column });
  }
}

export function parseIntensityCurve(raw: unknown, totalBars: number, secPerBar: number): NormalizedIntensityPoint[] {
  if (raw === undefined) return [{ bar: 0, time_sec: 0, value: 1 }];
  if (!Array.isArray(raw)) {
    throw new MusicScoreError('intensity_curve 必须是数组', { path: 'intensity_curve', field: 'intensity_curve' });
  }
  if (raw.length === 0) return [{ bar: 0, time_sec: 0, value: 1 }];
  const points: NormalizedIntensityPoint[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const p = `intensity_curve[${i}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new MusicScoreError('情绪强度节点必须是 JSON 对象', { path: p, field: 'intensity_curve' });
    }
    const obj = item as Record<string, unknown>;
    for (const k of Object.keys(obj)) {
      if (!AllowedIntensityKeys.has(k)) {
        throw new MusicScoreError(`包含未知字段 "${k}"`, { path: `${p}.${k}`, field: k });
      }
    }
    const hasBar = obj.bar !== undefined;
    const timeRaw = readAliased(obj, 'time_sec', 'timeSec', p);
    const hasTime = timeRaw !== undefined;
    if (hasBar === hasTime) {
      throw new MusicScoreError('必须且只能提供 bar 或 time_sec 之一', { path: p, field: 'intensity_curve' });
    }
    const bar = hasBar
      ? expectNumber(obj.bar, `${p}.bar`, 0, totalBars, { field: 'bar' })
      : expectNumber(timeRaw, `${p}.time_sec`, 0, totalBars * secPerBar, { field: 'time_sec' }) / secPerBar;
    const timeSec = hasBar ? bar * secPerBar : (timeRaw as number);
    const value = expectNumber(obj.value, `${p}.value`, 0, 1, { field: 'value' });
    points.push({ bar: round4(bar), time_sec: round4(timeSec), value: round4(value) });
  }
  points.sort((a, b) => a.bar - b.bar);
  return points;
}
