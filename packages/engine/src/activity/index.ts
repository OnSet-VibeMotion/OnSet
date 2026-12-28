/**
 * 项目 Agent 活动账本、纯 TS 统一差异与原子单步撤回引擎公开出口。
 */
export { computeLineStats, computeUnifiedDiff, getActivityDiff, splitTextLines } from './diff';
export { getActivityEntry, isFileRollbackable, listActivities, recordActivity } from './ledger';
export { rollbackActivity } from './rollback';
export { activityDir, canonicalProjectRoot, isValidEntryId, resolveProjectFile, sha256Hex } from './storage';
export {
  type ActivityDiffResult,
  type ActivityEntry,
  type ActivityFileEntry,
  type ActivityFileStatus,
  type ActivityListItem,
  type ActivityManifest,
  ActivityNotFoundError,
  ActivityPathError,
  DEFAULT_DIFF_CONTEXT_LINES,
  DEFAULT_MAX_DIFF_LINES,
  type DiffHunk,
  type DiffLine,
  type ListActivitiesOptions,
  MAX_SNAPSHOT_BYTES,
  type RecordActivityFileInput,
  type RecordActivityInput,
  type RollbackOptions,
  type RollbackResult,
  type UnifiedDiffOptions,
  type UnifiedDiffResult,
} from './types';
