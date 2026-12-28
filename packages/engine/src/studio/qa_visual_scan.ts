/** Bounded, symlink-safe Visual QA artifact scanner for Studio projects. */
import fs from 'node:fs';
import path from 'node:path';
import { listActivities } from '../activity';
import { type ArgusIssue, type ArgusSuiteReport, runArgusSuite } from '../argus';
import { listCheckpoints } from '../blender/checkpoint';
import { compareBytes } from '../gojson';
import { parseKeepOrRevert, parseShotLock, preflightStatusOf, readFindingsSummary } from './qa_visual_receipts';
import {
  type QaArtifactItem,
  type QaArtifactsCollection,
  type QaKeepOrRevertSummary,
  type QaPreflightSummary,
  type QaRollbackTargets,
  qaArtifactUrl,
  readPngDimensions,
  type ScannedFile,
  toPosix,
} from './qa_visual_types';

export {
  computeFindingsTally,
  findFindingsLedgerRelPath,
  loadLatestPreflight,
  preflightCachePath,
  preflightStatusOf,
  readFindingsSummary,
  savePreflightSummary,
} from './qa_visual_receipts';
export type {
  QaArtifactItem,
  QaArtifactsCollection,
  QaFindingsSummary,
  QaFindingsTally,
  QaKeepOrRevertSummary,
  QaPreflightStatus,
  QaPreflightSummary,
  QaRollbackTargets,
  QaShotLockCrop,
  QaShotLockItem,
  QaVisualDiffMetrics,
} from './qa_visual_types';

const MaxScanDepth = 6;
const MaxScanFiles = 4000;
const MaxPerCategory = 60;
const SkipDirs = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'release',
  '__pycache__',
  '.venv',
  '.onset-blender-checkpoints',
]);
const SkipRelDirs = new Set(['production/studio', 'production/usage', '.onset/activity', '.onset/resources']);
const BlenderViewNames = new Set([
  'front.png',
  'back.png',
  'left.png',
  'right.png',
  'top.png',
  'iso-3q.png',
  'proof_mid.png',
]);

