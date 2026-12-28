// Clean-room findings closure ledger & atomic state transitions.
// Inspired by NVIDIA NVlabs/nanolize (Apache-2.0).
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { compareBytes, marshalIndent } from '../gojson';
import {
  type ContinuityDimension,
  type ContinuityJudgement,
  evaluateContinuityJudgement,
  formatFindingId,
  validateContinuityJudgement,
} from './findings-continuity';

export {
  type ContinuityAnswer,
  type ContinuityDimension,
  ContinuityDimensions,
  type ContinuityJudgement,
  ContinuityRubricSchema,
  evaluateContinuityJudgement,
  formatFindingId,
  parseFindingId,
  validateContinuityJudgement,
} from './findings-continuity';

export const FindingsLedgerVersion = 1;
export const DefaultFindingsLedgerFile = 'findings.json';
export const FindingStates = ['open', 'note', 'repair', 'dismissed', 'explained', 'left'] as const;
export const FindingSettlementStates = ['note', 'repair', 'dismissed', 'explained', 'left'] as const;

export type FindingState = (typeof FindingStates)[number];
export type FindingSettlementState = (typeof FindingSettlementStates)[number];
export type FindingAfterStatus = 'cured' | 'still' | 'unverified';
export type FindingLevel = 'report' | 'address';

export interface FindingHistoryEntry {
  state: FindingState;
  by: string | null;
  why: string | null;
  version: string | null;
  at: string;
}

export interface FindingItem {
  id: string;
  source: string;
  shot: string | null;
  frames?: [number, number] | null;
  text: string;
  level: FindingLevel;
  state: FindingState;
  by: string | null;
  why: string | null;
  version: string | null;
  place?: string;
  of?: string;
  note?: string;
  pictures?: string[];
  continuity?: ContinuityJudgement;
  after?: FindingAfterStatus;
  after_version?: string;
  after_why?: string;
  history: FindingHistoryEntry[];
  at: string;
}

export interface FindingsLedger {
  version: 1;
  items: FindingItem[];
  closed?: string;
}

export interface FindingsTally {
  total: number;
  open: number;
  note: number;
  repair: number;
  dismissed: number;
  explained: number;
  left: number;
  open_count: number;
  unverified_count: number;
  by_source: Record<string, Partial<Record<FindingState, number>>>;
  notes: { cured: number; still: number; unverified: number; unchecked: number };
  all_verified_and_closed: boolean;
}

export interface AddFindingInput {
  source: string;
  shot?: string | null;
  key: string;
  text: string;
  level?: FindingLevel;
  frames?: [number, number] | null;
  version?: string | null;
  place?: string | readonly number[];
  of?: string;
  pictures?: string[];
  continuity?: ContinuityJudgement;
  now?: string;
}

export interface SettleFindingInput {
  id: string;
  state: FindingSettlementState;
  by: string;
  why: string;
  note?: string;
  after?: FindingAfterStatus;
  after_version?: string;
  after_why?: string;
  now?: string;
}

export interface UnverifiedGapInput {
  check: string;
  shot?: string | null;
  key: string;
  why: string;
  text?: string;
  of?: string;
  frames?: [number, number] | null;
  version?: string | null;
  now?: string;
}

const ValidStateSet = new Set<string>(FindingStates);
const ValidSettlementSet = new Set<string>(FindingSettlementStates);
const AfterClosedReason = 'arrived after closure: no repair session follows';

function nowIso(override?: string): string {
  return override ?? new Date().toISOString();
}

/** Resolve either a directory or explicit `.json` file path to the canonical ledger path. */
export function resolveFindingsLedgerPath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return path.extname(resolved).toLowerCase() === '.json' ? resolved : path.join(resolved, DefaultFindingsLedgerFile);
}

