// Canonical finding IDs and 4-dimensional cross-cut continuity rubric (`CONT`).
// Inspired by NVIDIA NVlabs/nanolize (Apache-2.0).

export const ContinuityDimensions = [
  'same_film',
  'same_time_and_weather',
  'palette_consistent',
  'same_level_of_detail',
] as const;

export type ContinuityDimension = (typeof ContinuityDimensions)[number];
export type ContinuityAnswer = 'yes' | 'no';

export interface ContinuityJudgement {
  same_film: ContinuityAnswer;
  same_time_and_weather: ContinuityAnswer;
  palette_consistent: ContinuityAnswer;
  same_level_of_detail: ContinuityAnswer;
  reason: string;
}

/** JSON Schema matching the 4-dimensional cross-cut continuity rubric (`CONT`). */
export const ContinuityRubricSchema = {
  type: 'object',
  additionalProperties: false,
  required: [...ContinuityDimensions, 'reason'],
  properties: {
    same_film: { type: 'string', enum: ['yes', 'no'] },
    same_time_and_weather: { type: 'string', enum: ['yes', 'no'] },
    palette_consistent: { type: 'string', enum: ['yes', 'no'] },
    same_level_of_detail: { type: 'string', enum: ['yes', 'no'] },
    reason: { type: 'string' },
  },
} as const;

const ValidContinuityKeys = new Set<string>([...ContinuityDimensions, 'reason']);

/** Format a canonical finding ID: `source:shot:key[@place]` (`-` when whole-cut `shot` is null). */
export function formatFindingId(
  source: string,
  shot: string | null | undefined,
  key: string,
  place?: string | readonly number[],
): string {
  const src = String(source).trim();
  const s = shot === null || shot === undefined || String(shot).trim() === '' ? '-' : String(shot).trim();
  const k = String(key).trim();
  if (!src || src.includes(':') || !s || s.includes(':') || !k) {
    throw new Error(
      `Invalid finding id parts: source=${JSON.stringify(source)} shot=${JSON.stringify(shot)} key=${JSON.stringify(key)}`,
    );
  }
  const base = `${src}:${s}:${k}`;
  if (place === undefined) return base;
  if (k.includes('@')) throw new Error(`Finding key must not contain "@" when place is set: ${k}`);
  const rawPlace = Array.isArray(place) ? place.map((v) => String(Number(v))).join('_') : String(place);
  const normPlace = rawPlace.replace(/[^A-Za-z0-9_.,-]+/g, '_');
  if (!normPlace) throw new Error(`Finding place must be non-empty: ${JSON.stringify(place)}`);
  return `${base}@${normPlace}`;
}

/** Parse a canonical finding ID back into `{ source, shot, key, place? }`. */
export function parseFindingId(id: string): { source: string; shot: string | null; key: string; place?: string } {
  const first = id.indexOf(':');
  const second = first >= 0 ? id.indexOf(':', first + 1) : -1;
  if (first <= 0 || second <= first + 1 || second >= id.length - 1) {
    throw new Error(`Invalid finding id format (expected source:shot:key[@place]): ${id}`);
  }
  const source = id.slice(0, first);
  const rawShot = id.slice(first + 1, second);
  const rest = id.slice(second + 1);
  const at = rest.indexOf('@');
  const key = at >= 0 ? rest.slice(0, at) : rest;
  const place = at >= 0 ? rest.slice(at + 1) : undefined;
  if (!key || (at >= 0 && !place)) {
    throw new Error(`Invalid finding id key/place: ${id}`);
  }
  return { source, shot: rawShot === '-' ? null : rawShot, key, ...(place ? { place } : {}) };
}

/** Strictly validate a 4-dimensional cross-cut continuity judgement (`CONT` schema). */
export function validateContinuityJudgement(raw: unknown): ContinuityJudgement {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Continuity judgement must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ValidContinuityKeys.has(key)) throw new Error(`Continuity judgement contains unknown field: ${key}`);
  }
  for (const dim of ContinuityDimensions) {
    if (obj[dim] !== 'yes' && obj[dim] !== 'no') {
      throw new Error(`Continuity field ${dim} must be "yes" or "no"`);
    }
  }
  if (typeof obj.reason !== 'string' || !obj.reason.trim()) {
    throw new Error('Continuity field reason must be a non-empty string');
  }
  return {
    same_film: obj.same_film as ContinuityAnswer,
    same_time_and_weather: obj.same_time_and_weather as ContinuityAnswer,
    palette_consistent: obj.palette_consistent as ContinuityAnswer,
    same_level_of_detail: obj.same_level_of_detail as ContinuityAnswer,
    reason: obj.reason.trim(),
  };
}

/** Evaluate whether all 4 continuity dimensions passed. */
export function evaluateContinuityJudgement(j: ContinuityJudgement): {
  pass: boolean;
  failed_dimensions: ContinuityDimension[];
  reason: string;
} {
  const failed = ContinuityDimensions.filter((dim) => j[dim] === 'no');
  return { pass: failed.length === 0, failed_dimensions: failed, reason: j.reason };
}
