/**
 * 项目内成片的品牌片头/片尾路径安全校验、崩溃恢复、干净正片暂存与原子提交/回滚。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import { newToolchain, probeBumperStreamLayout, type Toolchain } from '../mediaprobe';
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
import type { EnsureBumperOptions } from './render';
import { type StitchBumpersResult, stitchVideoWithBumpers } from './stitch';
import { type BumperReceipt, BumperVersion } from './types';

function resolveContainedTargetPath(
  root: string,
  targetRel: string,
  requireExists: boolean,
): { realRoot: string; targetAbs: string; normRel: string } {
  const realRoot = fs.realpathSync(root);
  if (path.isAbsolute(targetRel)) {
    throw new Error(`目标成片必须使用项目相对路径：${targetRel}`);
  }
  const targetAbs = contained(realRoot, targetRel, '目标成片');
  rejectSymlinkPath(realRoot, targetAbs);
  if (requireExists) {
    if (!fs.existsSync(targetAbs) || !fs.statSync(targetAbs).isFile()) {
      throw new Error(`找不到目标成片：${targetRel}`);
    }
    const realTarget = fs.realpathSync(targetAbs);
    const rel = path.relative(realRoot, realTarget);
    if (rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      throw new Error(`目标成片超出项目目录边界：${targetRel}`);
    }
    return { realRoot, targetAbs: realTarget, normRel: rel.split(path.sep).join('/') };
  }
  const rel = path.relative(realRoot, targetAbs);
  if (rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error(`目标成片超出项目目录边界：${targetRel}`);
  }
  return { realRoot, targetAbs, normRel: rel.split(path.sep).join('/') };
}

/** 校验目标视频路径位于项目根内且不含越界符号链接，返回真实绝对路径与规范化 POSIX 相对路径。 */
export function resolveContainedVideoTarget(
  root: string,
  targetRel: string,
): { realRoot: string; targetAbs: string; normRel: string } {
  return resolveContainedTargetPath(root, targetRel, true);
}

