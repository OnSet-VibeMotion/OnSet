/**
 * Keep-or-Revert atomic repair gate chaining:
 * - Wave 18A Argus zero-render preflight (`runArgusSuite`),
 * - Wave 18A out-of-window fingerprint check (`compareShotFingerprints`),
 * - Wave 19A 16-bit RGB 5-metric visual diff & same-image short-circuit (`compareVisualDiff`),
 * - Wave 18B atomic activity rollback (`rollbackActivity`) and Wave 17A Blender checkpoint restore (`restoreCheckpoint`).
 *
 * Inspired by NVIDIA NVlabs/nanolize (harness/sched.py:stage_fix & harness/common/ask.py), Apache-2.0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { type RollbackResult, rollbackActivity } from '../activity';
import { listCheckpoints, type RestoreCheckpointResult, restoreCheckpoint } from '../blender/checkpoint';
import { envMap } from '../envutil';
import {
  compareVisualDiff,
  newToolchain,
  type Toolchain,
  type VisualDiffBounds,
  type VisualDiffReport,
} from '../mediaprobe';
import {
  compareShotFingerprints,
  computeShotFingerprint,
  defaultFingerprintPath,
  loadBaselineFingerprint,
  loadShotFingerprint,
} from './fingerprint';
import { runArgusSuite } from './suite';
import type { ArgusSuiteReport, FingerprintComparison, FrameWindow } from './types';

export type KeepOrRevertVerdict = 'keep' | 'revert' | 'noop';

export type KeepOrRevertReasonCode =
  | 'argus_blocking_errors'
  | 'fingerprint_out_of_window_drift'
  | 'excessive_dimming'
  | 'element_drop'
  | 'temporal_flicker'
  | 'visual_bounds_exceeded'
  | 'same_image'
  | 'visual_change_accepted';

export interface KeepOrRevertReason {
  code: KeepOrRevertReasonCode;
  message: string;
  measured?: number;
  threshold?: number;
}

export interface ActivityRollbackReceipt {
  kind: 'activity';
  executed: boolean;
  dryRun: boolean;
  entryId: string;
  result?: RollbackResult;
}

export interface CheckpointRollbackReceipt {
  kind: 'blender_checkpoint';
  executed: boolean;
  dryRun: boolean;
  checkpointId: string;
  target: string;
  result?: RestoreCheckpointResult;
}

export type KeepOrRevertRollbackReceipt = ActivityRollbackReceipt | CheckpointRollbackReceipt;

export interface KeepOrRevertOptions {
  before: string;
  after: string;
  /** Optional allowed frame window `[startFrame, endFrame]` for out-of-window fingerprint check. */
  window?: FrameWindow;
  /** Optional baseline fingerprint path (`'auto'` reads `<dir>/.onset/argus-fingerprints.json`). */
  baselineFingerprint?: string;
  /** Optional Wave 18B activity entry ID to atomically roll back on `'revert'`. */
  revertEntry?: string;
  /** Project root used for `rollbackActivity` (defaults to `targetDir`). */
  projectRoot?: string;
  /** Force activity rollback even if external edits occurred. */
  forceRevert?: boolean;
  /** Optional Wave 17A Blender checkpoint ID to restore on `'revert'`. */
  checkpoint?: string;
  /** Work dir containing `.onset-blender-checkpoints` (defaults to `targetDir`). */
  checkpointWorkDir?: string;
  /** Target `.blend` file to restore (defaults to the matching checkpoint's recorded `source`). */
  checkpointTarget?: string;
  /** Strict Argus preflight (warnings also block). */
  strictArgus?: boolean;
  /** Fail & revert whenever any of the 5 visual diff bounds is exceeded. */
  strictVisualBounds?: boolean;
  visualBounds?: Partial<VisualDiffBounds>;
  /** Minimum allowed `cand_mean_luma / ref_mean_luma` ratio before flagging dimming (default 0.70). */
  minLumaRatio?: number;
  /** Minimum allowed `cand_edge_density / ref_edge_density` ratio before flagging element drop (default 0.70). */
  minDetailRatio?: number;
  /** Max allowed `far_pixels` percent when `strictVisualBounds` is false (default 60.0). */
  maxFarPixelsPct?: number;
  /** Do not execute rollback mutations even when verdict is `'revert'`. */
  dryRun?: boolean;
  env?: Record<string, string | undefined>;
  toolchain?: Toolchain;
  signal?: AbortSignal;
}

