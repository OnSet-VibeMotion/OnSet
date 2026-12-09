/**
 * 项目内品牌片头/片尾的干净正片路径隔离、崩溃恢复（含备份归属校验）与无锁暂存事务。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { rejectSymlinkPath } from '../project';
import { contained } from '../scene';
import {
  assertReceiptPathSafe,
  type BumperReceiptStore,
  readReceiptStore,
  sha256FileSync,
  withProjectBumperLock,
  writeBumperReceipt,
  writeReceiptStore,
} from './receipt';
import { type BumperReceipt, BumperVersion } from './types';

const BackupFilePattern = /^\.bumper-prev-[0-9a-f]{12}\.mp4$/;

/** 为任意规范化目标路径生成无碰撞的干净正片文件名（避免 exports/cut.mp4 与 exports__cut.mp4 冲突）。 */
export function cleanSourceNameFor(normRel: string): string {
  const hash = crypto.createHash('sha256').update(normRel).digest('hex').slice(0, 16);
  const stem = path
    .basename(normRel, path.extname(normRel))
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .slice(0, 32);
  return `${stem || 'video'}-${hash}.mp4`;
}

export function resolveContainedCleanSource(realRoot: string, cleanRel: string): string | null {
  if (!cleanRel || path.isAbsolute(cleanRel)) return null;
  try {
    const cleanDir = path.join(realRoot, 'production', '.brand-bumper-source');
    const cleanAbs = contained(realRoot, cleanRel, '干净正片副本');
    rejectSymlinkPath(realRoot, cleanAbs);
    const relFromCleanDir = path.relative(cleanDir, cleanAbs);
    if (
      !relFromCleanDir ||
      relFromCleanDir === '..' ||
      relFromCleanDir.startsWith('..' + path.sep) ||
      path.isAbsolute(relFromCleanDir)
    ) {
      return null;
    }
    return cleanAbs;
  } catch {
    return null;
  }
}

/** 仅在 backup_rel 严格属于同目录事务备份命名且（如有 prev_output_sha256）内容匹配时才信任它。 */
function resolveOwnedBackupPath(
  realRoot: string,
  targetAbs: string,
  backupRel: string,
  expectedSha?: string,
): string | null {
  if (typeof backupRel !== 'string' || backupRel === '' || path.isAbsolute(backupRel)) return null;
  try {
    const candidate = contained(realRoot, backupRel, '备份成片');
    rejectSymlinkPath(realRoot, candidate);
    if (path.dirname(candidate) !== path.dirname(targetAbs)) return null;
    if (!BackupFilePattern.test(path.basename(candidate))) return null;
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;
    if (expectedSha && sha256FileSync(candidate) !== expectedSha) return null;
    return candidate;
  } catch {
    return null;
  }
}

/** 恢复上次进程强杀遗留的 pending 品牌提交（需在持有项目品牌锁时调用）。 */
export function recoverPendingCommitUnlocked(realRoot: string, normRel: string, targetAbs: string): BumperReceiptStore {
  const store = readReceiptStore(realRoot);
  const pend = store.pending?.[normRel];
  if (!pend) return store;

  const backupAbs = resolveOwnedBackupPath(realRoot, targetAbs, pend.backup_rel, pend.prev_output_sha256);

  if (!fs.existsSync(targetAbs) && backupAbs) {
    fs.renameSync(backupAbs, targetAbs);
  }

  if (fs.existsSync(targetAbs)) {
    const actualSha = sha256FileSync(targetAbs);
    if (actualSha === pend.next_output_sha256) {
      if (pend.next_receipt) store.targets[normRel] = pend.next_receipt;
      else delete store.targets[normRel];
    }
    // actualSha === prev_output_sha256 时保留原 store.targets[normRel]；其他值按外部改写处理仅清 pending。
  }

  delete store.pending![normRel];
  writeReceiptStore(realRoot, store);
  if (backupAbs) fs.rmSync(backupAbs, { force: true });
  return store;
}

/** 在持有品牌锁时检查并终结指定目标残留的 pending 提交（供 audio_mix 复用分支兜底调用）。 */
export async function recoverProjectBumperPending(
  root: string,
  targetRel: string,
  signal?: AbortSignal,
): Promise<void> {
  const store = readReceiptStore(root);
  const normRel = targetRel.split(path.sep).join('/');
  if (!store.pending?.[normRel]) return;
  await withProjectBumperLock(root, signal, (realRoot) => {
    const targetAbs = contained(realRoot, normRel, '目标成片');
    recoverPendingCommitUnlocked(realRoot, normRel, targetAbs);
  });
}

export interface StagedCleanSource {
  normRel: string;
  cleanRel: string;
  cleanAbs: string;
  cleanSha: string;
  /** 安装干净副本并持久化 pending 提交记录（在替换目标成片之前调用，确保持久化可恢复）。 */
  preparePending(receipt: BumperReceipt, prevOutputSha?: string): void;
  /** 将 pending 终结为正式回执，并尽力清理旧干净副本备份（清理失败不触发回滚）。 */
  finalize(receipt: BumperReceipt): void;
  /** 便捷提交（独立持锁路径用）：安装干净副本并写入正式回执。 */
  commit(receipt: BumperReceipt): void;
  /** 提交失败时回滚干净副本、清除 pending 并清理暂存文件；绝不抛错以免跳过调用方的其他回滚。 */
  rollback(): void;
}

