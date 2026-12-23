/**
 * 批量渲染（scene_run_all）完成后的只读接缝预检与可选自动修接缝（--auto-seams）。
 *
 * 独立拆出以保持 scene_cmd.ts 简洁并在 400 行硬上限内，且完全不改动 seams_cmd.ts。
 * - 媒体探测走可响应 AbortSignal 的异步路径（countFramesAsync / frameDifferenceBetweenAsync）；
 * - 传入 only_scenes 或存在未开工镜头时，自动修接缝严格限制在已通过闸门的本批 selectedIds 内，绝不改写未选中镜头。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as config from '@onset/engine/config';
import * as envutil from '@onset/engine/envutil';
import { formatFixed, goRound } from '@onset/engine/gofmt';
import * as mediaprobe from '@onset/engine/mediaprobe';
import * as review from '@onset/engine/review';
import * as scene from '@onset/engine/scene';
import * as schedule from '@onset/engine/schedule';
import { currentEnvironment } from './cli';
import { findOp, normalizeParams, type OpContext } from './ops/op';
import './seams_cmd';

export interface SeamPreflightOptions {
  /** 本批允许检查/修补的目标镜头 ID 集合（对应 scenes，已过 only_scenes 与闸门校验）。 */
  selectedIds?: ReadonlySet<string>;
  /** 为 true 时仅检查目标后镜头在 selectedIds 中的边界（保留完整 planned 的相邻前镜关系）。 */
  scopedToSelected?: boolean;
  unstarted?: ReadonlyMap<string, unknown>;
  toolchain?: mediaprobe.Toolchain;
  threshold?: number;
  signal?: AbortSignal;
}

interface BoundaryPair {
  previous: scene.Scene;
  next: scene.Scene;
  check: schedule.SeamPreflightCheck;
}

async function scanSeamPairs(
  planned: readonly scene.Scene[],
  options: SeamPreflightOptions = {},
): Promise<BoundaryPair[]> {
  const threshold = options.threshold ?? review.HandoffLooseDifference;
  const { selectedIds, scopedToSelected, unstarted, signal } = options;
  let toolchain = options.toolchain;
  const pairs: BoundaryPair[] = [];

  for (let i = 1; i < planned.length; i++) {
    signal?.throwIfAborted();
    const previous = planned[i - 1]!;
    const next = planned[i]!;
    const enter = next.timing?.enter;
    const device = enter?.device ?? '';
    if (device === '') continue;
    if (scopedToSelected && selectedIds && !selectedIds.has(next.id)) continue;
    if (unstarted?.has(previous.id) || unstarted?.has(next.id)) continue;

    const prevOut = scene.outputPath(previous);
    const nextOut = scene.outputPath(next);
    if (!fs.existsSync(prevOut) || !fs.existsSync(nextOut)) continue;

    if (!toolchain) toolchain = mediaprobe.newToolchain(currentEnvironment());
    const fps = scene.sceneCanvas(next).fps;
    const prevFrames = await toolchain.countFramesAsync(prevOut, signal);
    const rawDiff = await toolchain.frameDifferenceBetweenAsync(
      prevOut,
      Math.max(0, prevFrames - 1) / fps,
      nextOut,
      0,
      signal,
    );
    const difference = goRound(rawDiff * 100) / 100;
    const styleShift = enter?.style_shift ?? '';
    pairs.push({
      previous,
      next,
      check: {
        from: previous.id,
        to: next.id,
        device,
        ...(styleShift !== '' ? { style_shift: styleShift } : {}),
        difference,
        threshold,
        needs_repair: rawDiff >= threshold,
      },
    });
  }
  return pairs;
}

/**
 * 异步扫描声明了 timing.enter.device 且两侧 MP4 均存在的相邻镜头（响应 AbortSignal），
 * 用 mediaprobe.Toolchain.frameDifferenceBetweenAsync 计算跨镜首尾帧差，只读无副作用。
 */