/** 恢复上次进程强杀遗留的 pending 品牌提交（需在持有项目品牌锁时调用）。 */
function recoverPendingCommit(realRoot: string, normRel: string, targetAbs: string): BumperReceiptStore {
  const store = readReceiptStore(realRoot);
  const pend = store.pending?.[normRel];
  if (!pend) return store;

  let backupAbs: string | null = null;
  if (typeof pend.backup_rel === 'string' && pend.backup_rel !== '' && !path.isAbsolute(pend.backup_rel)) {
    try {
      const candidate = contained(realRoot, pend.backup_rel, '备份成片');
      rejectSymlinkPath(realRoot, candidate);
      backupAbs = candidate;
    } catch {
      backupAbs = null;
    }
  }

  if (!fs.existsSync(targetAbs) && backupAbs && fs.existsSync(backupAbs)) {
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

export interface StagedCleanSource {
  normRel: string;
  cleanRel: string;
  cleanAbs: string;
  cleanSha: string;
  /** 将暂存的干净副本落盘并写入品牌回执（需在持有项目品牌锁时调用）。 */
  commit(receipt: BumperReceipt): void;
  /** 提交失败时回滚干净副本并清理暂存文件；若恢复旧副本失败则保留备份不删。 */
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
  const cleanName = normRel.replace(/[\\/]/g, '__');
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

  return {
    normRel,
    cleanRel,
    cleanAbs,
    cleanSha,
    commit(receipt: BumperReceipt) {
      fs.renameSync(tmpClean, cleanAbs);
      installed = true;
      writeBumperReceipt(realRoot, receipt);
      // 回执已成功落盘；清理旧备份改为非致命收尾，避免清理失败误触发回滚导致旧候选与新回执失配。
      if (hadPrev) {
        try {
          fs.rmSync(prevBackup, { force: true });
        } catch {
          // ignore best-effort backup cleanup failure
        }
      }
    },
    rollback() {
      fs.rmSync(tmpClean, { force: true });
      if (!installed) {
        if (hadPrev) fs.rmSync(prevBackup, { force: true });
        return;
      }
      if (hadPrev) {
        try {
          if (fs.existsSync(prevBackup)) fs.renameSync(prevBackup, cleanAbs);
        } catch {
          // 恢复旧干净副本失败时保留 prevBackup，避免丢失可恢复数据
        }
      } else {
        fs.rmSync(cleanAbs, { force: true });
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

export interface ApplyProjectBumpersOptions {
  root: string;
  /** 相对于项目根的目标视频路径（如 final.mp4 或 production/audio/candidate.mp4）。 */
  targetRel: string;
  brandIntro: boolean;
  brandOutro: boolean;
  env?: Record<string, string>;
  toolchain?: Toolchain;
  browserPath?: string;
  signal?: AbortSignal;
  renderFrames?: EnsureBumperOptions['renderFrames'];
}

/**
 * 在已有项目成片上安全、串行、幂等地应用/切换品牌片头与片尾：
 * - 严格限制目标视频、干净副本与回执路径位于项目边界内且拒绝越界符号链接；
 * - 全流程持有项目级文件锁（production/.brand-bumper.lock）防止并发进程交错写回执；
 * - 进入临界区先恢复任何进程强杀遗留的 pending 提交，防止已拼装成片被误认作干净源；
 * - 提交阶段先 CoW 备份（不留缺失窗口）并落盘 pending 提交状态，再原子替换成片并终结回执；回滚失败时保留备份不删。
 */
export async function applyProjectBrandBumpers(opts: ApplyProjectBumpersOptions): Promise<StitchBumpersResult> {
  const pre = resolveContainedTargetPath(opts.root, opts.targetRel, false);
  if (pre.normRel === 'production/silent-master.mp4') {
    throw new Error('不能对项目静音母版 production/silent-master.mp4 拼接品牌片头/片尾；请对成片或候选成片应用');
  }
  return withProjectBumperLock(pre.realRoot, opts.signal, async (realRoot) => {
    const store = recoverPendingCommit(realRoot, pre.normRel, pre.targetAbs);
    const { targetAbs, normRel } = resolveContainedVideoTarget(realRoot, opts.targetRel);
    assertReceiptPathSafe(realRoot);

    const cleanDir = path.join(realRoot, 'production', '.brand-bumper-source');
    rejectSymlinkPath(realRoot, cleanDir);
    const cleanName = normRel.replace(/[\\/]/g, '__');
    const cleanRel = `production/.brand-bumper-source/${cleanName}`;
    const cleanAbs = path.join(cleanDir, cleanName);
    rejectSymlinkPath(realRoot, cleanAbs);

    const currentSha = sha256FileSync(targetAbs);
    const prev = store.targets[normRel] ?? null;
    let cleanSha = currentSha;

    if (
      prev &&
      prev.output_sha256 === currentSha &&
      fs.existsSync(cleanAbs) &&
      sha256FileSync(cleanAbs) === prev.clean_sha256
    ) {
      cleanSha = prev.clean_sha256;
    } else {
      fs.mkdirSync(cleanDir, { recursive: true });
      const tmpClean = path.join(cleanDir, `.tmp-${crypto.randomBytes(6).toString('hex')}.mp4`);
      fs.copyFileSync(targetAbs, tmpClean, fs.constants.COPYFILE_FICLONE);
      fs.renameSync(tmpClean, cleanAbs);
      cleanSha = currentSha;
    }

    const suffix = crypto.randomBytes(6).toString('hex');
    const tmpOut = path.join(path.dirname(targetAbs), `.bumper-apply-${suffix}.mp4`);
    const backupOut = path.join(path.dirname(targetAbs), `.bumper-prev-${suffix}.mp4`);
    const backupRel = path.relative(realRoot, backupOut).split(path.sep).join('/');
    const env = opts.env ?? envMap();
    const toolchain = opts.toolchain ?? newToolchain(env);
    let keepBackup = false;
    try {
      const result = await stitchVideoWithBumpers({
        mainVideo: cleanAbs,
        dest: tmpOut,
        brandIntro: opts.brandIntro,
        brandOutro: opts.brandOutro,
        env,
        toolchain,
        browserPath: opts.browserPath,
        signal: opts.signal,
        renderFrames: opts.renderFrames,
      });
      const outSha = sha256FileSync(tmpOut);
      const layout = await probeBumperStreamLayout(toolchain, cleanAbs, opts.signal);
      const nextReceipt: BumperReceipt | null =
        opts.brandIntro || opts.brandOutro
          ? {
              schema: 1,
              version: BumperVersion,
              target: normRel,
              clean_source: cleanRel,
              clean_sha256: cleanSha,
              output_sha256: outSha,
              brand_intro: opts.brandIntro,
              brand_outro: opts.brandOutro,
              intro_frames: result.introFrames,
              outro_frames: result.outroFrames,
              main_frames: result.mainFrames,
              fps: layout.fps,
              width_px: layout.widthPx,
              height_px: layout.heightPx,
            }
          : null;

      opts.signal?.throwIfAborted();
      // CoW 保留旧成片备份（不移除 targetAbs），并落盘 pending 提交状态，保证任意时刻强杀都可恢复。
      fs.copyFileSync(targetAbs, backupOut, fs.constants.COPYFILE_FICLONE);
      const commitStore = readReceiptStore(realRoot);
      commitStore.pending = {
        ...commitStore.pending,
        [normRel]: {
          target: normRel,
          clean_source: cleanRel,
          clean_sha256: cleanSha,
          next_output_sha256: outSha,
          prev_output_sha256: currentSha,
          next_receipt: nextReceipt,
          backup_rel: backupRel,
        },
      };
      writeReceiptStore(realRoot, commitStore);

      const prevTargetReceipt = commitStore.targets[normRel];
      try {
        fs.renameSync(tmpOut, targetAbs);
        if (nextReceipt) commitStore.targets[normRel] = nextReceipt;
        else delete commitStore.targets[normRel];
        delete commitStore.pending[normRel];
        writeReceiptStore(realRoot, commitStore);
      } catch (commitErr) {
        let rollbackOk = false;
        try {
          if (fs.existsSync(backupOut)) {
            fs.renameSync(backupOut, targetAbs);
            rollbackOk = true;
          }
        } catch {
          keepBackup = true;
        }
        if (rollbackOk) {
          try {
            if (prevTargetReceipt) commitStore.targets[normRel] = prevTargetReceipt;
            else delete commitStore.targets[normRel];
            delete commitStore.pending[normRel];
            writeReceiptStore(realRoot, commitStore);
          } catch {
            // 下次重试进入 recoverPendingCommit 时会按 prev_output_sha256 清理 pending
          }
        } else {
          keepBackup = true;
        }
        throw commitErr;
      }
      return { ...result, dest: targetAbs };
    } finally {
      fs.rmSync(tmpOut, { force: true });
      if (!keepBackup) fs.rmSync(backupOut, { force: true });
    }
  });
}
