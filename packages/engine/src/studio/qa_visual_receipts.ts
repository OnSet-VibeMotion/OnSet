/** Receipt parsers for Argus preflight, Findings Closure Ledger, Shot-Lock, and Keep-or-Revert. */
import fs from 'node:fs';
import path from 'node:path';
import type { ArgusCheckSummary, ArgusIssue, ArgusSkippedCheck, ArgusSuiteReport } from '../argus';
import { atomicWrite } from '../fsutil';
import { compareBytes, marshalIndent } from '../gojson';
import { DefaultVisualDiffBounds } from '../mediaprobe';
import { type FindingsLedger, loadFindingsLedger, tallyFindings } from '../sceneqa/findings-ledger';
import {
  asFiniteNum,
  isObject,
  type QaFindingsSummary,
  type QaFindingsTally,
  type QaKeepOrRevertSummary,
  type QaPreflightStatus,
  type QaPreflightSummary,
  type QaShotLockCrop,
  type QaShotLockItem,
  type QaVisualDiffMetrics,
  qaArtifactUrl,
  readJsonIfSafe,
  type ScannedFile,
  toPosix,
} from './qa_visual_types';
import { studioRoot } from './turns';

const PreflightCandidates = [
  'production/studio/argus-preflight.json',
  '.onset/argus-preflight.json',
  'production/review/argus-preflight.json',
  'argus-preflight.json',
];
const LedgerCandidates = ['findings.json', 'production/review/findings.json', '.onset/findings.json'];

export function preflightStatusOf(report: ArgusSuiteReport): QaPreflightStatus {
  if (!report.pass || report.blockingIssues.length > 0) return 'fail';
  return report.warnings.length > 0 ? 'warn' : 'pass';
}

export function preflightCachePath(projectPath: string): string {
  return path.join(studioRoot(projectPath), 'argus-preflight.json');
}

export function savePreflightSummary(projectPath: string, summary: QaPreflightSummary): string {
  const file = preflightCachePath(projectPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWrite(file, `${marshalIndent(summary)}\n`, 0o644);
  return file;
}

export function loadLatestPreflight(projectPath: string): QaPreflightSummary | null {
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(projectPath);
  } catch {
    return null;
  }
  let best: { summary: QaPreflightSummary; mtimeMs: number } | null = null;
  for (const rel of PreflightCandidates) {
    const loaded = readJsonIfSafe(rootReal, rel);
    if (!loaded || !isObject(loaded.parsed)) continue;
    const raw = isObject(loaded.parsed.preflight) ? loaded.parsed.preflight : loaded.parsed;
    if (!Array.isArray(raw.checksRun) || typeof raw.pass !== 'boolean') continue;
    const blockingIssues = Array.isArray(raw.blockingIssues) ? (raw.blockingIssues as ArgusIssue[]) : [];
    const warnings = Array.isArray(raw.warnings) ? (raw.warnings as ArgusIssue[]) : [];
    const status: QaPreflightStatus =
      raw.status === 'pass' || raw.status === 'warn' || raw.status === 'fail'
        ? raw.status
        : !raw.pass || blockingIssues.length > 0
          ? 'fail'
          : warnings.length > 0
            ? 'warn'
            : 'pass';
    const summary: QaPreflightSummary = {
      status,
      ranAt: typeof raw.ranAt === 'string' && raw.ranAt ? raw.ranAt : new Date(loaded.mtimeMs).toISOString(),
      cached: true,
      mode: raw.mode === 'full' ? 'full' : 'preflight',
      strict: raw.strict === true,
      pass: raw.pass,
      score: asFiniteNum(raw.score) ?? 0,
      elapsedMs: asFiniteNum(raw.elapsedMs) ?? 0,
      checksRun: raw.checksRun as ArgusCheckSummary[],
      skippedChecks: Array.isArray(raw.skippedChecks) ? (raw.skippedChecks as ArgusSkippedCheck[]) : [],
      blockingIssues,
      warnings,
    };
    if (!best || loaded.mtimeMs > best.mtimeMs) best = { summary, mtimeMs: loaded.mtimeMs };
  }
  return best?.summary ?? null;
}

export function computeFindingsTally(ledger: FindingsLedger): QaFindingsTally {
  const raw = tallyFindings(ledger);
  const settled = ledger.items.filter(
    (item) => item.state !== 'open' && item.source !== 'unverified' && item.after !== 'unverified',
  ).length;
  return {
    total: raw.total,
    open: raw.open_count,
    settled,
    unverified: raw.unverified_count,
    allVerifiedAndClosed: raw.all_verified_and_closed,
    byState: {
      open: raw.open,
      note: raw.note,
      repair: raw.repair,
      dismissed: raw.dismissed,
      explained: raw.explained,
      left: raw.left,
    },
  };
}

