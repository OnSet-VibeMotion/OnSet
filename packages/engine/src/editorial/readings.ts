// Clean-room monotonic readings validator. Inspired by NVIDIA NVlabs/nanolize (Apache-2.0).

export type ReadingOrder = 'up' | 'down' | 'any';

export interface ReadingRunSpec {
  name: string;
  order?: ReadingOrder;
  unit?: string;
  what?: string;
  slack?: number;
  resets?: string[];
}

export interface ShotReadingSpec {
  run: string;
  from: number;
  to: number;
  shows?: string;
  order?: ReadingOrder;
  slack?: number;
  unit?: string;
  reset?: boolean;
}

export interface ReadingViolation {
  kind: 'reading_back';
  run: string;
  order: 'up' | 'down';
  scope: 'intra-shot' | 'cross-shot';
  shotId: string;
  previousShotId?: string;
  previousValue: number;
  currentValue: number;
  slack: number;
  unit?: string;
  message: string;
}

export interface ReadingsRunSummary {
  name: string;
  order: ReadingOrder | null;
  shotIds: string[];
  slack: number;
  unit?: string;
}

export interface ReadingsReport {
  pass: boolean;
  hasReadings: boolean;
  runs: ReadingsRunSummary[];
  violations: ReadingViolation[];
  notes: string[];
}

type Rec = Record<string, unknown>;
interface CarrierRow {
  index: number;
  shotId: string;
  startSec?: number;
  reading: ShotReadingSpec;
}

const rec = (v: unknown): Rec => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const txt = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const normName = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toLowerCase() : '');
const finiteNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function parseOrder(v: unknown): ReadingOrder | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  return s === 'up' || s === 'down' || s === 'any' ? s : undefined;
}

function formatVal(value: number, unit?: string): string {
  const s = Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(10)));
  return unit ? `${s} ${unit}` : s;
}

function parseRuns(rawRuns: unknown, notes: string[]): Map<string, ReadingRunSpec> {
  const out = new Map<string, ReadingRunSpec>();
  if (!Array.isArray(rawRuns)) return out;
  for (let i = 0; i < rawRuns.length; i++) {
    const obj = rec(rawRuns[i]);
    const name = normName(obj.name);
    if (!name) {
      notes.push(`Dropped runs[${i}]: missing name.`);
      continue;
    }
    if (out.has(name)) {
      notes.push(`Dropped duplicate runs[${i}] for "${name}".`);
      continue;
    }
    const rawOrder = obj.order;
    const order = rawOrder === undefined ? 'up' : parseOrder(rawOrder);
    if (!order) {
      notes.push(`Dropped runs[${i}] ("${name}"): order must be up, down, or any.`);
      continue;
    }
    const slackRaw = obj.slack === undefined ? 0 : finiteNum(obj.slack);
    if (slackRaw === undefined || slackRaw < 0) {
      notes.push(`Dropped runs[${i}] ("${name}"): slack must be a non-negative finite number.`);
      continue;
    }
    const resets = Array.isArray(obj.resets)
      ? obj.resets.map((r) => (typeof r === 'string' ? r.trim().toUpperCase() : '')).filter(Boolean)
      : undefined;
    out.set(name, {
      name,
      order,
      ...(txt(obj.unit) ? { unit: txt(obj.unit) } : {}),
      ...(txt(obj.what) ? { what: txt(obj.what) } : {}),
      slack: slackRaw,
      ...(resets && resets.length > 0 ? { resets } : {}),
    });
  }
  return out;
}

function parseShotReadings(rawShot: Rec, shotId: string, notes: string[]): ShotReadingSpec[] {
  const rawReadings = rawShot.readings;
  if (rawReadings === undefined || rawReadings === null) return [];
  const out: ShotReadingSpec[] = [];
  const seen = new Set<string>();

  if (Array.isArray(rawReadings)) {
    for (let i = 0; i < rawReadings.length; i++) {
      const obj = rec(rawReadings[i]);
      const run = normName(obj.run);
      const from = finiteNum(obj.from);
      const to = obj.to === undefined ? from : finiteNum(obj.to);
      if (!run || from === undefined || to === undefined) {
        notes.push(`Dropped reading ${shotId}.readings[${i}]: needs run and finite numeric from/to.`);
        continue;
      }
      if (seen.has(run)) {
        notes.push(`Dropped duplicate reading ${shotId}.readings[${i}] for "${run}".`);
        continue;
      }
      seen.add(run);
      const order = parseOrder(obj.order);
      const slack = obj.slack !== undefined ? finiteNum(obj.slack) : undefined;
      out.push({
        run,
        from,
        to,
        ...(txt(obj.shows) ? { shows: txt(obj.shows) } : {}),
        ...(order ? { order } : {}),
        ...(slack !== undefined && slack >= 0 ? { slack } : {}),
        ...(txt(obj.unit) ? { unit: txt(obj.unit) } : {}),
        ...(obj.reset === true ? { reset: true } : {}),
      });
    }
    return out;
  }

  if (typeof rawReadings === 'object') {
    for (const [rawKey, rawVal] of Object.entries(rawReadings as Rec)) {
      const run = normName(rawKey);
      if (!run || seen.has(run)) continue;
      if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
        seen.add(run);
        out.push({ run, from: rawVal, to: rawVal });
        continue;
      }
      const obj = rec(rawVal);
      const from = finiteNum(obj.from);
      const to = obj.to === undefined ? from : finiteNum(obj.to);
      if (from === undefined || to === undefined) {
        notes.push(`Dropped reading ${shotId}.readings.${rawKey}: needs finite numeric value or {from, to?}.`);
        continue;
      }
      seen.add(run);
      const order = parseOrder(obj.order);
      const slack = obj.slack !== undefined ? finiteNum(obj.slack) : undefined;
      out.push({
        run,
        from,
        to,
        ...(txt(obj.shows) ? { shows: txt(obj.shows) } : {}),
        ...(order ? { order } : {}),
        ...(slack !== undefined && slack >= 0 ? { slack } : {}),
        ...(txt(obj.unit) ? { unit: txt(obj.unit) } : {}),
        ...(obj.reset === true ? { reset: true } : {}),
      });
    }
  }
  return out;
}