export async function preflightSceneSeams(
  planned: readonly scene.Scene[],
  options: SeamPreflightOptions = {},
): Promise<schedule.SeamPreflightCheck[]> {
  return (await scanSeamPairs(planned, options)).map((p) => p.check);
}

/** 构造超阈值接缝的可执行修复提示（写入 run-report.json 与 stdout）。 */
export function formatSeamPreflightHint(flaggedCount: number, threshold: number, scenesArg: string): string {
  const target = scenesArg || 'scenes/';
  return `检测到 ${flaggedCount} 处镜头交接差异超阈值（>= ${formatFixed(threshold, 1)}）：run onset scene seams ${target} --json`;
}

function restoreSceneAfterFailedSeam(s: scene.Scene, record: string, recordBackup: string): void {
  const before = path.join(s.directory, scene.SeamDir, scene.SeamBefore);
  if (fs.existsSync(before)) fs.copyFileSync(before, scene.outputPath(s));
  if (fs.existsSync(recordBackup)) fs.copyFileSync(recordBackup, record);
}

/**
 * 在 only_scenes 或存在未开工镜头时，仅针对已通过闸门的本批目标后镜头执行接缝修补，
 * 不委托全目录 scene_seams 以免改写未选中或未过闸门的镜头。
 */
async function repairScopedSeams(
  flaggedPairs: readonly BoundaryPair[],
  jobs: number,
  tolerance: number,
  ctx: OpContext,
): Promise<{
  seams: Array<{
    from: string;
    to: string;
    status: 'fixed' | 'failed';
    before: number;
    after?: number;
    problems?: string[];
  }>;
}> {
  const cfg = config.load('.', null);
  const env = currentEnvironment();
  const toolchain = mediaprobe.newToolchain(env);
  const budget = schedule.renderBudget(
    os.availableParallelism(),
    schedule.systemMemory(),
    os.freemem(),
    jobs,
    flaggedPairs.length,
  );
  const queue = [...flaggedPairs];
  const results: Array<{
    from: string;
    to: string;
    status: 'fixed' | 'failed';
    before: number;
    after?: number;
    problems?: string[];
  }> = [];

  await Promise.all(
    Array.from({ length: Math.min(budget.jobs, queue.length) }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        ctx.signal.throwIfAborted();
        const { previous, next, check } = item;
        const fps = scene.sceneCanvas(next).fps;
        const total = await toolchain.countFramesAsync(scene.outputPath(next), ctx.signal);
        const frames = Math.max(1, Math.min(Math.round(scene.SeamSeconds * fps), Math.floor(total / 3)));
        ctx.out.write(
          `${previous.id} → ${next.id}：差异 ${formatFixed(check.difference, 1)}，重做 ${next.id} 开头 ${frames} 帧\n`,
        );
        scene.prepareSeam(next, toolchain, scene.outputPath(previous), fps);
        const record = path.join(next.directory, scene.RecordFile);
        const recordBackup = path.join(next.directory, scene.SeamDir, 'record.json');
        if (fs.existsSync(record)) fs.copyFileSync(record, recordBackup);
        let problems: string[] = [];
        let fixed = false;
        let after: number | undefined;
        for (let attempt = 0; attempt < 2; attempt++) {
          let s: scene.Scene = { ...next, seam: { previous: previous.id, frames } };
          if (budget.workers > 0) s = scene.withRenderWorkers(s, budget.workers);
          if (problems.length > 0) s = scene.withRetryNote(s, problems.join('\n'));
          try {
            await scene.run(s, cfg, envutil.isUnsafe(ctx.unsafe), env, ctx.out, tolerance, ctx.signal);
            const prevFramesAfter = await toolchain.countFramesAsync(scene.outputPath(previous), ctx.signal);
            after = await toolchain.frameDifferenceBetweenAsync(
              scene.outputPath(previous),
              Math.max(0, prevFramesAfter - 1) / fps,
              scene.outputPath(next),
              0,
              ctx.signal,
            );
            fixed = true;
            break;
          } catch (err) {
            if (ctx.signal.aborted) {
              restoreSceneAfterFailedSeam(next, record, recordBackup);
              throw err;
            }
            problems = err instanceof scene.VerificationError ? err.problems : [(err as Error).message];
          }
        }
        if (fixed) {
          results.push({ from: previous.id, to: next.id, status: 'fixed', before: check.difference, after });
        } else {
          restoreSceneAfterFailedSeam(next, record, recordBackup);
          results.push({ from: previous.id, to: next.id, status: 'failed', before: check.difference, problems });
        }
      }
    }),
  );
  return { seams: results };
}

