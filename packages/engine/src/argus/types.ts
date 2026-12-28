import type { FilmScanOptions } from '../blender';
import type { PoseContactOptions } from '../cutaway';
import type { PlanLintOptions, SafeZoneOptions } from '../editorial';
import type { CameraMathOptions, FootSkateOptions } from '../sceneqa';

export type ArgusMode = 'preflight' | 'full';

export const ArgusPreflightChecks = [
  'determinism',
  'plan-lint',
  'safe-zone',
  'camera-math',
  'foot-skate',
  'pose-contact',
  'cutaway-route',
] as const;

export type ArgusPreflightCheckName = (typeof ArgusPreflightChecks)[number];

export const ArgusAllChecks = [...ArgusPreflightChecks, 'film-scan'] as const;

export type ArgusCheckName = (typeof ArgusAllChecks)[number];

export type ArgusIssueSeverity = 'blocking' | 'warning';

export interface ArgusIssue {
  check: ArgusCheckName;
  severity: ArgusIssueSeverity;
  code: string;
  message: string;
  file?: string;
  line?: number;
  frame?: number;
}

export interface ArgusCheckSummary {
  check: ArgusCheckName;
  pass: boolean;
  source: string;
  elapsedMs: number;
  blockingCount: number;
  warningCount: number;
  details?: Record<string, unknown>;
}

export interface ArgusSkippedCheck {
  check: ArgusCheckName;
  reason: string;
}

export interface ArgusInputs {
  determinism?: string;
  planLint?: string;
  safeZone?: string;
  cameraMath?: string;
  footSkate?: string;
  poseContact?: string;
  cutawayRoute?: string;
  filmScan?: string;
}

export interface ArgusSuiteOptions {
  mode?: ArgusMode;
  strict?: boolean;
  checks?: readonly ArgusCheckName[];
  inputs?: ArgusInputs;
  blenderAvailable?: boolean;
  planLint?: PlanLintOptions;
  safeZone?: SafeZoneOptions;
  cameraMath?: CameraMathOptions;
  footSkate?: FootSkateOptions;
  poseContact?: PoseContactOptions;
  filmScan?: FilmScanOptions;
  signal?: AbortSignal;
}

export interface ArgusSuiteReport {
  ok: true;
  targetDir: string;
  mode: ArgusMode;
  strict: boolean;
  pass: boolean;
  score: number;
  elapsedMs: number;
  checksRun: ArgusCheckSummary[];
  skippedChecks: ArgusSkippedCheck[];
  blockingIssues: ArgusIssue[];
  warnings: ArgusIssue[];
}

export interface PostWriteGateOptions extends Omit<ArgusSuiteOptions, 'mode' | 'checks'> {
  extraChecks?: readonly ArgusPreflightCheckName[];
}

export interface PostWriteGateReport extends ArgusSuiteReport {
  modifiedFiles: string[];
  routedChecks: ArgusPreflightCheckName[];
  unmatchedFiles: string[];
  missingFiles: string[];
}

export interface FingerprintFileEntry {
  path: string;
  sha256: string;
}

export interface ShotFingerprint {
  schemaVersion: 1;
  overallHash: string;
  sourceHash: string;
  frameCount: number;
  frameHashes: Record<number, string>;
  files: FingerprintFileEntry[];
  /** Sorted POSIX paths of sample files that contributed at least one frame hash. */
  sampleFiles?: string[];
}

export interface ComputeFingerprintOptions {
  /** Float quantization step for numeric frame samples (default 1e-5). */
  quantizeStep?: number;
  /** Additional directory names to ignore during traversal. */
  ignoreDirs?: readonly string[];
  /** Explicit sample JSON file paths (relative to targetDir). */
  sampleFiles?: readonly string[];
}

export interface FrameWindow {
  startFrame: number;
  endFrame: number;
}

export interface CompareFingerprintOptions {
  allowedWindow?: FrameWindow;
}

export interface FrameDrift {
  frame: number;
  beforeHash: string | null;
  afterHash: string | null;
}

export interface FileDiff {
  path: string;
  status: 'added' | 'removed' | 'modified';
  beforeSha256: string | null;
  afterSha256: string | null;
}

export interface FingerprintComparison {
  ok: true;
  pass: boolean;
  overallChanged: boolean;
  sourceChanged: boolean;
  allowedWindow: FrameWindow | null;
  inWindowChangedFrames: number[];
  outOfWindowDrifts: FrameDrift[];
  fileDiffs: FileDiff[];
  /** File changes that cannot be attributed to in-window frame sample diffs. */
  unattributedFileDiffs: FileDiff[];
  comparedFrameCount: number;
}