/** Load `findings.json`. Only a missing file yields an empty ledger; corrupt files throw. */
export function loadFindingsLedger(targetPath: string): FindingsLedger {
  const filePath = resolveFindingsLedgerPath(targetPath);
  if (!fs.existsSync(filePath)) return { version: FindingsLedgerVersion, items: [] };
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid findings ledger: root must be a JSON object (${filePath})`);
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== FindingsLedgerVersion || !Array.isArray(obj.items)) {
    throw new Error(`Invalid findings ledger version or items array (${filePath})`);
  }
  for (const item of obj.items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Invalid findings ledger entry (${filePath})`);
    }
    const row = item as Record<string, unknown>;
    if (typeof row.id !== 'string' || !ValidStateSet.has(String(row.state))) {
      throw new Error(`Invalid findings ledger entry id/state (${filePath})`);
    }
  }
  return {
    version: FindingsLedgerVersion,
    items: (obj.items as FindingItem[]).map((item) => ({
      ...item,
      history: Array.isArray(item.history) ? [...item.history] : [],
    })),
    ...(typeof obj.closed === 'string' ? { closed: obj.closed } : {}),
  };
}

/** Atomically write `findings.json` using engine `marshalIndent` and `atomicWrite`. */
export function saveFindingsLedger(targetPath: string, ledger: FindingsLedger): string {
  const filePath = resolveFindingsLedgerPath(targetPath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicWrite(filePath, marshalIndent(ledger) + '\n', 0o644);
  return filePath;
}

function pushHistory(item: FindingItem): void {
  item.history.push({ state: item.state, by: item.by, why: item.why, version: item.version, at: item.at });
}

/** Add or update a finding in the ledger with append-only history on version re-openings. */
export function addFinding(targetPath: string, input: AddFindingInput): FindingItem {
  const shot =
    input.shot === undefined || input.shot === null || input.shot.trim() === '' || input.shot === '-'
      ? null
      : input.shot.trim();
  const id = formatFindingId(input.source, shot, input.key, input.place);
  const place =
    input.place !== undefined ? (Array.isArray(input.place) ? input.place.join('_') : String(input.place)) : undefined;
  const stamp = nowIso(input.now);
  const ledger = loadFindingsLedger(targetPath);
  const version = input.version ?? null;
  let item = ledger.items.find((x) => x.id === id);

  if (!item) {
    item = {
      id,
      source: input.source.trim(),
      shot,
      ...(input.frames !== undefined ? { frames: input.frames } : {}),
      text: input.text,
      level: input.level ?? 'report',
      state: ledger.closed ? 'left' : 'open',
      by: ledger.closed ? 'closure' : null,
      why: ledger.closed ? AfterClosedReason : null,
      version,
      ...(place !== undefined ? { place } : {}),
      ...(input.of ? { of: input.of } : {}),
      ...(input.pictures ? { pictures: [...input.pictures] } : {}),
      ...(input.continuity ? { continuity: validateContinuityJudgement(input.continuity) } : {}),
      history: [],
      at: stamp,
    };
    ledger.items.push(item);
  } else {
    const reopened = version !== null && item.version !== version;
    if (reopened) {
      if (item.state !== 'open') pushHistory(item);
      item.state = ledger.closed ? 'left' : 'open';
      item.by = ledger.closed ? 'closure' : null;
      item.why = ledger.closed ? AfterClosedReason : null;
      item.note = undefined;
      item.after = undefined;
      item.after_version = undefined;
      item.after_why = undefined;
    }
    item.text = input.text;
    item.level = input.level ?? item.level;
    item.version = version ?? item.version;
    if (input.frames !== undefined) item.frames = input.frames;
    if (place !== undefined) item.place = place;
    if (input.of !== undefined) item.of = input.of;
    if (input.pictures !== undefined) item.pictures = [...input.pictures];
    if (input.continuity !== undefined) item.continuity = validateContinuityJudgement(input.continuity);
    item.at = stamp;
  }
  saveFindingsLedger(targetPath, ledger);
  return { ...item, history: [...item.history] };
}

/** Transition an existing finding to a settled state while appending the prior state to `history`. */
export function settleFinding(targetPath: string, input: SettleFindingInput): FindingItem {
  if (!ValidSettlementSet.has(input.state)) throw new Error(`Invalid settlement state: ${input.state}`);
  if (!input.by.trim() || !input.why.trim()) throw new Error('Settling a finding requires non-empty "by" and "why"');
  const ledger = loadFindingsLedger(targetPath);
  const item = ledger.items.find((x) => x.id === input.id);
  if (!item) throw new Error(`Finding not found: ${input.id}`);
  pushHistory(item);
  item.state = input.state;
  item.by = input.by.trim();
  item.why = input.why.trim();
  if (input.note !== undefined) item.note = input.note;
  if (input.after !== undefined) item.after = input.after;
  if (input.after_version !== undefined) item.after_version = input.after_version;
  if (input.after_why !== undefined) item.after_why = input.after_why;
  item.at = nowIso(input.now);
  saveFindingsLedger(targetPath, ledger);
  return { ...item, history: [...item.history] };
}

/** Explicitly record a skipped/unmeasured check as `unverified` (never treated as pass). */
export function recordUnverifiedGap(targetPath: string, input: UnverifiedGapInput): FindingItem {
  const item = addFinding(targetPath, {
    source: 'unverified',
    shot: input.shot ?? null,
    key: `${input.check}_${input.key}`,
    text: input.text ?? `${input.check}: not verified`,
    level: 'report',
    frames: input.frames,
    version: input.version,
    of: input.of,
    now: input.now,
  });
  return settleFinding(targetPath, {
    id: item.id,
    state: 'left',
    by: 'closure',
    why: input.why,
    after: 'unverified',
    after_version: input.version ?? undefined,
    after_why: input.why,
    now: input.now,
  });
}

/** Validate a 4-dimensional cross-cut continuity judgement and open a `cont` finding if any dimension fails. */
export function recordContinuityCheck(
  targetPath: string,
  input: { fromShot: string; toShot: string; judgement: unknown; version?: string; pictures?: string[]; now?: string },
): { pass: boolean; judgement: ContinuityJudgement; failed_dimensions: ContinuityDimension[]; finding?: FindingItem } {
  const judgement = validateContinuityJudgement(input.judgement);
  const verdict = evaluateContinuityJudgement(judgement);
  if (verdict.pass) return { pass: true, judgement, failed_dimensions: [] };
  const finding = addFinding(targetPath, {
    source: 'cont',
    shot: input.toShot,
    key: `from_${input.fromShot}`,
    text: `Continuity break ${input.fromShot} -> ${input.toShot} (${verdict.failed_dimensions.join(', ')}): ${verdict.reason}`,
    level: 'address',
    version: input.version,
    pictures: input.pictures,
    continuity: judgement,
    now: input.now,
  });
  return { pass: false, judgement, failed_dimensions: verdict.failed_dimensions, finding };
}

/** List findings filtered by shot, state, or source, sorted deterministically by canonical ID. */
export function listFindings(
  targetPath: string,
  filter: { shot?: string; state?: FindingState; source?: string } = {},
): FindingItem[] {
  const shotFilter = filter.shot === '-' ? null : filter.shot;
  return loadFindingsLedger(targetPath)
    .items.filter(
      (item) =>
        (shotFilter === undefined || item.shot === shotFilter) &&
        (filter.state === undefined || item.state === filter.state) &&
        (filter.source === undefined || item.source === filter.source),
    )
    .sort((a, b) => compareBytes(a.id, b.id));
}

/** Summarize closure progress; `all_verified_and_closed` is false whenever open OR unverified items remain. */
export function tallyFindings(ledger: FindingsLedger): FindingsTally {
  const bySource: Record<string, Partial<Record<FindingState, number>>> = {};
  const counts: Record<FindingState, number> = { open: 0, note: 0, repair: 0, dismissed: 0, explained: 0, left: 0 };
  const notes = { cured: 0, still: 0, unverified: 0, unchecked: 0 };
  let unverifiedCount = 0;
  for (const item of ledger.items) {
    counts[item.state]++;
    const bucket = (bySource[item.source] ??= {});
    bucket[item.state] = (bucket[item.state] ?? 0) + 1;
    if (item.source === 'unverified' || item.after === 'unverified') unverifiedCount++;
    if (item.state === 'note') notes[item.after ?? 'unchecked']++;
  }
  return {
    total: ledger.items.length,
    ...counts,
    open_count: counts.open,
    unverified_count: unverifiedCount,
    by_source: bySource,
    notes,
    all_verified_and_closed: counts.open === 0 && unverifiedCount === 0,
  };
}
