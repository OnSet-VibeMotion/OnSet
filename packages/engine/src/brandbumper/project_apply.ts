/**
 * 项目内成片的品牌片头/片尾路径安全校验与原子切换应用。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import {
  newToolchain,
  probeBumperStreamLayout,
  removeBumperSidecar,
  type Toolchain,
  writeBumperSidecar,
} from '../mediaprobe';
import { rejectSymlinkPath } from '../project';
import { contained } from '../scene';
import { cleanSourceNameFor, recoverPendingCommitUnlocked, resolveContainedCleanSource } from './clean_source';
import type { CustomBrandAsset } from './logo_analyze';
import {
  assertReceiptPathSafe,
  readReceiptStore,
  sha256FileSync,
  withProjectBumperLock,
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

export interface ApplyProjectBumpersOptions {
  root: string;
  /** 相对于项目根的目标视频路径（如 final.mp4 或 production/audio/candidate.mp4）。 */
  targetRel: string;
  brandIntro: boolean;
  brandOutro: boolean;
  customBrand?: CustomBrandAsset;
  env?: Record<string, string>;
  toolchain?: Toolchain;
  browserPath?: string;
  signal?: AbortSignal;
  renderFrames?: EnsureBumperOptions['renderFrames'];
}

/**
 * 在已有项目成片上安全、串行、幂等地应用/切换品牌片头与片尾。
 */
export async function applyProjectBrandBumpers(opts: ApplyProjectBumpersOptions): Promise<StitchBumpersResult> {
  const pre = resolveContainedTargetPath(opts.root, opts.targetRel, false);
  if (pre.normRel === 'production/silent-master.mp4') {
    throw new Error('不能对项目静音母版 production/silent-master.mp4 拼接品牌片头/片尾；请对成片或候选成片应用');
  }
  return withProjectBumperLock(pre.realRoot, opts.signal, async (realRoot) => {
    const store = recoverPendingCommitUnlocked(realRoot, pre.normRel, pre.targetAbs);
    const { targetAbs, normRel } = resolveContainedVideoTarget(realRoot, opts.targetRel);
    assertReceiptPathSafe(realRoot);

    const cleanDir = path.join(realRoot, 'production', '.brand-bumper-source');
    rejectSymlinkPath(realRoot, cleanDir);
    const cleanName = cleanSourceNameFor(normRel);
    const cleanRel = `production/.brand-bumper-source/${cleanName}`;
    const cleanAbs = path.join(cleanDir, cleanName);
    rejectSymlinkPath(realRoot, cleanAbs);

    const currentSha = sha256FileSync(targetAbs);
    const directPrev = store.targets[normRel] ?? null;
    // 查找当前目标或同项目内字节相同的已登记品牌成片（例如用户将带片头的 candidate.mp4 复制为 final.mp4）。
    const matchedRegistered =
      directPrev && directPrev.output_sha256 === currentSha
        ? directPrev
        : (Object.values(store.targets).find(
            (r) => (r.brand_intro || r.brand_outro) && r.output_sha256 === currentSha,
          ) ?? null);

    let cleanSha = currentSha;
    if (matchedRegistered) {
      const registeredCleanAbs = resolveContainedCleanSource(realRoot, matchedRegistered.clean_source);
      if (
        !registeredCleanAbs ||
        !fs.existsSync(registeredCleanAbs) ||
        sha256FileSync(registeredCleanAbs) !== matchedRegistered.clean_sha256
      ) {
        throw new Error(
          `目标成片已包含品牌片头/片尾，但对应的干净正片副本缺失或已损坏（${matchedRegistered.clean_source}），无法安全切换；请重新混音或提供未拼接品牌的原始成片`,
        );
      }
      if (path.resolve(registeredCleanAbs) !== path.resolve(cleanAbs)) {
        fs.mkdirSync(cleanDir, { recursive: true });
        const tmpClean = path.join(cleanDir, `.tmp-${crypto.randomBytes(6).toString('hex')}.mp4`);
        fs.copyFileSync(registeredCleanAbs, tmpClean, fs.constants.COPYFILE_FICLONE);
        fs.renameSync(tmpClean, cleanAbs);
      }
      cleanSha = matchedRegistered.clean_sha256;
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
        ...(opts.customBrand ? { customBrand: opts.customBrand } : {}),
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
      fs.copyFileSync(targetAbs, backupOut, fs.constants.COPYFILE_FICLONE);
      const commitStore = readReceiptStore(realRoot);
      const prevTargetReceipt = commitStore.targets[normRel];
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

      try {
        fs.renameSync(tmpOut, targetAbs);
        if (nextReceipt) commitStore.targets[normRel] = nextReceipt;
        else delete commitStore.targets[normRel];
        delete commitStore.pending[normRel];
        writeReceiptStore(realRoot, commitStore);
        if (nextReceipt) {
          writeBumperSidecar(targetAbs, {
            video_sha256: outSha,
            fps: nextReceipt.fps,
            intro_frames: nextReceipt.intro_frames,
            outro_frames: nextReceipt.outro_frames,
            main_frames: nextReceipt.main_frames,
            total_frames: result.totalFrames,
          });
        } else {
          removeBumperSidecar(targetAbs);
        }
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
            // 下次重试进入 recoverPendingCommitUnlocked 时会按 prev_output_sha256 清理 pending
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
