/**
 * 项目活动账本（Activity Ledger）、纯 TS 统一差异（Unified Diff）与原子回退类型定义。
 */

export const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_DIFF_LINES = 400;
export const DEFAULT_DIFF_CONTEXT_LINES = 3;

export type ActivityFileStatus = 'added' | 'modified' | 'deleted';

export interface ActivityFileEntry {
  path: string;
  status: ActivityFileStatus;
  beforeSha?: string;
  afterSha?: string;
  linesAdded: number;
  linesRemoved: number;
  binary?: boolean;
  oversized?: boolean;
  skippedReason?: string;
}

export interface ActivityEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  summary: string;
  files: ActivityFileEntry[];
  revertedEntryId?: string;
}

export interface ActivityListItem extends ActivityEntry {
  canRollback: boolean;
  revertedBy?: string;
}

export interface ActivityManifest {
  version: 1;
  entries: ActivityEntry[];
}

export interface RecordActivityFileInput {
  path: string;
  status?: ActivityFileStatus;
  beforeContent?: string | Buffer | null;
  afterContent?: string | Buffer | null;
  beforeSha?: string;
  afterSha?: string;
}

export interface RecordActivityInput {
  actor: string;
  action: string;
  summary: string;
  files: (string | RecordActivityFileInput)[];
  revertedEntryId?: string;
  timestamp?: string;
  id?: string;
}

export interface ListActivitiesOptions {
  limit?: number;
}

export interface DiffLine {
  type: 'context' | 'add' | 'remove';
  prefix: ' ' | '+' | '-';
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: DiffLine[];
}

export interface UnifiedDiffOptions {
  maxLines?: number;
  contextLines?: number;
  status?: ActivityFileStatus;
}

export interface UnifiedDiffResult {
  path: string;
  status: ActivityFileStatus;
  linesAdded: number;
  linesRemoved: number;
  hunks: DiffHunk[];
  truncated: boolean;
  unified: string;
  binary?: boolean;
  oversized?: boolean;
  skippedReason?: string;
}

export interface ActivityDiffResult {
  entryId: string;
  files: UnifiedDiffResult[];
}

export interface RollbackOptions {
  force?: boolean;
  actor?: string;
}

export interface RollbackResult {
  ok: boolean;
  conflict: boolean;
  conflictedFiles: string[];
  entryId: string;
  rollbackEntry?: ActivityEntry;
  restoredFiles?: string[];
  skippedFiles?: string[];
}

export class ActivityPathError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ActivityPathError';
  }
}

export class ActivityNotFoundError extends Error {
  constructor(readonly entryId: string) {
    super(`找不到活动记录：${entryId}`);
    this.name = 'ActivityNotFoundError';
  }
}
