// Clean-room cut-seam geometry preflight. Inspired by NVIDIA NVlabs/nanolize (Apache-2.0).
import {
  type AxisDef,
  angleDeg,
  axisSide,
  type Box3,
  collectRegions,
  extractShotGeo,
  heroAxis,
  horizVec,
  len,
  type MustSeeProjection,
  num,
  parseAspect,
  parseBox3,
  parseExplicitAxis,
  parseVec3,
  projectBox,
  rec,
  round,
  type ShotGeo,
  sub,
  txt,
  unit,
  type Vec3,
} from './cut-geometry-math';

export type { Box3, MustSeeProjection, Vec3 };

export interface CutGeometryThresholds {
  alikeShift: number;
  alikeScale: number;
  alikeAngleDeg: number;
  axisMarginDeg: number;
  staticSeconds: number;
  staticMoves: number;
  staticSweepDeg: number;
  runSameSize: number;
  sensorMm: number;
}

export const DefaultCutGeometryThresholds: CutGeometryThresholds = {
  alikeShift: 1.0,
  alikeScale: 1.4,
  alikeAngleDeg: 30.0,
  axisMarginDeg: 15.0,
  staticSeconds: 6.0,
  staticMoves: 1,
  staticSweepDeg: 3.0,
  runSameSize: 3,
  sensorMm: 36.0,
};

export interface CutGeometryOptions {
  thresholds?: Partial<CutGeometryThresholds>;
  upAxis?: 'y' | 'z';
}

export interface CutAxisReport {
  of: string;
  sides: [number, number];
  off: [number, number];
  crossed: boolean;
}

export interface CutSeamReport {
  from: string;
  to: string;
  atSec: number;
  scale: number | null;
  angleDeg: number | null;
  shift: number | null;
  distanceRatio: number | null;
  fovDeltaDeg: number | null;
  alike: boolean | null;
  axis: CutAxisReport | null;
}

export interface CutShotGeometrySummary {
  id: string;
  startSec: number;
  durationSec: number;
  hasGeometry: boolean;
  width?: number;
  distance?: number;
  fovDeg?: number;
  sweepDeg?: number;
  staticRisk: boolean;
  mustSeeFrame: Record<string, MustSeeProjection | null>;
}

export type CutGeometryFlagKind = 'alike' | 'axis' | 'static' | 'out_of_frame' | 'same_size_run';

export interface CutGeometryFlag {
  kind: CutGeometryFlagKind;
  where: string[];
  shotId?: string;
  message: string;
}

export interface CutGeometryReport {
  pass: boolean;
  hasGeometry: boolean;
  thresholds: CutGeometryThresholds;
  shots: CutShotGeometrySummary[];
  cuts: CutSeamReport[];
  flags: CutGeometryFlag[];
}

interface MustSeeTarget {
  id: string;
  box: Box3;
}
interface ShotEntry {
  id: string;
  startSec: number;
  durationSec: number;
  size?: string;
  moves: number;
  hold: boolean;
  mustSee: Array<string | MustSeeTarget>;
  geo: ShotGeo | null;
  axis: AxisDef | null;
}

function parseMustSeeList(rawMustSee: unknown): Array<string | MustSeeTarget> {
  const out: Array<string | MustSeeTarget> = [];
  if (!Array.isArray(rawMustSee)) return out;
  for (const item of rawMustSee) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
      continue;
    }
    const m = rec(item);
    const id = txt(m.id);
    if (!id) continue;
    const box = parseBox3(m.box ?? m.bounds);
    if (box) {
      out.push({ id, box });
      continue;
    }
    const pos = parseVec3(m.position);
    if (pos) {
      const r = Math.max(0.01, num(m.radius) ?? 0.05);
      out.push({
        id,
        box: [
          [pos[0] - r, pos[1] - r, pos[2] - r],
          [pos[0] + r, pos[1] + r, pos[2] + r],
        ],
      });
    } else {
      out.push(id);
    }
  }
  return out;
}

