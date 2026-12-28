/** 项目活动时间线、纯 TS Unified Diff 与单步原子撤回类型（与 engine/activity & studio/activity_api 对齐）。 */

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

export interface ActivityListResponse {
  projectId: string;
  activities: ActivityListItem[];
}

export interface ActivityDiffLine {
  type: 'context' | 'add' | 'remove';
  prefix: ' ' | '+' | '-';
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface ActivityDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: ActivityDiffLine[];
}

export interface ActivityFileDiff {
  path: string;
  status: ActivityFileStatus;
  linesAdded: number;
  linesRemoved: number;
  hunks: ActivityDiffHunk[];
  truncated: boolean;
  unified: string;
  binary?: boolean;
  oversized?: boolean;
  skippedReason?: string;
}

export interface ActivityDiffResponse {
  entryId: string;
  files: ActivityFileDiff[];
}

export interface RecordActivityFilePayload {
  path: string;
  status?: ActivityFileStatus;
  beforeContent?: string | null;
  afterContent?: string | null;
}

export interface RecordActivityPayload {
  actor: string;
  action: string;
  summary: string;
  files: (string | RecordActivityFilePayload)[];
}

export interface RecordActivityResponse {
  projectId: string;
  entry: ActivityEntry;
}

export interface RollbackActivityResponse {
  ok: boolean;
  conflict: boolean;
  entryId: string;
  conflictedFiles: string[];
  rollbackEntry?: ActivityEntry;
  restoredFiles?: string[];
  skippedFiles?: string[];
}