export interface KeepOrRevertReport {
  ok: true;
  targetDir: string;
  verdict: KeepOrRevertVerdict;
  reasons: KeepOrRevertReason[];
  argus: ArgusSuiteReport;
  fingerprint?: FingerprintComparison;
  visualDiff: VisualDiffReport;
  rollback?: KeepOrRevertRollbackReceipt;
  rollbacks: KeepOrRevertRollbackReceipt[];
}

export const DefaultMinLumaRatio = 0.7;
export const DefaultMinDetailRatio = 0.7;
export const DefaultMaxFarPixelsPct = 60.0;

function resolveBaseline(targetDir: string, options: KeepOrRevertOptions) {
  const raw = options.baselineFingerprint?.trim();
  if (raw) {
    return raw === 'auto' ? loadBaselineFingerprint(targetDir) : loadShotFingerprint(raw);
  }
  if (options.window && fs.existsSync(defaultFingerprintPath(targetDir))) {
    return loadBaselineFingerprint(targetDir);
  }
  return null;
}

function resolveCheckpointTarget(workDir: string, checkpointId: string, explicitTarget?: string): string {
  if (explicitTarget?.trim()) return explicitTarget.trim();
  const match = listCheckpoints({ workDir }).find(
    (item) =>
      item.id === checkpointId ||
      item.sha256 === checkpointId ||
      (checkpointId.length > 16 && item.sha256.startsWith(checkpointId)),
  );
  if (!match) {
    throw new Error(`找不到对应的 Blender 检查点 ${checkpointId}（workDir=${workDir}）`);
  }
  return match.source;
}

/**
 * Evaluate a repair candidate against its baseline (`before` vs `after`) using Argus preflight,
 * optional out-of-window fingerprint check, and 16-bit RGB 5-metric visual diff with same-image short-circuit.
 * Automatically executes Wave 18B `rollbackActivity` and/or Wave 17A `restoreCheckpoint` when verdict is `'revert'`.
 */
