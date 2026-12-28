/** Studio Visual QA HTTP API 类型（与 engine/studio/qa_visual_scan & qa_visual_api 对齐）。 */

export type QaPreflightStatus = 'pass' | 'warn' | 'fail';

export interface QaPreflightIssue {
  check: string;
  severity: 'blocking' | 'warning';
  code: string;
  message: string;
  file?: string;
  line?: number;
  frame?: number;
}

export interface QaPreflightCheckSummary {
  check: string;
  pass: boolean;
  source: string;
  elapsedMs: number;
  blockingCount: number;
  warningCount: number;
}

export interface QaPreflightSkippedCheck {
  check: string;
  reason: string;
}

export interface QaPreflightSummary {
  status: QaPreflightStatus;
  ranAt: string;
  cached: boolean;
  mode: 'preflight' | 'full';
  strict: boolean;
  pass: boolean;
  score: number;
  elapsedMs: number;
  checksRun: QaPreflightCheckSummary[];
  skippedChecks: QaPreflightSkippedCheck[];
  blockingIssues: QaPreflightIssue[];
  warnings: QaPreflightIssue[];
}

export type QaFindingState = 'open' | 'note' | 'repair' | 'dismissed' | 'explained' | 'left';
export type QaFindingSettlementState = 'note' | 'repair' | 'dismissed' | 'explained' | 'left';
export type QaFindingAfterStatus = 'cured' | 'still' | 'unverified';

export interface QaFindingItem {
  id: string;
  source: string;
  shot: string | null;
  frames?: [number, number] | null;
  text: string;
  level: 'report' | 'address';
  state: QaFindingState;
  by: string | null;
  why: string | null;
  version: string | null;
  place?: string;
  note?: string;
  after?: QaFindingAfterStatus;
  after_why?: string;
  at: string;
}

export interface QaFindingsTally {
  total: number;
  open: number;
  settled: number;
  unverified: number;
  allVerifiedAndClosed: boolean;
  byState: Record<QaFindingState, number>;
}

export interface QaFindingsSummary {
  ledgerPath: string;
  exists: boolean;
  closed?: string;
  tally: QaFindingsTally;
  items: QaFindingItem[];
  error?: string;
}

export interface QaArtifactItem {
  path: string;
  url: string;
  name: string;
  size: number;
  mtimeMs: number;
  mimeType: 'image/png' | 'image/jpeg';
  width?: number;
  height?: number;
  sceneId?: string;
}

export interface QaShotLockCrop {
  tag: string;
  path: string;
  url: string;
  box: [number, number, number, number];
}

export interface QaShotLockItem {
  path: string;
  url: string;
  shotId: string;
  pass: boolean;
  budgetS: number;
  rulesOnly: boolean;
  rules: Record<string, boolean>;
  rulesFailed: string[];
  unmeasured: string[];
  timing: Record<string, unknown> | null;
  errors: string[];
  proofMidPath?: string;
  proofMidUrl?: string;
  crops: QaShotLockCrop[];
  mtimeMs: number;
}

export interface QaArtifactsCollection {
  contactSheets: QaArtifactItem[];
  xtSlitScans: QaArtifactItem[];
  tiles: QaArtifactItem[];
  spectrograms: QaArtifactItem[];
  blenderSixView: QaArtifactItem[];
  shotLockReceipts: QaShotLockItem[];
}

export interface QaVisualDiffMetrics {
  largest_block: number;
  mean_block: number;
  mean_pixel: number;
  far_pixels: number;
  flicker: number;
}

export interface QaKeepOrRevertSummary {
  path: string;
  mtimeMs: number;
  verdict: 'keep' | 'revert' | 'noop';
  sameImage: boolean;
  passed: boolean;
  frameCount: number;
  width?: number;
  height?: number;
  metrics: QaVisualDiffMetrics;
  bounds: QaVisualDiffMetrics;
  lumaRatio?: number;
  detailRatio?: number;
  reasons: Array<{ code: string; message: string; measured?: number; threshold?: number }>;
  entryId?: string;
  checkpointId?: string;
  checkpointTarget?: string;
  alreadyReverted?: boolean;
}

export interface QaRollbackTargets {
  latestActivityId?: string;
  latestCheckpointId?: string;
  latestCheckpointTarget?: string;
}

export interface QaSummaryResponse {
  projectId: string;
  preflight: QaPreflightSummary | null;
  findings: QaFindingsSummary;
  artifacts: QaArtifactsCollection;
  keepOrRevert: QaKeepOrRevertSummary | null;
  rollbackTargets: QaRollbackTargets;
}

export interface QaPreflightResponse {
  projectId: string;
  preflight: QaPreflightSummary;
}

export interface QaSettleFindingPayload {
  id: string;
  state: QaFindingSettlementState;
  by?: string;
  why: string;
  note?: string;
  ledgerPath?: string;
}

export interface QaSettleFindingResponse {
  projectId: string;
  ledgerPath: string;
  item: QaFindingItem;
  tally: QaFindingsTally;
}

export interface QaRevertPayload {
  entryId?: string;
  force?: boolean;
  actor?: string;
  checkpointId?: string;
  checkpointTarget?: string;
  workDir?: string;
}

export interface QaRevertReceipt {
  kind: 'activity' | 'blender_checkpoint';
  executed: boolean;
  entryId?: string;
  restoredFiles?: string[];
  skippedFiles?: string[];
  checkpointId?: string;
  target?: string;
  sha256?: string;
  verified?: boolean;
}

export interface QaRevertResponse {
  ok: boolean;
  conflict: boolean;
  projectId?: string;
  entryId?: string;
  conflictedFiles?: string[];
  receipt?: QaRevertReceipt;
  receipts?: QaRevertReceipt[];
}
