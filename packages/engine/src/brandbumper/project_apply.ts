/**
 * 项目内成片的品牌片头/片尾回执（按规范化目标隔离）、路径安全校验、进程级项目锁与原子提交/回滚。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { lockFile } from '../hyperframes';
import { newToolchain, probeBumperStreamLayout, type Toolchain } from '../mediaprobe';
import { rejectSymlinkPath } from '../project';
import { contained } from '../scene';
import type { EnsureBumperOptions } from './render';
import { type StitchBumpersResult, stitchVideoWithBumpers } from './stitch';
import { type BumperReceipt, BumperReceiptRelPath, BumperVersion } from './types';

export function sha256FileSync(file: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (let n = 0; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0; ) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

interface BumperReceiptStore {
  schema: 2;
  targets: Record<string, BumperReceipt>;
}

function readReceiptMap(root: string): Record<string, BumperReceipt> {
  const file = path.join(root, BumperReceiptRelPath);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (raw.schema === 2 && raw.targets && typeof raw.targets === 'object' && !Array.isArray(raw.targets)) {
      const out: Record<string, BumperReceipt> = {};
      for (const [k, v] of Object.entries(raw.targets as Record<string, unknown>)) {
        const rec = v as Partial<BumperReceipt> | null;
        if (rec && rec.schema === 1 && typeof rec.target === 'string' && typeof rec.output_sha256 === 'string') {
          out[k] = rec as BumperReceipt;
        }
      }
      return out;
    }
    // 兼容旧单目标 schema=1
    if (raw.schema === 1 && typeof raw.target === 'string' && typeof raw.output_sha256 === 'string') {
      return { [raw.target]: raw as unknown as BumperReceipt };
    }
  } catch {
    return {};
  }
  return {};
}

function writeReceiptMap(root: string, targets: Record<string, BumperReceipt>): void {
  const receiptAbs = path.join(root, BumperReceiptRelPath);
  rejectSymlinkPath(root, receiptAbs);
  const keys = Object.keys(targets).sort();
  if (keys.length === 0) {
    fs.rmSync(receiptAbs, { force: true });
    return;
  }
  const ordered: Record<string, BumperReceipt> = {};
  for (const k of keys) ordered[k] = targets[k]!;
  const store: BumperReceiptStore = { schema: 2, targets: ordered };
  fs.mkdirSync(path.dirname(receiptAbs), { recursive: true });
  atomicWrite(receiptAbs, marshalIndent(store) + '\n', 0o644);
}

/** 读取指定规范化目标（或任一最新记录）的品牌拼装回执。 */
export function readBumperReceipt(root: string, targetRel?: string): BumperReceipt | null {
  const map = readReceiptMap(root);
  if (targetRel !== undefined) return map[targetRel] ?? null;
  const values = Object.values(map);
  return values.length > 0 ? values[0]! : null;
}

/** 原子写入单条目标回执（保留项目内其他目标的回执记录）。 */
export function writeBumperReceipt(root: string, receipt: BumperReceipt): void {
  const map = readReceiptMap(root);
  map[receipt.target] = receipt;
  writeReceiptMap(root, map);
}

/** 仅删除指定规范化目标的回执记录（不影响项目内其他成片目标）。 */
export function deleteBumperReceipt(root: string, targetRel: string): void {
  const map = readReceiptMap(root);
  if (!Object.hasOwn(map, targetRel)) return;
  delete map[targetRel];
  writeReceiptMap(root, map);
}

/** 按输出 SHA-256 匹配当前项目内任一已登记的品牌片头/片尾产物（含字节相同的副本，如 candidate → final）。 */
export function matchingBumperReceipt(root: string, videoPath: string): BumperReceipt | null {
  const map = readReceiptMap(root);
  const entries = Object.values(map).filter((r) => r.brand_intro || r.brand_outro);
  if (entries.length === 0) return null;
  let actualSha: string;
  try {
    actualSha = sha256FileSync(videoPath);
  } catch {
    return null;
  }
  return entries.find((r) => r.output_sha256 === actualSha) ?? null;
}

