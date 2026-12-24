import fs from 'node:fs';
import path from 'node:path';

export interface PathSwapEntry {
  staging: string;
  target: string;
}

export interface PathSwap {
  rollback(): void;
  cleanup(): void;
}

type PathKind = 'file' | 'directory';

function pathKind(file: string, label: string): PathKind | undefined {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (stat.isSymbolicLink()) throw new Error(`${label} 不能是符号链接：${file}`);
  if (stat.isFile()) return 'file';
  if (stat.isDirectory()) return 'directory';
  throw new Error(`${label} 必须是常规文件或目录：${file}`);
}

/** Cleanup is best-effort after commit or rollback; retained files are never hidden behind a result/error. */
export function cleanupWithWarning(label: string, cleanup: () => void): void {
  try {
    cleanup();
  } catch (error) {
    process.emitWarning(`${label}：${String(error)}；相关备份或暂存目录已保留`, { code: 'ONSET_MIMIC_CLEANUP' });
  }
}

/** Commit same-parent file/directory swaps together, retaining every old path until cleanup. */
export function swapPaths(entries: readonly PathSwapEntry[]): PathSwap {
  if (entries.length === 0) throw new Error('至少需要一个换位项');
  const parent = path.dirname(entries[0]!.target);
  const backup = fs.mkdtempSync(path.join(parent, '.onset-directory-swap-'));
  const oldMoved = entries.map(() => false);
  const newMoved = entries.map(() => false);
  const restore = (): void => {
    const errors: unknown[] = [];
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]!;
      const failed = path.join(backup, `failed-${i}`);
      const previous = path.join(backup, `previous-${i}`);
      try {
        if (newMoved[i]) {
          fs.renameSync(entry.target, failed);
          newMoved[i] = false;
        }
        if (oldMoved[i]) {
          fs.renameSync(previous, entry.target);
          oldMoved[i] = false;
        }
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) throw new Error(`路径换位回滚失败：${errors.map(String).join('; ')}`, { cause: errors[0] });
  };
  try {
    for (const [index, entry] of entries.entries()) {
      if (path.dirname(entry.target) !== parent) throw new Error('批量换位必须位于同一父目录');
      const stagingKind = pathKind(entry.staging, '暂存路径');
      if (!stagingKind) throw new Error(`暂存路径不存在：${entry.staging}`);
      const target = pathKind(entry.target, '换位目标');
      if (target) {
        if (target !== stagingKind) throw new Error(`换位目标与暂存路径类型不一致：${entry.target}`);
        fs.renameSync(entry.target, path.join(backup, `previous-${index}`));
        oldMoved[index] = true;
      }
    }
    for (const [index, entry] of entries.entries()) {
      fs.renameSync(entry.staging, entry.target);
      newMoved[index] = true;
    }
  } catch (error) {
    try {
      restore();
    } catch (rollbackError) {
      throw new Error(`路径换位失败且无法完整回滚：${String(rollbackError)}`, { cause: error });
    }
    cleanupWithWarning('失败换位的备份清理未完成', () => fs.rmSync(backup, { recursive: true, force: true }));
    throw error;
  }
  let active = true;
  return {
    rollback(): void {
      if (!active) return;
      restore();
      active = false;
    },
    cleanup(): void {
      fs.rmSync(backup, { recursive: true, force: true });
      active = false;
    },
  };
}
