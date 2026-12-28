/**
 * 单步原子撤回（Atomic One-Click Rollback）：
 * 1. 先全量校验路径边界、符号链接守卫与当前磁盘 SHA-256（未传 force 且有外部修改时整体拒绝）；
 * 2. 捕获撤回前磁盘快照，使本次撤回动作本身可审计且可逆；
 * 3. 通过 temp-file + rename 原子写回 beforeSha（或删除新增文件）；
 * 4. 向账本追加一条 action === 'rollback' 且带 revertedEntryId 的新记录。
 */
import fs from 'node:fs';
import { atomicWrite } from '../fsutil';
import { isFileRollbackable, recordActivity } from './ledger';
import {
  canonicalProjectRoot,
  isBinaryBuffer,
  isValidEntryId,
  readBlob,
  readDiskFile,
  readManifest,
  resolveProjectFile,
  sha256Hex,
} from './storage';
import {
  type ActivityFileEntry,
  ActivityNotFoundError,
  type RecordActivityFileInput,
  type RollbackOptions,
  type RollbackResult,
} from './types';

interface PreparedFile {
  file: ActivityFileEntry;
  absPath: string;
  beforeBlob: Buffer | null;
  currentExists: boolean;
  currentData: Buffer | null;
  currentMode: number;
}

function checkConflict(file: ActivityFileEntry, currentExists: boolean, currentData: Buffer | null): boolean {
  if (file.status === 'deleted') {
    return currentExists;
  }
  if (!currentExists || currentData === null) {
    return true;
  }
  return sha256Hex(currentData) !== file.afterSha;
}

export function rollbackActivity(projectDir: string, entryId: string, options: RollbackOptions = {}): RollbackResult {
  if (!isValidEntryId(entryId)) {
    throw new ActivityNotFoundError(entryId);
  }
  const projectRoot = canonicalProjectRoot(projectDir);
  const manifest = readManifest(projectRoot);
  const entry = manifest.entries.find((item) => item.id === entryId);
  if (!entry) {
    throw new ActivityNotFoundError(entryId);
  }

  const prepared: PreparedFile[] = [];
  const conflictedFiles: string[] = [];
  const skippedFiles: string[] = [];

  for (const file of entry.files) {
    const resolved = resolveProjectFile(projectRoot, file.path);
    if (!isFileRollbackable(file)) {
      skippedFiles.push(file.path);
      continue;
    }

    let beforeBlob: Buffer | null = null;
    if (file.status === 'modified' || file.status === 'deleted') {
      beforeBlob = readBlob(projectRoot, file.beforeSha);
      if (beforeBlob === null) {
        throw new Error(`缺少快照内容，无法撤回文件：${file.path}`);
      }
    }

    const disk = readDiskFile(resolved.absPath);
    const currentData = disk.exists && !disk.oversized && disk.data ? disk.data : null;
    if (disk.exists && disk.oversized) {
      conflictedFiles.push(file.path);
    } else if (checkConflict(file, disk.exists, currentData)) {
      conflictedFiles.push(file.path);
    }

    prepared.push({
      file,
      absPath: resolved.absPath,
      beforeBlob,
      currentExists: disk.exists,
      currentData,
      currentMode: disk.mode ?? 0o644,
    });
  }

  if (prepared.length === 0) {
    throw new Error('该活动记录没有可撤回的文本文件快照');
  }

  if (conflictedFiles.length > 0 && !options.force) {
    return {
      ok: false,
      conflict: true,
      conflictedFiles,
      entryId: entry.id,
      skippedFiles,
    };
  }

  const rollbackFileInputs: RecordActivityFileInput[] = [];
  const restoredFiles: string[] = [];

  for (const item of prepared) {
    const safeBeforeContent =
      item.currentData !== null && !isBinaryBuffer(item.file.path, item.currentData) ? item.currentData : null;
    if (item.file.status === 'added') {
      if (item.currentExists) {
        fs.rmSync(item.absPath, { force: true });
      }
      restoredFiles.push(item.file.path);
      rollbackFileInputs.push({
        path: item.file.path,
        status: 'deleted',
        beforeContent: safeBeforeContent,
        afterContent: null,
      });
    } else {
      const targetBody = item.beforeBlob ?? Buffer.alloc(0);
      atomicWrite(item.absPath, targetBody, item.currentMode);
      restoredFiles.push(item.file.path);
      rollbackFileInputs.push({
        path: item.file.path,
        status: item.currentExists ? 'modified' : 'added',
        beforeContent: safeBeforeContent,
        afterSha: item.file.beforeSha,
      });
    }
  }

  const rollbackEntry = recordActivity(projectRoot, {
    actor: options.actor ?? 'user',
    action: 'rollback',
    summary: `撤回：${entry.summary}`,
    files: rollbackFileInputs,
    revertedEntryId: entry.id,
  });

  return {
    ok: true,
    conflict: false,
    conflictedFiles: [],
    entryId: entry.id,
    rollbackEntry,
    restoredFiles,
    skippedFiles,
  };
}
