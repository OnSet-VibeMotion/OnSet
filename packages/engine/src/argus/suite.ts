/**
 * Unified Argus white-box critic dispatcher.
 * Runs zero-render pure-CPU preflight checks by default, or full mode including post-render film-scan.
 */
import fs from 'node:fs';
import path from 'node:path';
import { scanFilmFlicker } from '../blender';
import * as determinism from '../determinism';
import {
  type CriticRunResult,
  HtmlExtensions,
  isDirectory,
  isRegularFile,
  JsExtensions,
  runDeterminismCritic,
  runJsonCritic,
  sortedDirEntries,
  toPosixRel,
} from './critics';
import {
  ArgusAllChecks,
  type ArgusCheckName,
  type ArgusCheckSummary,
  type ArgusInputs,
  type ArgusIssue,
  type ArgusMode,
  ArgusPreflightChecks,
  type ArgusSkippedCheck,
  type ArgusSuiteOptions,
  type ArgusSuiteReport,
} from './types';

const PlanCandidates = ['plan.json', 'storyboard.json', 'editorial-plan.json'] as const;
const SafeZoneCandidates = ['safe-zone.json', 'safe-zones.json', 'boxes.json'] as const;
const CameraCandidates = ['camera.json', 'trajectory.json', 'camera-trajectory.json'] as const;
const FeetCandidates = ['feet.json', 'foot-skate.json', 'feet-trajectory.json'] as const;
const PoseCandidates = ['pose-contact.json', 'pose-scene.json', 'pose.json'] as const;
const MechanismCandidates = ['mechanism-spec.json', 'mechanism_spec.json'] as const;
const VideoCandidates = ['final.mp4', 'render.mp4', 'output.mp4', 'candidate.mp4'] as const;
const FrameDirCandidates = ['frames', 'renders'] as const;

function resolveOverride(root: string, raw: string, label: string): string {
  if (!raw || raw.includes('\0')) throw new Error(`Invalid input path for ${label}`);
  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
  if (!fs.existsSync(resolved)) throw new Error(`Input for ${label} does not exist: ${resolved}`);
  return resolved;
}

function firstExistingFile(root: string, candidates: readonly string[]): string | null {
  for (const name of candidates) {
    const full = path.join(root, name);
    if (isRegularFile(full)) return full;
  }
  return null;
}

