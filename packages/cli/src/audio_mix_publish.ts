import fs from 'node:fs';
import path from 'node:path';
import * as brandbumper from '@onset/engine/brandbumper';
import { atomicWrite } from '@onset/engine/fsutil';
import { goRound } from '@onset/engine/gofmt';
import { marshalIndent } from '@onset/engine/gojson';
import {
  AudioPresent,
  decodedSamples,
  type MasterPeakRepairResult,
  MixOutputs,
  MixSampleRate,
  type Toolchain,
} from '@onset/engine/mediaprobe';
import { maybeRepairCandidatePeak, type PeakRepairQcRecord } from './audio_mix_dsp';

export interface PublishAudioMixOptions {
  root: string;
  audio: string;
  work: string;
  outputNames: readonly string[];
  signal: AbortSignal;
  stitched: brandbumper.StitchBumpersResult | null;
  workCleanCopy: string;
  brandIntro: boolean;
  brandOutro: boolean;
  fps: number;
  widthPx: number;
  heightPx: number;
}

interface PublishTransaction {
  backup: string;
  rollback(): void;
  cleanup(): void;
}

function publishOutputs(audio: string, work: string, outputNames: readonly string[]): PublishTransaction {
  const backup = fs.mkdtempSync(path.join(audio, 'mix-previous-'));
  const moved: string[] = [];
  const installed: string[] = [];

  const rollback = () => {
    let keepBackup = false;
    for (const name of [...installed].reverse()) {
      try {
        fs.renameSync(path.join(audio, name), path.join(work, name));
      } catch {
        keepBackup = true;
      }
    }
    for (const name of [...moved].reverse()) {
      try {
        fs.renameSync(path.join(backup, name), path.join(audio, name));
      } catch {
        keepBackup = true;
      }
    }
    if (!keepBackup) {
      try {
        if (fs.existsSync(backup) && fs.readdirSync(backup).length === 0) fs.rmdirSync(backup);
      } catch {
        // ignore cleanup failure
      }
    }
  };

  try {
    for (const name of outputNames) {
      const target = path.join(audio, name);
      if (!fs.existsSync(target)) continue;
      fs.renameSync(target, path.join(backup, name));
      moved.push(name);
    }
    for (const name of outputNames) {
      fs.renameSync(path.join(work, name), path.join(audio, name));
      installed.push(name);
    }
  } catch (err) {
    rollback();
    throw err;
  }

  return {
    backup,
    rollback,
    cleanup() {
      try {
        if (fs.existsSync(backup) && fs.readdirSync(backup).length === 0) fs.rmdirSync(backup);
      } catch {
        // 回执已提交成功，空备份目录清理失败不触发回滚
      }
    },
  };
}

/**
 * 在同一把项目品牌锁（production/.brand-bumper.lock）内原子提交混音产物、干净正片副本与品牌回执：
 * - 安装带品牌候选前先持久化 pending 提交记录，即使在安装后被强杀也能在下次重试或切换品牌时恢复干净源关系；
 * - 干净源回滚与混音产物回滚彼此独立捕获，避免前者抛错跳过后者；
 * - 提交成功后的空备份目录清理为非致命操作。
 */
export async function publishAudioMixOutputs(opts: PublishAudioMixOptions): Promise<void> {
  const targetRel = 'production/audio/candidate.mp4';
  await brandbumper.withProjectBumperLock(opts.root, opts.signal, (realRoot) => {
    opts.signal.throwIfAborted();
    brandbumper.assertReceiptPathSafe(realRoot);

    const existingCand = path.join(opts.audio, 'candidate.mp4');
    const prevCandSha = fs.existsSync(existingCand) ? brandbumper.sha256FileSync(existingCand) : undefined;
    const staged = opts.stitched
      ? brandbumper.stageProjectBumperCleanSourceUnlocked(realRoot, targetRel, opts.workCleanCopy)
      : null;
    const outputSha = opts.stitched ? brandbumper.sha256FileSync(path.join(opts.work, 'candidate.mp4')) : '';
    const nextReceipt: brandbumper.BumperReceipt | null =
      opts.stitched && staged
        ? {
            schema: 1,
            version: brandbumper.BumperVersion,
            target: staged.normRel,
            clean_source: staged.cleanRel,
            clean_sha256: staged.cleanSha,
            output_sha256: outputSha,
            brand_intro: opts.brandIntro,
            brand_outro: opts.brandOutro,
            intro_frames: opts.stitched.introFrames,
            outro_frames: opts.stitched.outroFrames,
            main_frames: opts.stitched.mainFrames,
            fps: opts.fps,
            width_px: opts.widthPx,
            height_px: opts.heightPx,
          }
        : null;

    let tx: PublishTransaction | null = null;
    try {
      // 安装带品牌候选前先落盘干净副本与 pending 提交记录，确保进程在安装后被强杀仍可恢复。
      if (staged && nextReceipt) {
        staged.preparePending(nextReceipt, prevCandSha);
      }
      tx = publishOutputs(opts.audio, opts.work, opts.outputNames);
      if (staged && nextReceipt) {
        staged.finalize(nextReceipt);
      } else {
        brandbumper.deleteBumperReceipt(realRoot, targetRel);
      }
    } catch (err) {
      try {
        staged?.rollback();
      } catch {
        // 干净源回滚失败绝不阻断混音产物回滚
      }
      try {
        tx?.rollback();
      } catch {
        // ignore secondary rollback failure
      }
      throw err;
    }
    tx?.cleanup();
  });
}