export interface RunSeamPreflightParams {
  planned: readonly scene.Scene[];
  scenesArg: string;
  report: schedule.RunReport;
  selectedIds: ReadonlySet<string>;
  scopedToSelected: boolean;
  unstarted?: ReadonlyMap<string, unknown>;
  autoSeams: boolean;
  jobs: number;
  durationTolerance: number;
  ctx: OpContext;
}

/**
 * 在 scene_run_all 全部成功结束后执行只读接缝预检；
 * 若开启 autoSeams 且存在超阈值交界，按本批闸门放行范围修补接缝并复核差异。
 */
export async function runSeamPreflightAndAutoRepair(params: RunSeamPreflightParams): Promise<void> {
  const {
    planned,
    scenesArg,
    report,
    selectedIds,
    scopedToSelected,
    unstarted,
    autoSeams,
    jobs,
    durationTolerance,
    ctx,
  } = params;
  const threshold = review.HandoffLooseDifference;
  const scanOpts: SeamPreflightOptions = {
    selectedIds,
    scopedToSelected,
    unstarted,
    threshold,
    signal: ctx.signal,
  };
  let pairs = await scanSeamPairs(planned, scanOpts);
  let checks = pairs.map((p) => p.check);
  if (checks.length === 0) return;

  report.seam_checks = checks;
  let flaggedPairs = pairs.filter((p) => p.check.needs_repair);
  if (flaggedPairs.length === 0) {
    ctx.out.write(`接缝预检通过：${checks.length} 处声明交接均在阈值内（< ${formatFixed(threshold, 1)}）\n`);
    return;
  }

  for (const { check: c } of flaggedPairs) {
    const shift = c.style_shift ? ` / ${c.style_shift}` : '';
    ctx.out.write(
      `接缝预检超阈值：${c.from} → ${c.to}（${c.device}${shift}）差异 ${formatFixed(c.difference, 1)} >= ${formatFixed(c.threshold, 1)}\n`,
    );
  }

  if (autoSeams) {
    const eligiblePairs = flaggedPairs.filter((p) => selectedIds.has(p.next.id));
    if (eligiblePairs.length > 0) {
      ctx.out.write(`自动修接缝（--auto-seams）：开始修补 ${eligiblePairs.length} 处超阈值交界...\n`);
      const canDelegateFullDir =
        !scopedToSelected && (unstarted?.size ?? 0) === 0 && selectedIds.size === planned.length;
      if (canDelegateFullDir) {
        const seamsOp = findOp('scene_seams');
        if (!seamsOp) throw new Error('内部错误：未登记 scene_seams 操作');
        const seamsRes = await seamsOp.run(normalizeParams(seamsOp, { scenes: scenesArg, jobs }), ctx);
        report.auto_seams = seamsRes?.data;
      } else {
        report.auto_seams = await repairScopedSeams(eligiblePairs, jobs, durationTolerance, ctx);
      }
      pairs = await scanSeamPairs(planned, scanOpts);
      checks = pairs.map((p) => p.check);
      report.seam_checks = checks;
      flaggedPairs = pairs.filter((p) => p.check.needs_repair);
      if (flaggedPairs.length === 0) {
        report.seam_hint = undefined;
        ctx.out.write(`自动修接缝完成：${checks.length} 处声明交接均已达标（< ${formatFixed(threshold, 1)}）\n`);
        return;
      }
    }
  }

  const hint = formatSeamPreflightHint(flaggedPairs.length, threshold, scenesArg);
  report.seam_hint = hint;
  ctx.out.write(`提示：${hint}\n`);
}