export function findFindingsLedgerRelPath(projectPath: string, scannedJsons: readonly ScannedFile[]): string {
  for (const rel of LedgerCandidates) {
    try {
      const stat = fs.lstatSync(path.join(projectPath, rel));
      if (!stat.isSymbolicLink() && stat.isFile()) return rel;
    } catch {
      // try next candidate
    }
  }
  return scannedJsons.find((file) => file.name.toLowerCase() === 'findings.json')?.rel ?? 'findings.json';
}

export function readFindingsSummary(projectPath: string, scannedJsons: readonly ScannedFile[]): QaFindingsSummary {
  const ledgerPath = findFindingsLedgerRelPath(projectPath, scannedJsons);
  const full = path.join(projectPath, ledgerPath);
  const emptyTally: QaFindingsTally = {
    total: 0,
    open: 0,
    settled: 0,
    unverified: 0,
    allVerifiedAndClosed: true,
    byState: { open: 0, note: 0, repair: 0, dismissed: 0, explained: 0, left: 0 },
  };
  try {
    const lst = fs.lstatSync(full);
    if (lst.isSymbolicLink())
      return { ledgerPath, exists: false, tally: emptyTally, items: [], error: '拒绝符号链接账本' };
    if (!lst.isFile()) return { ledgerPath, exists: false, tally: emptyTally, items: [] };
  } catch {
    return { ledgerPath, exists: false, tally: emptyTally, items: [] };
  }
  try {
    const ledger = loadFindingsLedger(full);
    const items = [...ledger.items].sort((a, b) => compareBytes(a.id, b.id));
    return {
      ledgerPath,
      exists: true,
      ...(ledger.closed ? { closed: ledger.closed } : {}),
      tally: computeFindingsTally(ledger),
      items,
    };
  } catch (err) {
    return {
      ledgerPath,
      exists: true,
      tally: { ...emptyTally, allVerifiedAndClosed: false },
      items: [],
      error: (err as Error).message,
    };
  }
}

export function parseShotLock(projectId: string, rootReal: string, file: ScannedFile): QaShotLockItem | null {
  const loaded = readJsonIfSafe(rootReal, file.rel);
  if (!loaded || !isObject(loaded.parsed)) return null;
  const raw = loaded.parsed;
  if (raw.schema !== 1 || typeof raw.shot_id !== 'string' || typeof raw.pass !== 'boolean' || !isObject(raw.rules)) {
    return null;
  }
  const rules: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw.rules)) rules[k] = v === true;
  const safeSibling = (name: string): string | null => {
    if (!name || path.basename(name) !== name) return null;
    const rel = toPosix(file.dirRel ? `${file.dirRel}/${name}` : name);
    try {
      const candidate = path.resolve(rootReal, rel);
      const lst = fs.lstatSync(candidate);
      if (lst.isSymbolicLink() || !lst.isFile()) return null;
      const real = fs.realpathSync(candidate);
      return real !== rootReal && real.startsWith(rootReal + path.sep) ? rel : null;
    } catch {
      return null;
    }
  };
  const proofMidPath = safeSibling('proof_mid.png') ?? undefined;
  const crops: QaShotLockCrop[] = [];
  if (isObject(raw.crops)) {
    for (const [tag, entry] of Object.entries(raw.crops)) {
      if (!isObject(entry) || typeof entry.file !== 'string' || !Array.isArray(entry.box) || entry.box.length !== 4) {
        continue;
      }
      const cropRel = safeSibling(entry.file);
      const box = entry.box.map(Number);
      if (!cropRel || box.some((n) => !Number.isFinite(n))) continue;
      crops.push({ tag, path: cropRel, url: qaArtifactUrl(projectId, cropRel), box: [box[0], box[1], box[2], box[3]] });
    }
  }
  return {
    path: file.rel,
    url: qaArtifactUrl(projectId, file.rel),
    shotId: raw.shot_id,
    pass: raw.pass,
    budgetS: asFiniteNum(raw.budget_s) ?? 60,
    rulesOnly: raw.rules_only === true,
    rules,
    rulesFailed: Array.isArray(raw.rules_failed) ? raw.rules_failed.map(String) : [],
    unmeasured: Array.isArray(raw.unmeasured) ? raw.unmeasured.map(String) : [],
    timing: isObject(raw.timing) ? raw.timing : null,
    errors: Array.isArray(raw.errors) ? raw.errors.map(String) : [],
    ...(proofMidPath ? { proofMidPath, proofMidUrl: qaArtifactUrl(projectId, proofMidPath) } : {}),
    crops,
    mtimeMs: file.mtimeMs,
  };
}

