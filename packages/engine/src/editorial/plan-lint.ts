/**
 * Clean-room senior-editor plan rules inspired by aminulzisan/kinetic-reel-editor
 * (MIT License, https://github.com/aminulzisan/kinetic-reel-editor).
 * No upstream source was copied; this module implements the editorial contract independently.
 */

import { analyzeCutGeometry } from './cut-geometry';
import { validateMonotonicReadings } from './readings';

export type PlanLintSeverity = 'FIX' | 'CONSIDER';

export interface EditorialShot {
  id: string;
  startSec: number;
  endSec: number;
  text?: string;
  caption?: string;
  transition?: string;
  hook?: string | boolean;
  visualNotes?: string;
  aspectRatio?: string;
  hasBeatOrChange?: boolean;
}

export interface PlanLintFinding {
  severity: PlanLintSeverity;
  rule: string;
  message: string;
  shotId?: string;
  startSec?: number;
  endSec?: number;
}

export interface PlanLintResult {
  pass: boolean;
  score: number;
  minScore: number;
  fixCount: number;
  considerCount: number;
  findings: PlanLintFinding[];
  shotCount: number;
  aspectRatio?: string;
  durationSec?: number;
}

export interface PlanLintOptions {
  minScore?: number;
}

type Rec = Record<string, unknown>;
const HookWindowSec = 3;
const GapToleranceSec = 0.08;
const MaxStaticHoldSec = 8;
const MinShotSec = 0.4;
const MaxCharsPerSec = 20;
const MaxCaptionLines = 2;
const BeatPattern = /beat|change|cut|motion|animat|reveal|pan|zoom|sweep|变化|节拍|动作|运动|切换|揭示|推镜|拉镜/i;
const CheesyTransitionPattern =
  /wipe|starburst|star\s*[-_]?\s*transition|iris|checkerboard|venetian|barn\s*[-_]?\s*door|page\s*[-_]?\s*peel|spin\s*[-_]?\s*away/i;

function record(value: unknown): Rec {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {};
}