export async function stitchAndVerifyBrandedCandidate(opts: {
  toolchain: Toolchain;
  work: string;
  workCandidate: string;
  workCleanCopy: string;
  fps: number;
  effectiveTruePeakMax: number;
  integratedLUFS: number;
  loudnessTolerance: number;
  fixTruePeak: boolean;
  priorPeakRepair?: MasterPeakRepairResult;
  brandIntro: boolean;
  brandOutro: boolean;
  customBrand?: brandbumper.CustomBrandAsset;
  env: Record<string, string>;
  signature: string;
  report: Record<string, unknown> & {
    total_frames: number;
    target_samples_per_channel: number;
    decoded_samples_per_channel: number;
    integrated_lufs: number;
    true_peak_dbtp: number;
    hints?: string[];
  };
  hashes: (files: readonly string[]) => Promise<string[]>;
  signal?: AbortSignal;
}): Promise<{
  stitched: brandbumper.StitchBumpersResult;
  finalQcRecord: Record<string, unknown>;
  peakRepair?: MasterPeakRepairResult;
}> {
  fs.copyFileSync(opts.workCandidate, opts.workCleanCopy, fs.constants.COPYFILE_FICLONE);
  const workBranded = path.join(opts.work, 'candidate.branded.mp4');
  const stitched = await brandbumper.stitchVideoWithBumpers({
    mainVideo: opts.workCleanCopy,
    dest: workBranded,
    brandIntro: opts.brandIntro,
    brandOutro: opts.brandOutro,
    ...(opts.customBrand ? { customBrand: opts.customBrand } : {}),
    env: opts.env,
    toolchain: opts.toolchain,
    signal: opts.signal,
  });
  const totalFrames = stitched.totalFrames;
  const totalSamples = goRound((totalFrames / opts.fps) * MixSampleRate);
  const verified = opts.toolchain.verify(workBranded, {
    spec: {
      fps: opts.fps,
      frames: totalFrames,
      durationSeconds: totalFrames / opts.fps,
      tolerance: 1 / opts.fps,
      audio: AudioPresent,
      sampleRate: MixSampleRate,
      channels: 2,
    },
    exactFrames: true,
    decode: true,
  });
  const decodedCount = await decodedSamples(opts.toolchain, workBranded, opts.signal);
  const finalLoudness = opts.toolchain.measureProgramLoudness(workBranded);
  const finalProblems = [...verified.problems];
  if (decodedCount < totalSamples || decodedCount - totalSamples >= 2048) {
    finalProblems.push(`品牌拼接后解码采样数不符：期望 ${totalSamples}，实际 ${decodedCount}`);
  }
  if (finalLoudness.true_peak_dbtp > opts.effectiveTruePeakMax) {
    finalProblems.push(`品牌拼接后真峰超标：${finalLoudness.true_peak_dbtp} dBTP`);
  }
  fs.renameSync(workBranded, opts.workCandidate);
  const brandedHints = [...(opts.report.hints ?? [])].filter((msg) => !msg.startsWith('编码后积分响度 '));
  if (Math.abs(finalLoudness.integrated_lufs - opts.integratedLUFS) > opts.loudnessTolerance) {
    brandedHints.push(`编码后积分响度 ${finalLoudness.integrated_lufs} LUFS，目标 ${opts.integratedLUFS} LUFS`);
  }
  const brandedQc: PeakRepairQcRecord = {
    ok: finalProblems.length === 0,
    problems: finalProblems,
    hints: brandedHints,
    integrated_lufs: finalLoudness.integrated_lufs,
    range_lu: finalLoudness.range_lu,
    true_peak_dbtp: finalLoudness.true_peak_dbtp,
    ...(opts.priorPeakRepair ? { peak_repair: opts.priorPeakRepair } : {}),
  };
  const peakRepair = opts.fixTruePeak
    ? await maybeRepairCandidatePeak(opts.toolchain, opts.workCandidate, opts.effectiveTruePeakMax, brandedQc, {
        signal: opts.signal,
        priorRepair: opts.priorPeakRepair,
        integratedLUFS: opts.integratedLUFS,
        loudnessTolerance: opts.loudnessTolerance,
      })
    : opts.priorPeakRepair;
  const finalQcRecord: Record<string, unknown> = {
    ...opts.report,
    ...finalLoudness,
    ...brandedQc,
    total_frames: totalFrames,
    target_samples_per_channel: totalSamples,
    decoded_samples_per_channel: decodedCount,
    brand_intro: opts.brandIntro,
    brand_outro: opts.brandOutro,
    intro_frames: stitched.introFrames,
    outro_frames: stitched.outroFrames,
    program_qc: {
      total_frames: opts.report.total_frames,
      target_samples_per_channel: opts.report.target_samples_per_channel,
      decoded_samples_per_channel: opts.report.decoded_samples_per_channel,
      integrated_lufs: opts.report.integrated_lufs,
      true_peak_dbtp: opts.report.true_peak_dbtp,
    },
  };
  if (!brandedQc.ok) {
    atomicWrite(
      path.join(opts.work, 'machine-qc.json'),
      marshalIndent({
        ...finalQcRecord,
        signature: opts.signature,
        outputs: await opts.hashes(MixOutputs.map((name) => path.join(opts.work, name))),
      }) + '\n',
    );
    throw new Error(brandedQc.problems.join('；'));
  }
  return { stitched, finalQcRecord, peakRepair };
}