function readMetrics(raw: Record<string, unknown> | undefined, fallback: QaVisualDiffMetrics): QaVisualDiffMetrics {
  return {
    largest_block: asFiniteNum(raw?.largest_block) ?? fallback.largest_block,
    mean_block: asFiniteNum(raw?.mean_block) ?? fallback.mean_block,
    mean_pixel: asFiniteNum(raw?.mean_pixel) ?? fallback.mean_pixel,
    far_pixels: asFiniteNum(raw?.far_pixels) ?? fallback.far_pixels,
    flicker: asFiniteNum(raw?.flicker) ?? fallback.flicker,
  };
}

export function parseKeepOrRevert(rootReal: string, file: ScannedFile): QaKeepOrRevertSummary | null {
  const loaded = readJsonIfSafe(rootReal, file.rel);
  if (!loaded || !isObject(loaded.parsed)) return null;
  const raw = loaded.parsed;
  const verdictRaw = raw.verdict;
  const hasVerdict = verdictRaw === 'keep' || verdictRaw === 'revert' || verdictRaw === 'noop';
  const vd = isObject(raw.visualDiff) ? raw.visualDiff : isObject(raw.visual_diff) ? raw.visual_diff : raw;
  const summary = isObject(vd.summary) ? vd.summary : isObject(raw.metrics) ? raw.metrics : undefined;
  if (!summary || (!/keep-or-revert.*\.json$/i.test(file.name) && !hasVerdict)) return null;
  const zero: QaVisualDiffMetrics = { largest_block: 0, mean_block: 0, mean_pixel: 0, far_pixels: 0, flicker: 0 };
  const metrics = readMetrics(summary, zero);
  const bounds = readMetrics(isObject(vd.bounds) ? vd.bounds : undefined, { ...DefaultVisualDiffBounds });
  const passed = typeof vd.passed === 'boolean' ? vd.passed : !hasVerdict || verdictRaw !== 'revert';
  const verdict: 'keep' | 'revert' | 'noop' = hasVerdict ? verdictRaw : passed ? 'keep' : 'revert';
  const rollbacks = Array.isArray(raw.rollbacks) ? raw.rollbacks.filter(isObject) : [];
  const allRb = [...(isObject(raw.rollback) ? [raw.rollback] : []), ...rollbacks];
  const actRb = allRb.find((r) => r.kind === 'activity');
  const ckRb = allRb.find((r) => r.kind === 'blender_checkpoint');
  const reasons = Array.isArray(raw.reasons)
    ? raw.reasons
        .filter(isObject)
        .filter((r) => typeof r.message === 'string')
        .map((r) => ({
          code: typeof r.code === 'string' ? r.code : 'reason',
          message: String(r.message),
          ...(asFiniteNum(r.measured) !== undefined ? { measured: asFiniteNum(r.measured) } : {}),
          ...(asFiniteNum(r.threshold) !== undefined ? { threshold: asFiniteNum(r.threshold) } : {}),
        }))
    : [];
  const pickStr = (...values: unknown[]) => values.find((v): v is string => typeof v === 'string' && v.length > 0);
  const entryId = pickStr(raw.entryId, raw.revertEntry, actRb?.entryId);
  const checkpointId = pickStr(raw.checkpointId, raw.checkpoint, ckRb?.checkpointId);
  const checkpointTarget = pickStr(raw.checkpointTarget, ckRb?.target);
  return {
    path: file.rel,
    mtimeMs: file.mtimeMs,
    verdict,
    sameImage: vd.same_image === true || raw.sameImage === true,
    passed,
    frameCount: asFiniteNum(vd.frame_count) ?? asFiniteNum(raw.frameCount) ?? 1,
    ...(asFiniteNum(vd.width) !== undefined ? { width: asFiniteNum(vd.width) } : {}),
    ...(asFiniteNum(vd.height) !== undefined ? { height: asFiniteNum(vd.height) } : {}),
    metrics,
    bounds,
    ...(asFiniteNum(summary.luma_ratio) !== undefined ? { lumaRatio: asFiniteNum(summary.luma_ratio) } : {}),
    ...(asFiniteNum(summary.detail_ratio) !== undefined ? { detailRatio: asFiniteNum(summary.detail_ratio) } : {}),
    reasons,
    ...(entryId ? { entryId } : {}),
    ...(checkpointId ? { checkpointId } : {}),
    ...(checkpointTarget ? { checkpointTarget } : {}),
  };
}
