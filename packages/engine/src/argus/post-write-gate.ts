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
  unmatchedFiles: string[];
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

  if (base.includes('plan') || base.includes('storyboard')) matched.push('plan-lint');
  if (base.includes('camera') || base.includes('trajectory')) matched.push('camera-math');
  if (base.includes('feet') || base.includes('foot')) matched.push('foot-skate');
  if (base.includes('pose') || base.includes('contact')) matched.push('pose-contact');
  if (base.includes('safe') || base.includes('box')) matched.push('safe-zone');
  if (base.includes('mechanism')) matched.push('cutaway-route');
  return matched;
}

function assignInput(
  inputs: ArgusInputs,
  check: ArgusPreflightCheckName,
  resolvedFile: string | null,
  root: string,
): void {
  if (!resolvedFile) return;
  switch (check) {
    case 'determinism':
      if (!inputs.determinism) {
        const ext = path.extname(resolvedFile).toLowerCase();
        const dir = path.dirname(resolvedFile);
        inputs.determinism = ext === '.html' || ext === '.htm' ? dir : resolvedFile;
      }
      break;
    case 'plan-lint':
      inputs.planLint ??= resolvedFile;
      break;
    case 'safe-zone':
      inputs.safeZone ??= resolvedFile;
      break;
    case 'camera-math':
      inputs.cameraMath ??= resolvedFile;
      break;
    case 'foot-skate':
      inputs.footSkate ??= resolvedFile;
      break;
    case 'pose-contact':
      inputs.poseContact ??= resolvedFile;
      break;
    case 'cutaway-route':
      inputs.cutawayRoute ??= resolvedFile;
      break;
  }
  void root;
}

/** Deterministically map modified file paths to the subset of preflight critics that apply. */
export function routeModifiedFiles(targetDir: string, modifiedFiles: readonly string[]): PostWriteRoutePlan {
  const root = path.resolve(targetDir);
  const checkSet = new Set<ArgusPreflightCheckName>();
  const matchedInputs: ArgusInputs = {};
  const unmatchedFiles: string[] = [];

  for (const raw of modifiedFiles) {
    const matches = matchChecksForPath(raw);
    if (matches.length === 0) {
      unmatchedFiles.push(normalizePosix(raw));
      continue;
    }
    const resolved = resolveCandidateFile(root, raw);
    for (const check of matches) {
      checkSet.add(check);
      assignInput(matchedInputs, check, resolved, root);
    }
  }

  const routedChecks = ArgusPreflightChecks.filter((check) => checkSet.has(check));
  return { routedChecks, matchedInputs, unmatchedFiles };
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
  const plan = routeModifiedFiles(targetDir, modifiedFiles);
  const extra = options.extraChecks ?? [];
  const combined = ArgusPreflightChecks.filter((check) => plan.routedChecks.includes(check) || extra.includes(check));
  const normalizedModified = modifiedFiles.map(normalizePosix);
  const mergedInputs: ArgusInputs = { ...plan.matchedInputs, ...options.inputs };
  const report = runArgusPreflightSync(targetDir, {
    ...options,
    checks: combined,
    inputs: mergedInputs,
  });
  return {
    ...report,
    modifiedFiles: normalizedModified,
    routedChecks: combined,
    unmatchedFiles: plan.unmatchedFiles,
  };
}