function isStepBack(prev: number, curr: number, order: 'up' | 'down', slack: number): boolean {
  const sign = order === 'up' ? 1 : -1;
  const tol = slack + 4 * Number.EPSILON * Math.max(1, Math.abs(prev), Math.abs(curr));
  return sign * (curr - prev) < -tol;
}

/** Validate monotonic scene/shot readings across timeline order and flag any `reading_back` reversal. */
export function validateMonotonicReadings(input: unknown): ReadingsReport {
  const root = rec(input);
  const storyboard = rec(root.storyboard);
  const notes: string[] = [];
  const declaredRuns = parseRuns(root.runs ?? storyboard.runs, notes);
  const rawShots = Array.isArray(input)
    ? input
    : ([root.shots, root.scenes, root.storyboard, storyboard.shots, storyboard.scenes].find(Array.isArray) ?? []);

  const byRun = new Map<string, CarrierRow[]>();
  for (let i = 0; i < rawShots.length; i++) {
    const raw = rec(rawShots[i]);
    const shotId = txt(raw.id) ?? txt(raw.sceneId) ?? txt(raw.scene_id) ?? `shot-${i + 1}`;
    const startSec = finiteNum(raw.startSec ?? raw.start_sec ?? raw.start_seconds ?? raw.start);
    for (const reading of parseShotReadings(raw, shotId, notes)) {
      const list = byRun.get(reading.run) ?? [];
      list.push({ index: i, shotId, startSec, reading });
      byRun.set(reading.run, list);
    }
  }

  const runs: ReadingsRunSummary[] = [];
  const violations: ReadingViolation[] = [];
  const runNames = [...byRun.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const name of runNames) {
    const rows = byRun.get(name)!;
    const allTimed = rows.every((r) => r.startSec !== undefined);
    const ordered = allTimed ? [...rows].sort((a, b) => a.startSec! - b.startSec! || a.index - b.index) : [...rows];
    const decl = declaredRuns.get(name);
    const inlineOrder = ordered.find((r) => r.reading.order !== undefined)?.reading.order;
    let order: ReadingOrder | undefined = decl?.order ?? inlineOrder;
    if (!order) {
      const intraDelta = ordered.reduce((sum, r) => sum + (r.reading.to - r.reading.from), 0);
      const acrossDelta = ordered.length > 1 ? ordered[ordered.length - 1]!.reading.from - ordered[0]!.reading.from : 0;
      const lean = intraDelta !== 0 ? intraDelta : acrossDelta;
      order = lean > 0 ? 'up' : lean < 0 ? 'down' : 'any';
    }
    const slack = decl?.slack ?? ordered.find((r) => r.reading.slack !== undefined)?.reading.slack ?? 0;
    const unit = decl?.unit ?? ordered.find((r) => r.reading.unit !== undefined)?.reading.unit;
    const resets = new Set(decl?.resets ?? []);
    const usedResets = new Set<string>();

    runs.push({ name, order, shotIds: ordered.map((r) => r.shotId), slack, ...(unit ? { unit } : {}) });
    if (order === 'any') continue;

    for (const row of ordered) {
      if (isStepBack(row.reading.from, row.reading.to, order, slack)) {
        violations.push({
          kind: 'reading_back',
          run: name,
          order,
          scope: 'intra-shot',
          shotId: row.shotId,
          previousValue: row.reading.from,
          currentValue: row.reading.to,
          slack,
          ...(unit ? { unit } : {}),
          message: `Reading "${name}" runs back inside ${row.shotId}: ${formatVal(row.reading.from, unit)} -> ${formatVal(row.reading.to, unit)} (expected ${order}).`,
        });
      }
    }

    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1]!;
      const curr = ordered[i]!;
      if (!isStepBack(prev.reading.to, curr.reading.from, order, slack)) continue;
      const resetKey = curr.shotId.toUpperCase();
      if ((resets.has(resetKey) || curr.reading.reset === true) && !usedResets.has(resetKey)) {
        usedResets.add(resetKey);
        continue;
      }
      violations.push({
        kind: 'reading_back',
        run: name,
        order,
        scope: 'cross-shot',
        shotId: curr.shotId,
        previousShotId: prev.shotId,
        previousValue: prev.reading.to,
        currentValue: curr.reading.from,
        slack,
        ...(unit ? { unit } : {}),
        message: `Reading "${name}" runs back from ${prev.shotId} (${formatVal(prev.reading.to, unit)}) to ${curr.shotId} (${formatVal(curr.reading.from, unit)}); expected ${order}.`,
      });
    }
  }

  return { pass: violations.length === 0, hasReadings: byRun.size > 0, runs, violations, notes };
}
