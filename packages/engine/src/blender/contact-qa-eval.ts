/**
 * Clean-room contact-QA spec validation and geometric measurement evaluator.
 * Workflow inspired by sixtysevenlf/dsh-blender-plugin (BSD-3-Clause); no source copied.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { type AddFindingInput, formatFindingId } from '../sceneqa/findings-ledger';
import { existingFile } from './paths';

export const ContactQaModes = ['touch', 'clear', 'thin_wall'] as const;
export type ContactQaMode = (typeof ContactQaModes)[number];
export type ContactQaSeverity = 'pass' | 'warn' | 'fail';
export type ContactQaIssueKind = 'missing_object' | 'overlap' | 'floating_gap' | 'clearance_violation' | 'thin_wall';
type Vec3 = [number, number, number];

export interface ContactPairSpec {
  a: string;
  b: string;
  mode: ContactQaMode;
  minGapMm?: number;
  maxGapMm?: number;
  minThicknessMm?: number;
  maxOverlapMm?: number;
  warnMarginMm?: number;
}
export interface ContactQaSpec {
  shot?: string | null;
  contactPairs: ContactPairSpec[];
}
export interface ContactPairMeasurement {
  a: string;
  b: string;
  mode: ContactQaMode;
  missing?: string[];
  min_distance_mm?: number;
  overlap_triangle_pairs?: number;
  overlap_depth_mm?: number;
  closest_point_a_mm?: Vec3 | null;
  closest_point_b_mm?: Vec3 | null;
  separation_dir?: Vec3 | null;
  min_wall_thickness_a_mm?: number | null;
  min_wall_thickness_b_mm?: number | null;
  min_wall_thickness_mm?: number | null;
  thin_face_count?: number;
}
export interface ContactQaFinding {
  id: string;
  kind: ContactQaIssueKind;
  severity: Exclude<ContactQaSeverity, 'pass'>;
  a: string;
  b: string;
  mode: ContactQaMode;
  measured_mm: number | null;
  threshold_mm: number | null;
  message: string;
  suggested_delta_mm?: Vec3;
}
export interface ContactPairEvaluation {
  a: string;
  b: string;
  mode: ContactQaMode;
  status: ContactQaSeverity;
  measurement: ContactPairMeasurement;
  findings: ContactQaFinding[];
  suggested_delta_mm?: Vec3;
}

export interface ContactQaEvaluationResult {
  status: ContactQaSeverity;
  pass: boolean;
  summary: { total: number; pass: number; warn: number; fail: number };
  pairs: ContactPairEvaluation[];
  findings: ContactQaFinding[];
  ledger_entries: AddFindingInput[];
}

const round4 = (n: number) => Number(n.toFixed(4));
const safeKey = (v: string) => v.replace(/[^A-Za-z0-9_.-]+/g, '_');
const worst = (items: readonly ContactQaFinding[]): ContactQaSeverity =>
  items.some((f) => f.severity === 'fail') ? 'fail' : items.some((f) => f.severity === 'warn') ? 'warn' : 'pass';

function scaleVec(dir: Vec3 | null | undefined, mag: number): Vec3 {
  const [dx, dy, dz] = dir && dir.every(Number.isFinite) ? dir : [0, 0, 1];
  const len = Math.hypot(dx, dy, dz) || 1;
  return [round4((dx / len) * mag), round4((dy / len) * mag), round4((dz / len) * mag)];
}

function optNonNeg(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`${label} 必须是非负有限数字`);
  return value;
}

export function parseContactQaSpec(raw: unknown): ContactQaSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('contact-qa spec 必须是 JSON 对象');
  const obj = raw as Record<string, unknown>;
  const list = obj.contactPairs ?? obj.contact_pairs;
  if (!Array.isArray(list) || list.length === 0) throw new Error('contact-qa spec 必须包含非空 contactPairs 数组');
  const contactPairs: ContactPairSpec[] = list.map((item, idx) => {
    const label = `contactPairs[${idx}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`${label} 必须是对象`);
    const p = item as Record<string, unknown>;
    const a = typeof p.a === 'string' ? p.a.trim() : '';
    const b = typeof p.b === 'string' ? p.b.trim() : '';
    if (!a || !b) throw new Error(`${label} 必须包含非空 a 和 b 对象名`);
    if (a === b) throw new Error(`${label} 的 a 与 b 不能是同一对象：${a}`);
    if (typeof p.mode !== 'string' || !ContactQaModes.includes(p.mode as ContactQaMode)) {
      throw new Error(`${label}.mode 必须是 ${ContactQaModes.join(' | ')}`);
    }
    const minGapMm = optNonNeg(p.minGapMm, `${label}.minGapMm`);
    const maxGapMm = optNonNeg(p.maxGapMm, `${label}.maxGapMm`);
    const minThicknessMm = optNonNeg(p.minThicknessMm, `${label}.minThicknessMm`);
    const maxOverlapMm = optNonNeg(p.maxOverlapMm, `${label}.maxOverlapMm`);
    const warnMarginMm = optNonNeg(p.warnMarginMm, `${label}.warnMarginMm`);
    if (minGapMm !== undefined && maxGapMm !== undefined && minGapMm > maxGapMm) {
      throw new Error(`${label}.minGapMm 不能大于 maxGapMm`);
    }
    return {
      a,
      b,
      mode: p.mode as ContactQaMode,
      ...(minGapMm !== undefined ? { minGapMm } : {}),
      ...(maxGapMm !== undefined ? { maxGapMm } : {}),
      ...(minThicknessMm !== undefined ? { minThicknessMm } : {}),
      ...(maxOverlapMm !== undefined ? { maxOverlapMm } : {}),
      ...(warnMarginMm !== undefined ? { warnMarginMm } : {}),
    };
  });
  const shot = typeof obj.shot === 'string' ? obj.shot.trim() || null : obj.shot === null ? null : undefined;
  return { ...(shot !== undefined ? { shot } : {}), contactPairs };
}

export function readContactQaSpec(filePath: string): { spec: ContactQaSpec; sha256: string } {
  const bytes = fs.readFileSync(existingFile(filePath, 'spec', '.json'));
  return {
    spec: parseContactQaSpec(JSON.parse(bytes.toString('utf8')) as unknown),
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

export function evaluateContactMeasurements(
  spec: ContactQaSpec,
  measurements: readonly ContactPairMeasurement[],
  options: { shot?: string | null; version?: string | null } = {},
): ContactQaEvaluationResult {
  const shot = options.shot !== undefined ? options.shot : (spec.shot ?? null);
  const byPair = new Map(measurements.map((m) => [`${m.a}\0${m.b}`, m]));
  const pairs: ContactPairEvaluation[] = [];
  const findings: ContactQaFinding[] = [];
  const ledger_entries: AddFindingInput[] = [];
  const counts = { pass: 0, warn: 0, fail: 0 };

  for (const rule of spec.contactPairs) {
    const m = byPair.get(`${rule.a}\0${rule.b}`) ?? {
      a: rule.a,
      b: rule.b,
      mode: rule.mode,
      missing: [rule.a, rule.b],
    };
    const pf: ContactQaFinding[] = [];
    const margin = rule.warnMarginMm ?? 0.25;
    const maxOverlap = rule.maxOverlapMm ?? 0;
    const push = (
      kind: ContactQaIssueKind,
      severity: 'warn' | 'fail',
      measured_mm: number | null,
      threshold_mm: number | null,
      message: string,
      delta?: Vec3,
    ) => {
      const key = `${safeKey(rule.a)}_${safeKey(rule.b)}_${kind}`;
      pf.push({
        id: formatFindingId('contact_qa', shot, key),
        kind,
        severity,
        a: rule.a,
        b: rule.b,
        mode: rule.mode,
        measured_mm,
        threshold_mm,
        message,
        ...(delta ? { suggested_delta_mm: delta } : {}),
      });
      ledger_entries.push({
        source: 'contact_qa',
        shot,
        key,
        text: delta ? `${message} (delta=${delta.join(',')}mm)` : message,
        level: severity === 'fail' ? 'address' : 'report',
        of: `${rule.a}<->${rule.b}`,
        ...(options.version ? { version: options.version } : {}),
      });
    };
    if (m.missing?.length) {
      push('missing_object', 'fail', null, null, `Missing mesh object(s): ${m.missing.join(', ')}`);
    } else {
      const dist = m.min_distance_mm ?? 0;
      const depth = m.overlap_depth_mm ?? 0;
      const tris = m.overlap_triangle_pairs ?? 0;
      if (depth > maxOverlap || (tris > 0 && maxOverlap === 0)) {
        const mag = round4(Math.max(depth, 0.1) + (rule.minGapMm ?? 0.1));
        push(
          'overlap',
          'fail',
          depth,
          maxOverlap,
          `${rule.a} overlaps ${rule.b} (depth=${depth}mm, tris=${tris})`,
          scaleVec(m.separation_dir, mag),
        );
      }
      if (rule.mode === 'touch') {
        const maxGap = rule.maxGapMm ?? 0.5;
        if (dist > maxGap) {
          push(
            'floating_gap',
            'fail',
            dist,
            maxGap,
            `${rule.a} floating from ${rule.b} (gap=${dist}mm > max=${maxGap}mm)`,
            scaleVec(m.separation_dir, -round4(dist - maxGap * 0.5)),
          );
        } else if (maxGap > 0 && dist > maxGap - Math.min(margin, maxGap * 0.25)) {
          push(
            'floating_gap',
            'warn',
            dist,
            maxGap,
            `${rule.a} near max touch gap with ${rule.b} (gap=${dist}mm, max=${maxGap}mm)`,
          );
        }
      }
      if (rule.mode === 'clear') {
        const minGap = rule.minGapMm ?? 1.0;
        if (dist < minGap) {
          push(
            'clearance_violation',
            'fail',
            dist,
            minGap,
            `${rule.a} violates clearance to ${rule.b} (gap=${dist}mm < min=${minGap}mm)`,
            scaleVec(m.separation_dir, round4(minGap - dist)),
          );
        } else if (dist < minGap + margin) {
          push(
            'clearance_violation',
            'warn',
            dist,
            minGap,
            `${rule.a} close to clearance limit with ${rule.b} (gap=${dist}mm, min=${minGap}mm)`,
          );
        }
      }
      if (rule.mode === 'thin_wall' || rule.minThicknessMm !== undefined) {
        const minT = rule.minThicknessMm ?? 1.2;
        const measuredT = m.min_wall_thickness_mm;
        if (typeof measuredT === 'number' && measuredT < minT) {
          push(
            'thin_wall',
            'fail',
            measuredT,
            minT,
            `Thin wall on ${rule.a}/${rule.b} (${measuredT}mm < min=${minT}mm, faces=${m.thin_face_count ?? 0})`,
          );
        } else if (typeof measuredT === 'number' && measuredT < minT + margin) {
          push(
            'thin_wall',
            'warn',
            measuredT,
            minT,
            `Wall thickness near limit on ${rule.a}/${rule.b} (${measuredT}mm, min=${minT}mm)`,
          );
        }
      }
    }
    const status = worst(pf);
    counts[status]++;
    const delta = pf.find((f) => f.suggested_delta_mm)?.suggested_delta_mm;
    findings.push(...pf);
    pairs.push({
      a: rule.a,
      b: rule.b,
      mode: rule.mode,
      status,
      measurement: m,
      findings: pf,
      ...(delta ? { suggested_delta_mm: delta } : {}),
    });
  }
  return {
    status: worst(findings),
    pass: counts.fail === 0,
    summary: { total: spec.contactPairs.length, ...counts },
    pairs,
    findings,
    ledger_entries,
  };
}
