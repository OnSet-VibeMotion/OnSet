/**
 * 项目活动账本（Activity Ledger）：记录每次 Agent / 用户改动的内容寻址快照与行级统计，
 * 并按时间倒序查询条目及回退状态。
 */
import crypto from 'node:crypto';
import { computeLineStats } from './diff';
import {
  canonicalProjectRoot,
  isValidEntryId,
  isValidSha,
  readBlob,
  readDiskFile,
  readManifest,
  resolveProjectFile,
  snapshotBuffer,
  writeManifest,
} from './storage';
import type {
  ActivityEntry,
  ActivityFileEntry,
  ActivityFileStatus,
  ActivityListItem,
  ListActivitiesOptions,
  RecordActivityFileInput,
  RecordActivityInput,
} from './types';

function toBuffer(content: string | Buffer): Buffer {
  return Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
}

function findLatestKnownSha(entries: ActivityEntry[], relPath: string): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const match = entries[i].files.find((f) => f.path === relPath);
    if (match) return match.afterSha;
  }
  return undefined;
}

function generateActivityId(): string {
  return `act-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeFileInput(item: string | RecordActivityFileInput): RecordActivityFileInput {
  return typeof item === 'string' ? { path: item } : item;
}

function buildFileEntry(
  projectRoot: string,
  rawItem: string | RecordActivityFileInput,
  priorEntries: ActivityEntry[],
): ActivityFileEntry {
  const input = normalizeFileInput(rawItem);
  const resolved = resolveProjectFile(projectRoot, input.path);

  let beforeSha: string | undefined;
  let beforeText: string | null = null;
  let beforeExists = false;
  let binary = false;
  let oversized = false;
  let skippedReason: string | undefined;

  if (input.beforeContent !== undefined) {
    if (input.beforeContent !== null) {
      beforeExists = true;
      const snap = snapshotBuffer(projectRoot, resolved.relPath, toBuffer(input.beforeContent));
      if (snap.oversized) {
        oversized = true;
        skippedReason = snap.skippedReason;
      } else if (snap.binary) {
        binary = true;
        skippedReason = snap.skippedReason;
      } else {
        beforeSha = snap.sha;
        beforeText = snap.text ?? '';
      }
    }
  } else if (isValidSha(input.beforeSha)) {
    const blob = readBlob(projectRoot, input.beforeSha);
    if (blob !== null) {
      beforeExists = true;
      beforeSha = input.beforeSha;
      beforeText = blob.toString('utf8');
    }
  } else if (input.status !== 'added') {
    const priorSha = findLatestKnownSha(priorEntries, resolved.relPath);
    if (priorSha) {
      const blob = readBlob(projectRoot, priorSha);
      if (blob !== null) {
        beforeExists = true;
        beforeSha = priorSha;
        beforeText = blob.toString('utf8');
      }
    }
  }

  let afterSha: string | undefined;
  let afterText: string | null = null;
  let afterExists = false;

  if (input.afterContent !== undefined) {
    if (input.afterContent !== null) {
      afterExists = true;
      const snap = snapshotBuffer(projectRoot, resolved.relPath, toBuffer(input.afterContent));
      if (snap.oversized) {
        oversized = true;
        skippedReason = snap.skippedReason;
      } else if (snap.binary) {
        binary = true;
        skippedReason = snap.skippedReason;
      } else {
        afterSha = snap.sha;
        afterText = snap.text ?? '';
      }
    }
  } else if (isValidSha(input.afterSha)) {
    const blob = readBlob(projectRoot, input.afterSha);
    if (blob !== null) {
      afterExists = true;
      afterSha = input.afterSha;
      afterText = blob.toString('utf8');
    }
  } else if (input.status !== 'deleted') {
    const disk = readDiskFile(resolved.absPath);
    if (disk.exists) {
      afterExists = true;
      if (disk.oversized) {
        oversized = true;
        skippedReason = 'oversized';
      } else if (disk.data) {
        const snap = snapshotBuffer(projectRoot, resolved.relPath, disk.data);
        if (snap.oversized) {
          oversized = true;
          skippedReason = snap.skippedReason;
        } else if (snap.binary) {
          binary = true;
          skippedReason = snap.skippedReason;
        } else {
          afterSha = snap.sha;
          afterText = snap.text ?? '';
        }
      }
    }
  }

  let status: ActivityFileStatus;
  if (input.status) {
    status = input.status;
  } else if (!beforeExists && afterExists) {
    status = 'added';
  } else if (beforeExists && !afterExists) {
    status = 'deleted';
  } else {
    status = 'modified';
  }

  const stats = binary || oversized ? { linesAdded: 0, linesRemoved: 0 } : computeLineStats(beforeText, afterText);

  const entry: ActivityFileEntry = {
    path: resolved.relPath,
    status,
    linesAdded: stats.linesAdded,
    linesRemoved: stats.linesRemoved,
  };
  if (beforeSha && !binary && !oversized) entry.beforeSha = beforeSha;
  if (afterSha && !binary && !oversized) entry.afterSha = afterSha;
  if (binary) entry.binary = true;
  if (oversized) entry.oversized = true;
  if (skippedReason) entry.skippedReason = skippedReason;
  return entry;
}

export function isFileRollbackable(file: ActivityFileEntry): boolean {
  if (file.binary || file.oversized) return false;
  if (file.status === 'added') return Boolean(file.afterSha);
  if (file.status === 'deleted') return Boolean(file.beforeSha);
  return Boolean(file.beforeSha && file.afterSha);
}

export function recordActivity(projectDir: string, input: RecordActivityInput): ActivityEntry {
  const projectRoot = canonicalProjectRoot(projectDir);
  const actor = (input.actor ?? '').trim() || 'agent';
  const action = (input.action ?? '').trim();
  if (!action) {
    throw new Error('活动记录缺少 action 字段');
  }
  const summary = (input.summary ?? '').trim() || action;
  if (!Array.isArray(input.files)) {
    throw new Error('活动记录缺少 files 数组');
  }

  const id = input.id?.trim() || generateActivityId();
  if (!isValidEntryId(id)) {
    throw new Error(`无效的活动记录 ID：${id}`);
  }

  const manifest = readManifest(projectRoot);
  const files = input.files.map((item) => buildFileEntry(projectRoot, item, manifest.entries));

  const entry: ActivityEntry = {
    id,
    timestamp: input.timestamp?.trim() || new Date().toISOString(),
    actor,
    action,
    summary,
    files,
  };
  if (input.revertedEntryId) entry.revertedEntryId = input.revertedEntryId;

  manifest.entries.push(entry);
  writeManifest(projectRoot, manifest);
  return entry;
}

export function listActivities(projectDir: string, options: ListActivitiesOptions = {}): ActivityListItem[] {
  const manifest = readManifest(projectDir);
  const revertedByMap = new Map<string, string>();
  for (const entry of manifest.entries) {
    if (entry.revertedEntryId) {
      revertedByMap.set(entry.revertedEntryId, entry.id);
    }
  }

  const newestFirst: ActivityListItem[] = [];
  for (let i = manifest.entries.length - 1; i >= 0; i--) {
    const entry = manifest.entries[i];
    const revertedBy = revertedByMap.get(entry.id);
    const hasRollbackableFile = entry.files.some(isFileRollbackable);
    const item: ActivityListItem = {
      ...entry,
      canRollback: !revertedBy && hasRollbackableFile,
    };
    if (revertedBy) item.revertedBy = revertedBy;
    newestFirst.push(item);
  }

  if (options.limit !== undefined && options.limit > 0) {
    return newestFirst.slice(0, Math.floor(options.limit));
  }
  return newestFirst;
}

export function getActivityEntry(projectDir: string, entryId: string): ActivityEntry | undefined {
  if (!isValidEntryId(entryId)) return undefined;
  const manifest = readManifest(projectDir);
  return manifest.entries.find((entry) => entry.id === entryId);
}