function walkProject(projectPath: string): ScannedFile[] {
  const results: ScannedFile[] = [];
  function visit(dir: string, relDir: string, depth: number): void {
    if (depth > MaxScanDepth || results.length >= MaxScanFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= MaxScanFiles) return;
      if (entry.isSymbolicLink()) continue;
      const name = entry.name;
      const childRel = relDir ? `${relDir}/${name}` : name;
      const full = path.join(dir, name);
      if (entry.isDirectory()) {
        if (SkipDirs.has(name) || SkipRelDirs.has(childRel)) continue;
        visit(full, childRel, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(name).toLowerCase();
      if (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg' && ext !== '.json') continue;
      try {
        const stat = fs.lstatSync(full);
        if (stat.isSymbolicLink() || !stat.isFile()) continue;
        results.push({ rel: childRel, full, name, dirRel: relDir, size: stat.size, mtimeMs: stat.mtimeMs, ext });
      } catch {
        // skip vanished file
      }
    }
  }
  visit(projectPath, '', 0);
  return results.sort((a, b) => (b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : compareBytes(a.rel, b.rel)));
}

function toArtifactItem(projectId: string, file: ScannedFile): QaArtifactItem {
  const mimeType: 'image/png' | 'image/jpeg' = file.ext === '.png' ? 'image/png' : 'image/jpeg';
  const dims = mimeType === 'image/png' ? readPngDimensions(file.full) : undefined;
  const sceneMatch = /(?:^|\/)scenes\/([^/]+)\//.exec(file.rel);
  return {
    path: file.rel,
    url: qaArtifactUrl(projectId, file.rel),
    name: file.name,
    size: file.size,
    mtimeMs: file.mtimeMs,
    mimeType,
    ...(dims ? dims : {}),
    ...(sceneMatch ? { sceneId: sceneMatch[1] } : {}),
  };
}

export function scanVisualQaProject(projectId: string, projectPath: string) {
  const rootReal = fs.realpathSync(projectPath);
  const files = walkProject(rootReal);
  const jsonFiles = files.filter((f) => f.ext === '.json');
  const artifacts: QaArtifactsCollection = {
    contactSheets: [],
    xtSlitScans: [],
    tiles: [],
    spectrograms: [],
    blenderSixView: [],
    shotLockReceipts: [],
  };
  let keepOrRevert: QaKeepOrRevertSummary | null = null;

  for (const file of files) {
    if (file.ext === '.json') {
      if (/(^|[-_])lock-receipt\.json$|^shot-lock.*\.json$/i.test(file.name)) {
        if (artifacts.shotLockReceipts.length < MaxPerCategory) {
          const parsed = parseShotLock(projectId, rootReal, file);
          if (parsed) artifacts.shotLockReceipts.push(parsed);
        }
      } else if (
        !keepOrRevert &&
        (/keep-or-revert.*\.json$/i.test(file.name) || file.name.toLowerCase() === 'visual-diff.json')
      ) {
        keepOrRevert = parseKeepOrRevert(rootReal, file);
      }
      continue;
    }
    const lowerName = file.name.toLowerCase();
    const lowerDir = file.dirRel.toLowerCase();
    if (/sound-sheet\.(png|jpe?g)$|spectrogram.*\.(png|jpe?g)$/i.test(file.name)) {
      if (artifacts.spectrograms.length < MaxPerCategory) artifacts.spectrograms.push(toArtifactItem(projectId, file));
    } else if (/(^|[-_])xt\.(png|jpe?g)$|slit[-_]?scan.*\.(png|jpe?g)$/i.test(file.name)) {
      if (artifacts.xtSlitScans.length < MaxPerCategory) artifacts.xtSlitScans.push(toArtifactItem(projectId, file));
    } else if (
      lowerDir.includes('lookdev-tiles') ||
      lowerDir === 'tiles' ||
      lowerDir.endsWith('/tiles') ||
      /^tile[-_].*\.(png|jpe?g)$|^r\d+_c\d+.*\.(png|jpe?g)$/i.test(file.name)
    ) {
      if (artifacts.tiles.length < MaxPerCategory) artifacts.tiles.push(toArtifactItem(projectId, file));
    } else if (
      /(6[-_]?view|six[-_]?view|viewport[-_]?sheet|views[-_]?sheet).*\.(png|jpe?g)$/i.test(file.name) ||
      BlenderViewNames.has(lowerName) ||
      ((lowerName === 'contact.png' || lowerName === 'contact-sheet.png') &&
        (lowerDir.includes('views') || lowerDir.includes('blender')))
    ) {
      if (artifacts.blenderSixView.length < MaxPerCategory)
        artifacts.blenderSixView.push(toArtifactItem(projectId, file));
    } else if (
      /contact[-_]?sheet.*\.(png|jpe?g)$|lookdev[-_]?sheet.*\.(png|jpe?g)$|^sheet[-_].*\.(png|jpe?g)$|^seam[-_].*\.(png|jpe?g)$/i.test(
        file.name,
      )
    ) {
      if (artifacts.contactSheets.length < MaxPerCategory)
        artifacts.contactSheets.push(toArtifactItem(projectId, file));
    }
  }

  const rollbackTargets: QaRollbackTargets = {};
  try {
    const activities = listActivities(rootReal, { limit: 10 });
    const latest = activities.find((item) => item.canRollback);
    if (latest) rollbackTargets.latestActivityId = latest.id;
    if (keepOrRevert?.entryId) {
      const matched = activities.find((item) => item.id === keepOrRevert!.entryId);
      if (matched && !matched.canRollback && matched.revertedBy) keepOrRevert.alreadyReverted = true;
    }
  } catch {
    // ignore missing/corrupt activity ledger
  }
  try {
    const ck = listCheckpoints({ workDir: rootReal }).at(-1);
    if (ck) {
      rollbackTargets.latestCheckpointId = ck.id;
      rollbackTargets.latestCheckpointTarget = toPosix(path.relative(rootReal, ck.source));
    }
  } catch {
    // ignore missing/corrupt blender checkpoint store
  }

  return { findings: readFindingsSummary(rootReal, jsonFiles), artifacts, keepOrRevert, rollbackTargets };
}

/** Run pure-CPU Argus preflight on a project root and each direct non-symlink scene dir under `scenes/`. */
export async function runProjectPreflight(rootReal: string, strict: boolean): Promise<QaPreflightSummary> {
  const startedAt = performance.now();
  const base = await runArgusSuite(rootReal, { mode: 'preflight', strict });
  const scenesDir = path.join(rootReal, 'scenes');
  const sceneDirs: string[] = [];
  try {
    const lst = fs.lstatSync(scenesDir);
    if (!lst.isSymbolicLink() && lst.isDirectory()) {
      for (const entry of fs
        .readdirSync(scenesDir, { withFileTypes: true })
        .sort((a, b) => compareBytes(a.name, b.name))) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
        const real = fs.realpathSync(path.join(scenesDir, entry.name));
        if (real.startsWith(rootReal + path.sep)) sceneDirs.push(real);
      }
    }
  } catch {
    // no scenes/ directory
  }
  const checksRun = [...base.checksRun];
  const blockingIssues: ArgusIssue[] = [...base.blockingIssues];
  const warnings: ArgusIssue[] = [...base.warnings];
  const seenChecks = new Set(checksRun.map((c) => c.check));
  for (const sceneDir of sceneDirs) {
    const relPrefix = toPosix(path.relative(rootReal, sceneDir));
    const sub = await runArgusSuite(sceneDir, { mode: 'preflight', strict });
    for (const check of sub.checksRun) {
      seenChecks.add(check.check);
      checksRun.push({ ...check, source: check.source === '.' ? relPrefix : `${relPrefix}/${check.source}` });
    }
    const prefix = (issue: ArgusIssue): ArgusIssue => ({
      ...issue,
      file: issue.file ? (issue.file.startsWith(relPrefix) ? issue.file : `${relPrefix}/${issue.file}`) : relPrefix,
    });
    blockingIssues.push(...sub.blockingIssues.map(prefix));
    warnings.push(...sub.warnings.map(prefix));
  }
  const pass = blockingIssues.length === 0 && (!strict || warnings.length === 0);
  const merged: ArgusSuiteReport = {
    ok: true,
    targetDir: rootReal,
    mode: 'preflight',
    strict,
    pass,
    score: Math.max(0, 100 - blockingIssues.length * 20 - warnings.length * 5),
    elapsedMs: Math.round((performance.now() - startedAt) * 100) / 100,
    checksRun,
    skippedChecks: base.skippedChecks.filter((s) => !seenChecks.has(s.check)),
    blockingIssues,
    warnings,
  };
  return {
    status: preflightStatusOf(merged),
    ranAt: new Date().toISOString(),
    cached: false,
    mode: merged.mode,
    strict: merged.strict,
    pass: merged.pass,
    score: merged.score,
    elapsedMs: merged.elapsedMs,
    checksRun: merged.checksRun,
    skippedChecks: merged.skippedChecks,
    blockingIssues: merged.blockingIssues,
    warnings: merged.warnings,
  };
}
