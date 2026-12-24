import fs from 'node:fs';
import path from 'node:path';

export interface DirectorySwapEntry {
  staging: string;
  target: string;
}

export interface DirectorySwap {
  rollback(): void;
  cleanup(): void;
}

function assertRealDirectory(dir: string, label: string): void {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${label} 必须是真实目录：${dir}`);
}

/** Commit same-parent directory swaps together, retaining every old directory until cleanup. */
export function swapDirectories(entries: readonly DirectorySwapEntry[]): DirectorySwap {
  if (entries.length === 0) throw new Error('至少需要一个目录换位项');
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
    if (errors.length > 0) throw new Error(`目录换位回滚失败：${errors.map(String).join('; ')}`, { cause: errors[0] });
  };
  try {
    for (const [index, entry] of entries.entries()) {
      if (path.dirname(entry.target) !== parent) throw new Error('批量目录换位必须位于同一父目录');
      assertRealDirectory(entry.staging, '暂存目录');
      const target = fs.lstatSync(entry.target, { throwIfNoEntry: false });
      if (target) {
        if (target.isSymbolicLink() || !target.isDirectory())
          throw new Error(`换位目标必须是真实目录：${entry.target}`);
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
      fs.rmSync(backup, { recursive: true, force: true });
    } catch (rollbackError) {
      throw new Error(`目录换位失败且无法完整回滚：${String(rollbackError)}`, { cause: error });
    }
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