/** 在不重入锁的前提下暂存项目干净正片副本（供 audio_mix 与发布共享同一品牌项目锁）。 */
export function stageProjectBumperCleanSourceUnlocked(
  realRoot: string,
  targetRel: string,
  cleanSourceFile: string,
): StagedCleanSource {
  assertReceiptPathSafe(realRoot);
  const productionDir = path.join(realRoot, 'production');
  rejectSymlinkPath(realRoot, productionDir);
  const cleanDir = path.join(productionDir, '.brand-bumper-source');
  rejectSymlinkPath(realRoot, cleanDir);
  fs.mkdirSync(cleanDir, { recursive: true });
  const normRel = targetRel.split(path.sep).join('/');
  const cleanName = cleanSourceNameFor(normRel);
  const cleanRel = `production/.brand-bumper-source/${cleanName}`;
  const cleanAbs = path.join(cleanDir, cleanName);
  rejectSymlinkPath(realRoot, cleanAbs);

  const suffix = crypto.randomBytes(6).toString('hex');
  const tmpClean = path.join(cleanDir, `.tmp-${suffix}.mp4`);
  const prevBackup = path.join(cleanDir, `.prev-${suffix}.mp4`);
  fs.copyFileSync(cleanSourceFile, tmpClean, fs.constants.COPYFILE_FICLONE);
  const hadPrev = fs.existsSync(cleanAbs);
  if (hadPrev) {
    fs.copyFileSync(cleanAbs, prevBackup, fs.constants.COPYFILE_FICLONE);
  }
  const cleanSha = sha256FileSync(tmpClean);
  let installed = false;
  let pendingWritten = false;

  const cleanupPrevBestEffort = () => {
    if (!hadPrev) return;
    try {
      fs.rmSync(prevBackup, { force: true });
    } catch {
      // 回执已成功落盘；清理旧备份改为非致命收尾
    }
  };

  return {
    normRel,
    cleanRel,
    cleanAbs,
    cleanSha,
    preparePending(receipt: BumperReceipt, prevOutputSha?: string) {
      if (!installed) {
        fs.renameSync(tmpClean, cleanAbs);
        installed = true;
      }
      const store = readReceiptStore(realRoot);
      store.pending = {
        ...store.pending,
        [normRel]: {
          target: normRel,
          clean_source: cleanRel,
          clean_sha256: cleanSha,
          next_output_sha256: receipt.output_sha256,
          ...(prevOutputSha ? { prev_output_sha256: prevOutputSha } : {}),
          next_receipt: receipt,
          backup_rel: '',
        },
      };
      writeReceiptStore(realRoot, store);
      pendingWritten = true;
    },
    finalize(receipt: BumperReceipt) {
      const store = readReceiptStore(realRoot);
      store.targets[normRel] = receipt;
      if (store.pending) delete store.pending[normRel];
      writeReceiptStore(realRoot, store);
      pendingWritten = false;
      cleanupPrevBestEffort();
    },
    commit(receipt: BumperReceipt) {
      if (!installed) {
        fs.renameSync(tmpClean, cleanAbs);
        installed = true;
      }
      writeBumperReceipt(realRoot, receipt);
      cleanupPrevBestEffort();
    },
    rollback() {
      try {
        fs.rmSync(tmpClean, { force: true });
      } catch {
        // never throw during rollback
      }
      if (pendingWritten) {
        try {
          const store = readReceiptStore(realRoot);
          if (store.pending) {
            delete store.pending[normRel];
            writeReceiptStore(realRoot, store);
          }
        } catch {
          // ignore pending cleanup error during rollback
        }
      }
      if (!installed) {
        cleanupPrevBestEffort();
        return;
      }
      if (hadPrev) {
        try {
          if (fs.existsSync(prevBackup)) fs.renameSync(prevBackup, cleanAbs);
        } catch {
          // 恢复旧干净副本失败时保留 prevBackup
        }
      } else {
        try {
          fs.rmSync(cleanAbs, { force: true });
        } catch {
          // 绝不因删除新干净副本失败抛错而跳过调用方的其他回滚
        }
      }
    },
  };
}

/** 保存项目内干净正片副本（CoW）并写入目标回执（独立持锁入口）。 */
export async function recordProjectBumperCleanSource(opts: {
  root: string;
  targetRel: string;
  cleanSourceFile: string;
  outputFile: string;
  brandIntro: boolean;
  brandOutro: boolean;
  introFrames: number;
  outroFrames: number;
  mainFrames: number;
  fps: number;
  widthPx: number;
  heightPx: number;
  signal?: AbortSignal;
}): Promise<void> {
  await withProjectBumperLock(opts.root, opts.signal, (realRoot) => {
    const staged = stageProjectBumperCleanSourceUnlocked(realRoot, opts.targetRel, opts.cleanSourceFile);
    try {
      staged.commit({
        schema: 1,
        version: BumperVersion,
        target: staged.normRel,
        clean_source: staged.cleanRel,
        clean_sha256: staged.cleanSha,
        output_sha256: sha256FileSync(opts.outputFile),
        brand_intro: opts.brandIntro,
        brand_outro: opts.brandOutro,
        intro_frames: opts.introFrames,
        outro_frames: opts.outroFrames,
        main_frames: opts.mainFrames,
        fps: opts.fps,
        width_px: opts.widthPx,
        height_px: opts.heightPx,
      });
    } catch (err) {
      staged.rollback();
      throw err;
    }
  });
}
