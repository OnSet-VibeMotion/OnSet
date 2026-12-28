/**
 * Bounded post-AAC true-peak auto-repair coordination for audio_mix:
 * - shares attempt and total-attenuation budgets across program & branded stages;
 * - merges repair records without losing prior attempts;
 * - re-measures loudness and refreshes problems/hints after candidate replacement.
 */
import {
  type MasterPeakRepairResult,
  MaxMasterPeakAttenuationDb,
  MaxMasterPeakRepairAttempts,
  repairMasterTruePeak,
  type Toolchain,
} from '@onset/engine/mediaprobe';

const LoudnessHintPrefix = '编码后积分响度 ';
const round4 = (v: number): number => Number(v.toFixed(4));

export interface PeakRepairQcRecord {
  ok: boolean;
  problems: string[];
  hints?: string[];
  integrated_lufs?: number;
  range_lu?: number;
  true_peak_dbtp: number;
  peak_repair?: MasterPeakRepairResult;
}

/** 合并节目阶段与品牌阶段的真峰修整记录，保留已消耗预算、尝试列表与最终峰值。 */
export function mergePeakRepairResults(
  prior: MasterPeakRepairResult | undefined,
  current: MasterPeakRepairResult,
): MasterPeakRepairResult {
  if (!prior || (prior.attempts.length === 0 && !prior.repaired)) return current;
  const mergedAttempts = [
    ...prior.attempts,
    ...current.attempts.map((item, idx) => ({ ...item, attempt: prior.attempts.length + idx + 1 })),
  ];
  const totalAttenuation = round4(prior.total_attenuation_db + current.total_attenuation_db);
  const repaired = prior.repaired || current.repaired;
  const status: MasterPeakRepairResult['status'] =
    current.attempts.length > 0 || current.status === 'budget_exhausted'
      ? current.status
      : current.ok && repaired
        ? 'repaired'
        : current.ok
          ? 'within_ceiling'
          : prior.status;
  return {
    ok: current.ok,
    repaired,
    kept_original: !repaired,
    status,
    ceiling_dbtp: current.ceiling_dbtp,
    initial_true_peak_dbtp: prior.initial_true_peak_dbtp,
    final_true_peak_dbtp: current.final_true_peak_dbtp,
    total_attenuation_db: totalAttenuation,
    attempts: mergedAttempts,
  };
}

function refreshLoudnessHints(
  hints: string[] | undefined,
  integratedLufs: number,
  targetLufs: number | undefined,
  tolerance: number | undefined,
): string[] | undefined {
  if (targetLufs === undefined || tolerance === undefined) return hints;
  const kept = (hints ?? []).filter((msg) => !msg.startsWith(LoudnessHintPrefix));
  if (Math.abs(integratedLufs - targetLufs) > tolerance) {
    kept.push(`${LoudnessHintPrefix}${integratedLufs} LUFS，目标 ${targetLufs} LUFS`);
  }
  return kept;
}

/** 若启用 --fix-true-peak，对编码后候选成片执行有界仅音轨真峰自动修整，共享命令预算并重测响度。 */
export async function maybeRepairCandidatePeak(
  toolchain: Toolchain,
  candidatePath: string,
  ceilingDbtp: number,
  qcRecord: PeakRepairQcRecord,
  options: {
    signal?: AbortSignal;
    priorRepair?: MasterPeakRepairResult;
    integratedLUFS?: number;
    loudnessTolerance?: number;
    maxAttempts?: number;
    maxTotalAttenuationDb?: number;
  } = {},
): Promise<MasterPeakRepairResult> {
  const maxAttemptsCap = options.maxAttempts ?? MaxMasterPeakRepairAttempts;
  const maxTotalCap = options.maxTotalAttenuationDb ?? MaxMasterPeakAttenuationDb;
  const usedAttempts = options.priorRepair?.attempts.length ?? 0;
  const usedAttenuation = options.priorRepair?.total_attenuation_db ?? 0;
  const remainingAttempts = maxAttemptsCap - usedAttempts;
  const remainingTotal = round4(maxTotalCap - usedAttenuation);

  let stageRepair: MasterPeakRepairResult;
  if (qcRecord.true_peak_dbtp <= ceilingDbtp) {
    stageRepair = {
      ok: true,
      repaired: false,
      kept_original: true,
      status: 'within_ceiling',
      ceiling_dbtp: ceilingDbtp,
      initial_true_peak_dbtp: qcRecord.true_peak_dbtp,
      final_true_peak_dbtp: qcRecord.true_peak_dbtp,
      total_attenuation_db: 0,
      attempts: [],
    };
  } else if (remainingAttempts < 1 || remainingTotal <= 1e-6) {
    stageRepair = {
      ok: false,
      repaired: false,
      kept_original: true,
      status: 'budget_exhausted',
      ceiling_dbtp: ceilingDbtp,
      initial_true_peak_dbtp: qcRecord.true_peak_dbtp,
      final_true_peak_dbtp: qcRecord.true_peak_dbtp,
      total_attenuation_db: 0,
      attempts: [],
    };
  } else {
    stageRepair = await repairMasterTruePeak(toolchain, candidatePath, {
      ceilingDbtp,
      maxAttempts: remainingAttempts,
      maxTotalAttenuationDb: remainingTotal,
      signal: options.signal,
    });
  }

  const merged = mergePeakRepairResults(options.priorRepair, stageRepair);
  qcRecord.peak_repair = merged;
  if (stageRepair.repaired) {
    const remeasured = toolchain.measureProgramLoudness(candidatePath);
    qcRecord.integrated_lufs = remeasured.integrated_lufs;
    qcRecord.range_lu = remeasured.range_lu;
    qcRecord.true_peak_dbtp = Math.max(stageRepair.final_true_peak_dbtp, remeasured.true_peak_dbtp);
    qcRecord.hints = refreshLoudnessHints(
      qcRecord.hints,
      remeasured.integrated_lufs,
      options.integratedLUFS,
      options.loudnessTolerance,
    );
  }
  const peakOk = stageRepair.ok && qcRecord.true_peak_dbtp <= ceilingDbtp;
  merged.ok = peakOk;
  if (peakOk) {
    qcRecord.problems = qcRecord.problems.filter((msg) => !msg.includes('真峰超标'));
  } else if (!qcRecord.problems.some((msg) => msg.includes('真峰超标'))) {
    qcRecord.problems.push(`编码后真峰超标：${qcRecord.true_peak_dbtp} dBTP（${merged.status}）`);
  }
  qcRecord.ok = qcRecord.problems.length === 0;
  return merged;
}