function hasPngFiles(dir: string): boolean {
  return sortedDirEntries(dir).some((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.png'));
}

function discoverDeterminismTarget(root: string, override?: string): string | null {
  if (override) return resolveOverride(root, override, 'determinism');
  for (const entry of sortedDirEntries(root)) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (HtmlExtensions.has(ext) || JsExtensions.has(ext)) return root;
  }
  return determinism.scan(root).entries.length > 0 ? root : null;
}

function discoverFilmScanTarget(root: string, override?: string): string | null {
  if (override) return resolveOverride(root, override, 'film-scan');
  const preferred = firstExistingFile(root, VideoCandidates);
  if (preferred) return preferred;
  const firstMp4 = sortedDirEntries(root).find((e) => e.isFile() && e.name.toLowerCase().endsWith('.mp4'));
  if (firstMp4) return path.join(root, firstMp4.name);
  for (const name of FrameDirCandidates) {
    const sub = path.join(root, name);
    if (isDirectory(sub) && hasPngFiles(sub)) return sub;
  }
  return hasPngFiles(root) ? root : null;
}

function discoverPreflightTarget(
  check: Exclude<ArgusCheckName, 'film-scan'>,
  root: string,
  inputs: ArgusInputs | undefined,
): string | null {
  switch (check) {
    case 'determinism':
      return discoverDeterminismTarget(root, inputs?.determinism);
    case 'plan-lint':
      return inputs?.planLint ? resolveOverride(root, inputs.planLint, check) : firstExistingFile(root, PlanCandidates);
    case 'safe-zone':
      return inputs?.safeZone
        ? resolveOverride(root, inputs.safeZone, check)
        : firstExistingFile(root, SafeZoneCandidates);
    case 'camera-math':
      return inputs?.cameraMath
        ? resolveOverride(root, inputs.cameraMath, check)
        : firstExistingFile(root, CameraCandidates);
    case 'foot-skate':
      return inputs?.footSkate
        ? resolveOverride(root, inputs.footSkate, check)
        : firstExistingFile(root, FeetCandidates);
    case 'pose-contact':
      return inputs?.poseContact
        ? resolveOverride(root, inputs.poseContact, check)
        : firstExistingFile(root, PoseCandidates);
    case 'cutaway-route':
      return inputs?.cutawayRoute
        ? resolveOverride(root, inputs.cutawayRoute, check)
        : firstExistingFile(root, MechanismCandidates);
  }
}

function computeScore(blockingCount: number, warningCount: number): number {
  return Math.max(0, 100 - blockingCount * 20 - warningCount * 5);
}

function roundMs(ms: number): number {
  return Math.round(ms * 100) / 100;
}

/** Pure-CPU synchronous preflight runner used by both runArgusSuite and runPostWriteGate. */
export function runArgusPreflightSync(
  targetDir: string,
  options: Omit<ArgusSuiteOptions, 'mode'> = {},
): ArgusSuiteReport {
  const startedAt = performance.now();
  const root = path.resolve(targetDir);
  if (!isDirectory(root)) throw new Error(`Argus target directory does not exist: ${root}`);
  const strict = options.strict === true;
  const selected = options.checks ? new Set<ArgusCheckName>(options.checks) : new Set<ArgusCheckName>(ArgusAllChecks);
  const checksRun: ArgusCheckSummary[] = [];
  const skippedChecks: ArgusSkippedCheck[] = [];
  const blockingIssues: ArgusIssue[] = [];
  const warnings: ArgusIssue[] = [];

  for (const check of ArgusPreflightChecks) {
    if (!selected.has(check)) {
      skippedChecks.push({ check, reason: 'excluded by check filter' });
      continue;
    }
    const target = discoverPreflightTarget(check, root, options.inputs);
    if (!target) {
      skippedChecks.push({ check, reason: 'no matching artifact found' });
      continue;
    }
    const checkStart = performance.now();
    let result: CriticRunResult;
    try {
      result =
        check === 'determinism' ? runDeterminismCritic(root, target) : runJsonCritic(check, root, target, options);
    } catch (error) {
      result = {
        pass: false,
        blocking: [
          {
            check,
            severity: 'blocking',
            code: 'invalid_input',
            message: error instanceof Error ? error.message : String(error),
            file: toPosixRel(root, target),
          },
        ],
        warnings: [],
      };
    }
    blockingIssues.push(...result.blocking);
    warnings.push(...result.warnings);
    checksRun.push({
      check,
      pass: result.blocking.length === 0 && (!strict || result.warnings.length === 0),
      source: toPosixRel(root, target),
      elapsedMs: roundMs(performance.now() - checkStart),
      blockingCount: result.blocking.length,
      warningCount: result.warnings.length,
      ...(result.details ? { details: result.details } : {}),
    });
  }

  if (selected.has('film-scan')) {
    skippedChecks.push({ check: 'film-scan', reason: 'preflight mode skips post-render checks' });
  }
  const pass = blockingIssues.length === 0 && (!strict || warnings.length === 0);
  return {
    ok: true,
    targetDir: root,
    mode: 'preflight',
    strict,
    pass,
    score: computeScore(blockingIssues.length, warnings.length),
    elapsedMs: roundMs(performance.now() - startedAt),
    checksRun,
    skippedChecks,
    blockingIssues,
    warnings,
  };
}

/** Run the unified Argus critic suite in zero-render `preflight` (default) or `full` mode. */
export async function runArgusSuite(targetDir: string, options: ArgusSuiteOptions = {}): Promise<ArgusSuiteReport> {
  const mode: ArgusMode = options.mode ?? 'preflight';
  if (mode !== 'preflight' && mode !== 'full') throw new Error(`Unsupported Argus mode: ${String(mode)}`);
  const startedAt = performance.now();
  const base = runArgusPreflightSync(targetDir, options);
  if (mode === 'preflight') return base;

  const selected = options.checks ? new Set<ArgusCheckName>(options.checks) : new Set<ArgusCheckName>(ArgusAllChecks);
  const skippedChecks = base.skippedChecks.filter((entry) => entry.check !== 'film-scan');
  const checksRun = [...base.checksRun];
  const blockingIssues = [...base.blockingIssues];
  const warnings = [...base.warnings];

  if (!selected.has('film-scan')) {
    skippedChecks.push({ check: 'film-scan', reason: 'excluded by check filter' });
  } else {
    const mediaTarget = discoverFilmScanTarget(base.targetDir, options.inputs?.filmScan);
    if (!mediaTarget) {
      skippedChecks.push({ check: 'film-scan', reason: 'no rendered video or PNG frame sequence found' });
    } else {
      const checkStart = performance.now();
      const rel = toPosixRel(base.targetDir, mediaTarget);
      const scanSignal = options.signal ?? options.filmScan?.signal;
      try {
        const scanReport = await scanFilmFlicker(mediaTarget, {
          ...options.filmScan,
          ...(scanSignal ? { signal: scanSignal } : {}),
        });
        const issues: ArgusIssue[] = scanReport.suspicious_frames.map((frameNum) => {
          const entry = scanReport.frames.find((f) => f.frame === frameNum);
          const reasons = entry?.reasons.join(', ') || 'flicker';
          return {
            check: 'film-scan',
            severity: 'blocking',
            code: 'flicker',
            message: `Suspicious flicker on frame ${frameNum} (${reasons})`,
            file: rel,
            frame: frameNum,
          };
        });
        blockingIssues.push(...issues);
        checksRun.push({
          check: 'film-scan',
          pass: issues.length === 0,
          source: rel,
          elapsedMs: roundMs(performance.now() - checkStart),
          blockingCount: issues.length,
          warningCount: 0,
          details: {
            inputKind: scanReport.input_kind,
            frameCount: scanReport.frame_count,
            suspiciousFrames: scanReport.suspicious_frames,
          },
        });
      } catch (error) {
        if (scanSignal?.aborted) throw error;
        blockingIssues.push({
          check: 'film-scan',
          severity: 'blocking',
          code: 'film_scan_error',
          message: error instanceof Error ? error.message : String(error),
          file: rel,
        });
        checksRun.push({
          check: 'film-scan',
          pass: false,
          source: rel,
          elapsedMs: roundMs(performance.now() - checkStart),
          blockingCount: 1,
          warningCount: 0,
        });
      }
    }
  }

  const strict = options.strict === true;
  const pass = blockingIssues.length === 0 && (!strict || warnings.length === 0);
  return {
    ok: true,
    targetDir: base.targetDir,
    mode: 'full',
    strict,
    pass,
    score: computeScore(blockingIssues.length, warnings.length),
    elapsedMs: roundMs(performance.now() - startedAt),
    checksRun,
    skippedChecks,
    blockingIssues,
    warnings,
  };
}