/** Pure-CPU cut-seam geometry preflight across adjacent shots in a storyboard/plan JSON. */
export function analyzeCutGeometry(input: unknown, options: CutGeometryOptions = {}): CutGeometryReport {
  const T: CutGeometryThresholds = { ...DefaultCutGeometryThresholds, ...options.thresholds };
  const root = rec(input);
  const storyboard = rec(root.storyboard);
  const rawShots = Array.isArray(input)
    ? input
    : ([root.shots, root.scenes, root.storyboard, storyboard.shots, storyboard.scenes].find(Array.isArray) ?? []);
  const aspect = parseAspect(root, storyboard);
  const regions = collectRegions(root, storyboard);
  const rootAxisRaw = root.axis ?? root.line_of_action ?? storyboard.axis ?? storyboard.line_of_action;
  const entries: ShotEntry[] = [];
  let cursor = 0;
  let detectedAxis: 'y' | 'z' = options.upAxis ?? 'y';

  for (let i = 0; i < rawShots.length; i++) {
    const raw = rec(rawShots[i]);
    const durInput = num(raw.durationSec ?? raw.duration_sec ?? raw.duration_seconds ?? raw.duration);
    const endInput = num(raw.endSec ?? raw.end_sec ?? raw.end_seconds ?? raw.end);
    const fps = num(raw.fps ?? root.fps) ?? 24;
    const frames = num(raw.frames);
    const start = num(raw.startSec ?? raw.start_sec ?? raw.start_seconds ?? raw.start) ?? cursor;
    const durationSec =
      durInput ?? (endInput !== undefined ? endInput - start : frames !== undefined && fps > 0 ? frames / fps : 0);
    if (Number.isFinite(start + durationSec)) cursor = start + Math.max(0, durationSec);
    const { geo, upAxis } = extractShotGeo(raw, aspect, T.sensorMm, root, options.upAxis);
    if (geo) detectedAxis = upAxis;
    const moves = Array.isArray(raw.moves)
      ? raw.moves.length
      : (num(raw.moves) ?? (raw.beat === true || raw.change === true || raw.hasBeatOrChange === true ? 1 : 0));
    const axis =
      parseExplicitAxis(raw.axis ?? raw.line_of_action, 'shot axis') ??
      parseExplicitAxis(rootAxisRaw, 'plan axis') ??
      heroAxis(root, regions, upAxis);
    entries.push({
      id: txt(raw.id) ?? txt(raw.sceneId) ?? txt(raw.scene_id) ?? `shot-${i + 1}`,
      startSec: start,
      durationSec: Math.max(0, durationSec),
      size: txt(raw.size),
      moves,
      hold: raw.hold === true,
      mustSee: parseMustSeeList(raw.must_see ?? raw.mustSee),
      geo,
      axis,
    });
  }

  const shots: CutShotGeometrySummary[] = [];
  const cuts: CutSeamReport[] = [];
  const flags: CutGeometryFlag[] = [];
  for (const s of entries) {
    const mustSeeFrame: Record<string, MustSeeProjection | null> = {};
    if (s.geo) {
      for (const item of s.mustSee) {
        const id = typeof item === 'string' ? item : item.id;
        const box = typeof item === 'string' ? regions.get(item) : item.box;
        if (!box) continue;
        const proj = projectBox(s.geo, box);
        mustSeeFrame[id] = proj;
        if (!proj || proj.frameShare <= 0) {
          flags.push({
            kind: 'out_of_frame',
            where: [s.id],
            shotId: s.id,
            message: `must_see "${id}" lies outside the frame in ${s.id}.`,
          });
        }
      }
    }
    const staticRisk =
      s.durationSec >= T.staticSeconds &&
      s.moves <= T.staticMoves &&
      (!s.geo || s.geo.sweepDeg < T.staticSweepDeg) &&
      !s.hold;
    if (staticRisk && s.geo) {
      flags.push({
        kind: 'static',
        where: [s.id],
        shotId: s.id,
        message: `${s.id} holds for ${s.durationSec.toFixed(1)}s with ${s.moves} move(s) and narrow camera sweep (${s.geo.sweepDeg.toFixed(1)} deg).`,
      });
    }
    shots.push({
      id: s.id,
      startSec: s.startSec,
      durationSec: s.durationSec,
      hasGeometry: Boolean(s.geo),
      ...(s.geo
        ? {
            width: round(s.geo.width, 4),
            distance: round(s.geo.distance, 4),
            fovDeg: round(s.geo.fovDeg, 2),
            sweepDeg: round(s.geo.sweepDeg, 2),
          }
        : {}),
      staticRisk,
      mustSeeFrame,
    });
  }

  for (let i = 1; i < entries.length; i++) {
    const a = entries[i - 1]!;
    const b = entries[i]!;
    if (!a.geo || !b.geo) {
      cuts.push({
        from: a.id,
        to: b.id,
        atSec: b.startSec,
        scale: null,
        angleDeg: null,
        shift: null,
        distanceRatio: null,
        fovDeltaDeg: null,
        alike: null,
        axis: null,
      });
      continue;
    }
    const wmin = Math.min(a.geo.width, b.geo.width);
    const scale = round(Math.max(a.geo.width, b.geo.width) / Math.max(wmin, 1e-9), 3);
    const angle = round(angleDeg(a.geo.forward, b.geo.forward) ?? 0, 1);
    const shift = round(len(sub(a.geo.subject, b.geo.subject)) / Math.max(wmin, 1e-9), 3);
    const distanceRatio = round(
      Math.max(a.geo.distance, b.geo.distance) / Math.max(Math.min(a.geo.distance, b.geo.distance), 1e-9),
      3,
    );
    const fovDeltaDeg = round(Math.abs(a.geo.fovDeg - b.geo.fovDeg), 2);
    const alike = shift < T.alikeShift && scale < T.alikeScale && angle < T.alikeAngleDeg;
    let ax = a.axis?.dir && a.axis.size >= Math.max(a.geo.width, b.geo.width) ? a.axis : null;
    if (!ax && (shift > T.alikeShift || angle >= 60)) {
      const hDir = unit(horizVec(sub(b.geo.subject, a.geo.subject), detectedAxis));
      if (hDir) ax = { origin: a.geo.subject, dir: hDir, of: 'the line between the two subjects', size: Infinity };
    }
    let axis: CutAxisReport | null = null;
    if (ax?.dir) {
      const [s1, off1] = axisSide(a.geo.cam, ax.origin, ax.dir, a.geo.worldUp, detectedAxis);
      const [s2, off2] = axisSide(b.geo.cam, ax.origin, ax.dir, b.geo.worldUp, detectedAxis);
      axis = {
        of: ax.of,
        sides: [s1, s2],
        off: [round(off1, 1), round(off2, 1)],
        crossed: s1 * s2 < 0 && Math.min(off1, off2) >= T.axisMarginDeg,
      };
    }
    cuts.push({
      from: a.id,
      to: b.id,
      atSec: b.startSec,
      scale,
      angleDeg: angle,
      shift,
      distanceRatio,
      fovDeltaDeg,
      alike,
      axis,
    });
    if (alike) {
      flags.push({
        kind: 'alike',
        where: [a.id, b.id],
        shotId: b.id,
        message: `CLOSE FRAMINGS at cut ${a.id} -> ${b.id}: shift=${shift}, scale=${scale}, angle=${angle} deg, distanceRatio=${distanceRatio}, fovDelta=${fovDeltaDeg} deg.`,
      });
    }
    if (axis?.crossed) {
      flags.push({
        kind: 'axis',
        where: [a.id, b.id],
        shotId: b.id,
        message: `Axis crossed (180-degree rule) at cut ${a.id} -> ${b.id}: camera changes side of ${axis.of} (${axis.off[0]} and ${axis.off[1]} deg off).`,
      });
    }
  }

  let run: ShotEntry[] = [];
  let best: ShotEntry[] = [];
  for (const s of entries) {
    if (run.length > 0 && s.size && s.size === run[run.length - 1]!.size) run.push(s);
    else run = [s];
    if (run.length > best.length) best = [...run];
  }
  if (best.length >= T.runSameSize && best[0]?.size) {
    flags.push({
      kind: 'same_size_run',
      where: best.map((s) => s.id),
      shotId: best[0].id,
      message: `${best.length} consecutive shots share size "${best[0].size}".`,
    });
  }
  return {
    pass: flags.length === 0,
    hasGeometry: entries.some((e) => e.geo !== null),
    thresholds: T,
    shots,
    cuts,
    flags,
  };
}