/** 校验目标视频路径位于项目根内且不含越界符号链接，返回真实绝对路径与规范化 POSIX 相对路径。 */
export function resolveContainedVideoTarget(
  root: string,
  targetRel: string,
): { realRoot: string; targetAbs: string; normRel: string } {
  const realRoot = fs.realpathSync(root);
  if (path.isAbsolute(targetRel)) {
    throw new Error(`目标成片必须使用项目相对路径：${targetRel}`);
  }
  const targetAbs = contained(realRoot, targetRel, '目标成片');
  rejectSymlinkPath(realRoot, targetAbs);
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

/** 保存项目内干净正片副本（CoW）并写入目标回执（供 audio_mix 原子发布使用）。 */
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
  const realRoot = fs.realpathSync(opts.root);
  const productionDir = path.join(realRoot, 'production');
  rejectSymlinkPath(realRoot, productionDir);
  fs.mkdirSync(productionDir, { recursive: true });
  const unlock = await lockFile(path.join(productionDir, '.brand-bumper.lock'), opts.signal);
  try {
    const cleanDir = path.join(productionDir, '.brand-bumper-source');
    rejectSymlinkPath(realRoot, cleanDir);
    fs.mkdirSync(cleanDir, { recursive: true });
    const normRel = opts.targetRel.split(path.sep).join('/');
    const cleanName = normRel.replace(/[\\/]/g, '__');
    const cleanRel = `production/.brand-bumper-source/${cleanName}`;
    const cleanAbs = path.join(cleanDir, cleanName);
    rejectSymlinkPath(realRoot, cleanAbs);
    const tmpClean = path.join(cleanDir, `.tmp-${crypto.randomBytes(6).toString('hex')}.mp4`);
    fs.copyFileSync(opts.cleanSourceFile, tmpClean, fs.constants.COPYFILE_FICLONE);
    fs.renameSync(tmpClean, cleanAbs);
    writeBumperReceipt(realRoot, {
      schema: 1,
      version: BumperVersion,
      target: normRel,
      clean_source: cleanRel,
      clean_sha256: sha256FileSync(cleanAbs),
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
  } finally {
    unlock();
  }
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
 * - 按规范化相对路径独立保存每个目标的干净副本与回执，切换其他目标绝不覆盖已有干净源；
 * - 提交阶段先准备好回执数据、保留旧成片备份，只有成片与回执均提交成功后才删除备份，失败自动回滚。
 */
export async function applyProjectBrandBumpers(opts: ApplyProjectBumpersOptions): Promise<StitchBumpersResult> {
  const { realRoot, targetAbs, normRel } = resolveContainedVideoTarget(opts.root, opts.targetRel);
  const productionDir = path.join(realRoot, 'production');
  rejectSymlinkPath(realRoot, productionDir);
  fs.mkdirSync(productionDir, { recursive: true });

  const unlock = await lockFile(path.join(productionDir, '.brand-bumper.lock'), opts.signal);
  try {
    const cleanDir = path.join(productionDir, '.brand-bumper-source');
    rejectSymlinkPath(realRoot, cleanDir);
    const cleanName = normRel.replace(/[\\/]/g, '__');
    const cleanRel = `production/.brand-bumper-source/${cleanName}`;
    const cleanAbs = path.join(cleanDir, cleanName);
    rejectSymlinkPath(realRoot, cleanAbs);

    const currentSha = sha256FileSync(targetAbs);
    const prev = readBumperReceipt(realRoot, normRel);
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

    const tmpOut = path.join(path.dirname(targetAbs), `.bumper-apply-${crypto.randomBytes(6).toString('hex')}.mp4`);
    const backupOut = path.join(path.dirname(targetAbs), `.bumper-prev-${crypto.randomBytes(6).toString('hex')}.mp4`);
    const env = opts.env ?? envMap();
    const toolchain = opts.toolchain ?? newToolchain(env);
    const silentOutput = normRel === 'production/silent-master.mp4';
    try {
      const result = await stitchVideoWithBumpers({
        mainVideo: cleanAbs,
        dest: tmpOut,
        brandIntro: opts.brandIntro,
        brandOutro: opts.brandOutro,
        silentOutput,
        env,
        toolchain,
        browserPath: opts.browserPath,
        signal: opts.signal,
        renderFrames: opts.renderFrames,
      });
      // 在替换目标成片之前先算齐回执所需字段，避免中途异常留下无回执的新成片。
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
      fs.renameSync(targetAbs, backupOut);
      try {
        fs.renameSync(tmpOut, targetAbs);
        if (nextReceipt) writeBumperReceipt(realRoot, nextReceipt);
        else deleteBumperReceipt(realRoot, normRel);
      } catch (commitErr) {
        // 成片或回执任一步失败立即回滚旧成片，不留半提交状态。
        try {
          if (fs.existsSync(backupOut)) fs.renameSync(backupOut, targetAbs);
        } catch {
          // ignore secondary rollback failure
        }
        throw commitErr;
      }
      fs.rmSync(backupOut, { force: true });
      return { ...result, dest: targetAbs };
    } finally {
      fs.rmSync(tmpOut, { force: true });
      fs.rmSync(backupOut, { force: true });
    }
  } finally {
    unlock();
  }
}