function number(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function firstNumber(raw: Rec, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const value = number(raw[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function aspectRatio(raw: Rec): string | undefined {
  const direct = text(raw.aspectRatio) ?? text(raw.aspect_ratio) ?? text(raw.ratio);
  if (direct) return direct.replace(/\s*:\s*/g, ':');
  const canvas = record(raw.canvas);
  const width = firstNumber(canvas, ['width', 'width_px', 'widthPx']) ?? firstNumber(raw, ['width', 'width_px']);
  const height = firstNumber(canvas, ['height', 'height_px', 'heightPx']) ?? firstNumber(raw, ['height', 'height_px']);
  if (!width || !height || width <= 0 || height <= 0) return undefined;
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const divisor = gcd(Math.round(width), Math.round(height));
  return `${Math.round(width) / divisor}:${Math.round(height) / divisor}`;
}

function normalizePlan(input: unknown): { shots: EditorialShot[]; aspectRatio?: string; durationSec?: number } {
  const root = record(input);
  const storyboard = record(root.storyboard);
  const rawShots = Array.isArray(input)
    ? input
    : ([root.shots, root.scenes, root.storyboard, storyboard.shots, storyboard.scenes].find(Array.isArray) ?? []);
  const shots: EditorialShot[] = [];
  let cursor = 0;
  for (let i = 0; i < rawShots.length; i++) {
    const raw = record(rawShots[i]);
    const duration = firstNumber(raw, ['durationSec', 'duration_sec', 'duration_seconds', 'duration']);
    let start = firstNumber(raw, ['startSec', 'start_sec', 'start_seconds', 'start']);
    if (start === undefined && duration !== undefined) start = cursor;
    let end = firstNumber(raw, ['endSec', 'end_sec', 'end_seconds', 'end']);
    if (end === undefined && start !== undefined && duration !== undefined) end = start + duration;
    start ??= Number.NaN;
    end ??= Number.NaN;
    if (Number.isFinite(end)) cursor = end;
    const explicitChange = raw.beat === true || raw.change === true || raw.hasBeatOrChange === true;
    shots.push({
      id: text(raw.id) ?? text(raw.sceneId) ?? text(raw.scene_id) ?? `shot-${i + 1}`,
      startSec: start,
      endSec: end,
      text: text(raw.text) ?? text(raw.narration) ?? text(raw.summary),
      caption: text(raw.caption) ?? text(raw.subtitle),
      transition: text(raw.transition) ?? text(raw.transitionIn) ?? text(raw.transition_in),
      hook: typeof raw.hook === 'boolean' ? raw.hook : text(raw.hook),
      visualNotes: text(raw.visualNotes) ?? text(raw.visual_notes) ?? text(raw.visual) ?? text(raw.description),
      aspectRatio: aspectRatio(raw),
      hasBeatOrChange:
        explicitChange ||
        (Array.isArray(raw.beats) && raw.beats.length > 0) ||
        (Array.isArray(raw.changes) && raw.changes.length > 0) ||
        BeatPattern.test(text(raw.visualNotes) ?? text(raw.visual_notes) ?? text(raw.visual) ?? ''),
    });
  }
  return {
    shots,
    aspectRatio: aspectRatio(root) ?? aspectRatio(storyboard),
    durationSec:
      firstNumber(root, ['durationSec', 'duration_sec', 'duration_seconds', 'duration']) ??
      firstNumber(storyboard, ['durationSec', 'duration_sec', 'duration_seconds', 'duration']),
  };
}

/** Statically lint a shots/scenes/storyboard JSON value without rendering or reading media. */
export function lintEditorialPlan(input: unknown, options: PlanLintOptions = {}): PlanLintResult {
  const minScore = options.minScore ?? 90;
  if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100) throw new Error('minScore must be in 0..100');
  const plan = normalizePlan(input);
  const findings: PlanLintFinding[] = [];
  const add = (severity: PlanLintSeverity, rule: string, message: string, shot?: EditorialShot) => {
    findings.push({
      severity,
      rule,
      message,
      ...(shot ? { shotId: shot.id, startSec: shot.startSec, endSec: shot.endSec } : {}),
    });
  };
  if (plan.shots.length === 0)
    add('FIX', 'plan-shape', 'Plan must contain a non-empty shots, scenes, or storyboard array.');

  for (const shot of plan.shots) {
    if (
      !Number.isFinite(shot.startSec) ||
      !Number.isFinite(shot.endSec) ||
      shot.startSec < 0 ||
      shot.endSec <= shot.startSec
    ) {
      add('FIX', 'shot-timing', 'Shot needs finite 0 <= startSec < endSec timing.', shot);
      continue;
    }
    const duration = shot.endSec - shot.startSec;
    if (duration > MaxStaticHoldSec && !shot.hasBeatOrChange) {
      add(
        'CONSIDER',
        'static-hold',
        `Shot holds for ${duration.toFixed(2)}s without a marked beat or visual change (>8s).`,
        shot,
      );
    }
    if (duration < MinShotSec) {
      add(
        'CONSIDER',
        'micro-flash',
        `Shot lasts ${duration.toFixed(2)}s; micro-flashes under 0.4s need intentional readability.`,
        shot,
      );
    }
    const caption = shot.caption ?? shot.text;
    if (caption) {
      const chars = [...caption.replace(/\s/g, '')].length;
      const charsPerSec = chars / duration;
      if (charsPerSec > MaxCharsPerSec) {
        add(
          'CONSIDER',
          'reading-speed',
          `Caption runs at ${charsPerSec.toFixed(1)} chars/sec (>20); shorten or extend the shot.`,
          shot,
        );
      }
      const lines = caption.split(/\r?\n/).filter((line) => line.trim()).length;
      if (lines > MaxCaptionLines)
        add('CONSIDER', 'caption-lines', `Caption uses ${lines} lines; keep at most 2 lines per shot.`, shot);
    }
    if (shot.transition && CheesyTransitionPattern.test(shot.transition)) {
      add(
        'CONSIDER',
        'transition-hygiene',
        `Avoid preset-looking transition “${shot.transition}”; prefer a motivated cut, dissolve, or match cut.`,
        shot,
      );
    }
  }

  const timed = plan.shots.filter((s) => Number.isFinite(s.startSec) && Number.isFinite(s.endSec));
  const opening = [...timed].sort((a, b) => a.startSec - b.startSec || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const hook = opening.find(
    (s) =>
      s.startSec < HookWindowSec &&
      (s.hook === true || Boolean(s.hook) || Boolean(s.text || s.caption || s.visualNotes)),
  );
  if (plan.shots.length > 0 && !hook)
    add('FIX', 'opening-hook', 'Establish a visual or text hook within the first 3 seconds.');
  for (let i = 1; i < plan.shots.length; i++) {
    const previous = plan.shots[i - 1]!;
    const current = plan.shots[i]!;
    if (!Number.isFinite(previous.endSec) || !Number.isFinite(current.startSec)) continue;
    const delta = current.startSec - previous.endSec;
    if (delta > GapToleranceSec)
      add('FIX', 'timeline-gap', `Dead air of ${delta.toFixed(3)}s follows ${previous.id}.`, current);
    if (delta < -GapToleranceSec)
      add('FIX', 'timeline-overlap', `Shot overlaps ${previous.id} by ${(-delta).toFixed(3)}s.`, current);
  }
  if (plan.durationSec !== undefined && timed.length > 0) {
    const lastEnd = Math.max(...timed.map((s) => s.endSec));
    if (lastEnd > plan.durationSec + GapToleranceSec)
      add('FIX', 'duration-exceeded', `Shots exceed declared duration ${plan.durationSec}s.`);
    if (lastEnd < plan.durationSec - GapToleranceSec)
      add('FIX', 'timeline-gap', `Timeline leaves ${(plan.durationSec - lastEnd).toFixed(3)}s of trailing dead air.`);
  }
  const expectedRatio = plan.aspectRatio ?? plan.shots.find((s) => s.aspectRatio)?.aspectRatio;
  for (const shot of plan.shots) {
    if (expectedRatio && shot.aspectRatio && shot.aspectRatio !== expectedRatio) {
      add('FIX', 'aspect-ratio', `Shot ratio ${shot.aspectRatio} differs from plan ratio ${expectedRatio}.`, shot);
    }
  }
  const byId = new Map(plan.shots.map((shot) => [shot.id, shot]));
  const staticHoldIds = new Set(findings.filter((f) => f.rule === 'static-hold' && f.shotId).map((f) => f.shotId!));
  const cutGeo = analyzeCutGeometry(input);
  const geoShots = new Map(cutGeo.shots.map((s) => [s.id, s]));
  for (const flag of cutGeo.flags) {
    const shot = flag.shotId ? byId.get(flag.shotId) : undefined;
    if (flag.kind === 'alike') add('CONSIDER', 'cut-close-framing', flag.message, shot);
    else if (flag.kind === 'axis') add('CONSIDER', 'cut-axis-crossed', flag.message, shot);
    else if (flag.kind === 'out_of_frame') add('FIX', 'must-see-out-of-frame', flag.message, shot);
    else if (flag.kind === 'static') {
      const summary = flag.shotId ? geoShots.get(flag.shotId) : undefined;
      if (summary?.hasGeometry && (!flag.shotId || !staticHoldIds.has(flag.shotId))) {
        add('CONSIDER', 'cut-static-hold', flag.message, shot);
      }
    } else if (flag.kind === 'same_size_run') add('CONSIDER', 'same-size-run', flag.message, shot);
  }
  const readings = validateMonotonicReadings(input);
  for (const violation of readings.violations) {
    add('FIX', 'reading_back', violation.message, byId.get(violation.shotId));
  }
  const fixCount = findings.filter((f) => f.severity === 'FIX').length;
  const considerCount = findings.length - fixCount;
  const score = Math.max(0, 100 - fixCount * 20 - considerCount * 4);
  return {
    pass: score >= minScore && fixCount === 0,
    score,
    minScore,
    fixCount,
    considerCount,
    findings,
    shotCount: plan.shots.length,
    ...(plan.aspectRatio ? { aspectRatio: plan.aspectRatio } : {}),
    ...(plan.durationSec !== undefined ? { durationSec: plan.durationSec } : {}),
  };
}