export async function evaluateKeepOrRevert(
  targetDir: string,
  options: KeepOrRevertOptions,
): Promise<KeepOrRevertReport> {
  const root = path.resolve(targetDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`Keep-or-Revert 目标目录不存在：${root}`);
  }
  const minLumaRatio = options.minLumaRatio ?? DefaultMinLumaRatio;
  const minDetailRatio = options.minDetailRatio ?? DefaultMinDetailRatio;
  const maxFarPixelsPct = options.maxFarPixelsPct ?? DefaultMaxFarPixelsPct;
  const reasons: KeepOrRevertReason[] = [];

  // 1. Wave 18A Argus zero-render preflight check
  const argus = await runArgusSuite(root, {
    mode: 'preflight',
    strict: options.strictArgus === true,
    signal: options.signal,
  });
  if (!argus.pass) {
    reasons.push({
      code: 'argus_blocking_errors',
      message: `Argus 预检未通过（blocking=${argus.blockingIssues.length}, warnings=${argus.warnings.length}）`,
      measured: argus.blockingIssues.length,
      threshold: 0,
    });
  }

  // 2. Wave 18A out-of-window fingerprint regression check
  let fingerprint: FingerprintComparison | undefined;
  const baseline = resolveBaseline(root, options);
  if (baseline) {
    const current = computeShotFingerprint(root);
    fingerprint = compareShotFingerprints(baseline, current, {
      ...(options.window ? { allowedWindow: options.window } : {}),
    });
    if (!fingerprint.pass) {
      reasons.push({
        code: 'fingerprint_out_of_window_drift',
        message: `检测到帧窗口外回归漂移（drifts=${fingerprint.outOfWindowDrifts.length}, unattributed=${fingerprint.unattributedFileDiffs.length}）`,
        measured: fingerprint.outOfWindowDrifts.length + fingerprint.unattributedFileDiffs.length,
        threshold: 0,
      });
    }
  }

  // 3. Wave 19A 16-bit RGB 5-metric visual diff & same-image short-circuit
  const env = options.env
    ? Object.fromEntries(Object.entries(options.env).filter((e): e is [string, string] => typeof e[1] === 'string'))
    : envMap();
  const toolchain = options.toolchain ?? newToolchain(env);
  const visualDiff = await compareVisualDiff(toolchain, options.before, options.after, {
    bounds: options.visualBounds,
    signal: options.signal,
  });
  const s = visualDiff.summary;

  if (s.ref_mean_luma >= 10 && s.luma_ratio < minLumaRatio) {
    reasons.push({
      code: 'excessive_dimming',
      message: `候选画面显著变暗（luma_ratio=${s.luma_ratio} < ${minLumaRatio}）`,
      measured: s.luma_ratio,
      threshold: minLumaRatio,
    });
  }
  const detailDropped = s.ref_edge_density >= 0.005 && s.detail_ratio < minDetailRatio;
  const collapsedToFlat = s.ref_luma_stddev >= 5 && s.cand_luma_stddev < 2.0;
  if (detailDropped || collapsedToFlat) {
    reasons.push({
      code: 'element_drop',
      message: collapsedToFlat
        ? `候选画面坍塌为近似纯色（cand_luma_stddev=${s.cand_luma_stddev} < 2.0）`
        : `候选画面边缘细节大幅丢失（detail_ratio=${s.detail_ratio} < ${minDetailRatio}）`,
      measured: collapsedToFlat ? s.cand_luma_stddev : s.detail_ratio,
      threshold: collapsedToFlat ? 2.0 : minDetailRatio,
    });
  }
  if (visualDiff.frame_count > 1 && s.flicker > visualDiff.bounds.flicker) {
    reasons.push({
      code: 'temporal_flicker',
      message: `候选视频出现超出阈值的时序闪烁（flicker=${s.flicker} > ${visualDiff.bounds.flicker}）`,
      measured: s.flicker,
      threshold: visualDiff.bounds.flicker,
    });
  }
  if (options.strictVisualBounds && !visualDiff.passed) {
    reasons.push({
      code: 'visual_bounds_exceeded',
      message: '严格视觉阈值未通过（5 项指标存在越界）',
      measured: s.largest_block,
      threshold: visualDiff.bounds.largest_block,
    });
  } else if (!options.strictVisualBounds && s.far_pixels > maxFarPixelsPct) {
    reasons.push({
      code: 'visual_bounds_exceeded',
      message: `大面积剧烈像素偏移（far_pixels=${s.far_pixels}% > ${maxFarPixelsPct}%）`,
      measured: s.far_pixels,
      threshold: maxFarPixelsPct,
    });
  }

  let verdict: KeepOrRevertVerdict;
  if (reasons.length > 0) {
    verdict = 'revert';
  } else if (visualDiff.same_image) {
    verdict = 'noop';
    reasons.push({
      code: 'same_image',
      message: `修复前后画面等价（same_mean=${s.same_mean}, same_peak=${s.same_peak}），判定为无实质变化`,
      measured: s.same_mean,
      threshold: 0.1,
    });
  } else {
    verdict = 'keep';
    reasons.push({
      code: 'visual_change_accepted',
      message: `Argus 预检、帧窗口指纹与视觉回归校验全部通过，允许保留修复`,
    });
  }

  // 4. Execute automatic rollback receipts strictly on 'revert'
  const rollbacks: KeepOrRevertRollbackReceipt[] = [];
  if (verdict === 'revert') {
    const dryRun = options.dryRun === true;
    if (options.revertEntry?.trim()) {
      const entryId = options.revertEntry.trim();
      if (dryRun) {
        rollbacks.push({ kind: 'activity', executed: false, dryRun: true, entryId });
      } else {
        const result = rollbackActivity(options.projectRoot ?? root, entryId, {
          actor: 'agent',
          force: options.forceRevert === true,
        });
        rollbacks.push({ kind: 'activity', executed: true, dryRun: false, entryId, result });
      }
    }
    if (options.checkpoint?.trim()) {
      const checkpointId = options.checkpoint.trim();
      const workDir = options.checkpointWorkDir ?? root;
      const target = resolveCheckpointTarget(workDir, checkpointId, options.checkpointTarget);
      if (dryRun) {
        rollbacks.push({ kind: 'blender_checkpoint', executed: false, dryRun: true, checkpointId, target });
      } else {
        const result = restoreCheckpoint(checkpointId, target, { workDir });
        rollbacks.push({ kind: 'blender_checkpoint', executed: true, dryRun: false, checkpointId, target, result });
      }
    }
  }

  return {
    ok: true,
    targetDir: root,
    verdict,
    reasons,
    argus,
    ...(fingerprint ? { fingerprint } : {}),
    visualDiff,
    ...(rollbacks[0] ? { rollback: rollbacks[0] } : {}),
    rollbacks,
  };
}
