/**
 * Millisecond post-write gate: routes modified file paths to only the relevant preflight Argus critics.
 */
import fs from 'node:fs';
import path from 'node:path';
import { runArgusPreflightSync } from './suite';
import {
  type ArgusInputs,
  type ArgusPreflightCheckName,
  ArgusPreflightChecks,
  type PostWriteGateOptions,
  type PostWriteGateReport,
} from './types';

export interface PostWriteRoutePlan {
  routedChecks: ArgusPreflightCheckName[];
  matchedInputs: ArgusInputs;
  matchedInputsByCheck: Partial<Record<ArgusPreflightCheckName, string[]>>;
  unmatchedFiles: string[];
  missingFiles: string[];
}

function normalizePosix(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

function resolveCandidateFile(root: string, rawFile: string): string | null {
  if (!rawFile || rawFile.includes('\0')) return null;
  const resolved = path.isAbsolute(rawFile) ? path.resolve(rawFile) : path.resolve(root, rawFile);
  try {
    return fs.statSync(resolved).isFile() ? resolved : null;
  } catch {
    return null;
  }
}

function matchChecksForPath(filePath: string): ArgusPreflightCheckName[] {
  const normalized = normalizePosix(filePath).toLowerCase();
  const base = path.posix.basename(normalized);
  const ext = path.posix.extname(base);
  const matched: ArgusPreflightCheckName[] = [];

  if (ext === '.html' || ext === '.htm' || ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    matched.push('determinism');
    return matched;
  }
  if (ext !== '.json') return matched;

  const isFoot = base.includes('feet') || base.includes('foot');
  if (base.includes('plan') || base.includes('storyboard')) matched.push('plan-lint');
  if (base.includes('camera') || (base.includes('trajectory') && !isFoot)) matched.push('camera-math');
  if (isFoot) matched.push('foot-skate');
  if (base.includes('pose') || base.includes('contact')) matched.push('pose-contact');
  if (base.includes('safe') || base.includes('box')) matched.push('safe-zone');
  if (base.includes('mechanism')) matched.push('cutaway-route');
  return matched;
}

function inputKeyForCheck(check: ArgusPreflightCheckName): keyof ArgusInputs {
  switch (check) {
    case 'determinism':
      return 'determinism';
    case 'plan-lint':
      return 'planLint';
    case 'safe-zone':
      return 'safeZone';
    case 'camera-math':
      return 'cameraMath';
    case 'foot-skate':
      return 'footSkate';
    case 'pose-contact':
      return 'poseContact';
    case 'cutaway-route':
      return 'cutawayRoute';
  }
}

function targetForCheck(check: ArgusPreflightCheckName, resolvedFile: string): string {
  if (check === 'determinism') {
    const ext = path.extname(resolvedFile).toLowerCase();
    return ext === '.html' ? path.dirname(resolvedFile) : resolvedFile;
  }
  return resolvedFile;
}

function assignInput(
  inputs: ArgusInputs,
  matchedInputsByCheck: Partial<Record<ArgusPreflightCheckName, string[]>>,
  check: ArgusPreflightCheckName,
  resolvedFile: string,
): void {
  const target = targetForCheck(check, resolvedFile);
  const bucket = (matchedInputsByCheck[check] ??= []);
  if (!bucket.includes(target)) bucket.push(target);
  const key = inputKeyForCheck(check);
  inputs[key] ??= target;
}

/** Deterministically map modified file paths to the subset of preflight critics that apply. */
export function routeModifiedFiles(targetDir: string, modifiedFiles: readonly string[]): PostWriteRoutePlan {
  const root = path.resolve(targetDir);
  const checkSet = new Set<ArgusPreflightCheckName>();
  const matchedInputs: ArgusInputs = {};
  const matchedInputsByCheck: Partial<Record<ArgusPreflightCheckName, string[]>> = {};
  const unmatchedFiles: string[] = [];
  const missingFiles: string[] = [];

  for (const raw of modifiedFiles) {
    const normalized = normalizePosix(raw);
    const matches = matchChecksForPath(raw);
    if (matches.length === 0) {
      unmatchedFiles.push(normalized);
      continue;
    }
    const resolved = resolveCandidateFile(root, raw);
    for (const check of matches) checkSet.add(check);
    if (!resolved) {
      missingFiles.push(normalized);
      continue;
    }
    for (const check of matches) {
      assignInput(matchedInputs, matchedInputsByCheck, check, resolved);
    }
  }

  const routedChecks = ArgusPreflightChecks.filter((check) => checkSet.has(check));
  return { routedChecks, matchedInputs, matchedInputsByCheck, unmatchedFiles, missingFiles };
}

function computeScore(blockingCount: number, warningCount: number): number {
  return Math.max(0, 100 - blockingCount * 20 - warningCount * 5);
}

function dedupeIssues<
  T extends {
    check: string;
    severity: string;
    code: string;
    file?: string;
    line?: number;
    frame?: number;
    message: string;
  },
>(issues: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const issue of issues) {
    const key = `${issue.check}:${issue.severity}:${issue.code}:${issue.file ?? ''}:${issue.line ?? ''}:${issue.frame ?? ''}:${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out;
}

/**
 * Execute only the millisecond pure-CPU preflight critics relevant to `modifiedFiles`.
 * Unrelated artifacts in `targetDir` are not executed.
 */
export function runPostWriteGate(
  targetDir: string,
  modifiedFiles: readonly string[],
  options: PostWriteGateOptions = {},
): PostWriteGateReport {
  const startedAt = performance.now();
  const plan = routeModifiedFiles(targetDir, modifiedFiles);
  const extra = options.extraChecks ?? [];
  const overrideInputs = options.inputs;
  // Never fall back to auto-discovery when a check was routed solely from missing modified files.
  const combined = ArgusPreflightChecks.filter((check) => {
    if (extra.includes(check)) return true;
    if (!plan.routedChecks.includes(check)) return false;
    const hasMatched = (plan.matchedInputsByCheck[check]?.length ?? 0) > 0;
    const hasOverride = overrideInputs?.[inputKeyForCheck(check)] !== undefined;
    return hasMatched || hasOverride;
  });
  const normalizedModified = modifiedFiles.map(normalizePosix);
  const mergedInputs: ArgusInputs = { ...plan.matchedInputs, ...overrideInputs };
  const baseReport = runArgusPreflightSync(targetDir, {
    ...options,
    checks: combined,
    inputs: mergedInputs,
  });

  const checksRun = [...baseReport.checksRun];
  const mergedBlocking = [...baseReport.blockingIssues];
  const mergedWarnings = [...baseReport.warnings];
  for (const check of combined) {
    const key = inputKeyForCheck(check);
    if (overrideInputs?.[key] !== undefined) continue;
    const targets = plan.matchedInputsByCheck[check];
    if (!targets || targets.length <= 1) continue;
    for (const additionalTarget of targets.slice(1)) {
      const sub = runArgusPreflightSync(targetDir, {
        ...options,
        checks: [check],
        inputs: { [key]: additionalTarget },
      });
      checksRun.push(...sub.checksRun);
      mergedBlocking.push(...sub.blockingIssues);
      mergedWarnings.push(...sub.warnings);
    }
  }

  const blockingIssues = dedupeIssues(mergedBlocking);
  const warnings = dedupeIssues(mergedWarnings);
  const strict = options.strict === true;
  const pass = blockingIssues.length === 0 && (!strict || warnings.length === 0);
  return {
    ...baseReport,
    pass,
    score: computeScore(blockingIssues.length, warnings.length),
    elapsedMs: Math.round((performance.now() - startedAt) * 100) / 100,
    checksRun,
    blockingIssues,
    warnings,
    modifiedFiles: normalizedModified,
    routedChecks: combined,
    unmatchedFiles: plan.unmatchedFiles,
    missingFiles: plan.missingFiles,
  };
}
