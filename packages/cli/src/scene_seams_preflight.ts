/**
 * 批量渲染（scene_run_all）完成后的只读接缝预检与可选自动修接缝（--auto-seams）。
 *
 * 独立拆出以保持 scene_cmd.ts 简洁并在 400 行硬上限内，且完全不改动 seams_cmd.ts。
 */
import fs from 'node:fs';
import { formatFixed, goRound } from '@onset/engine/gofmt';
import * as mediaprobe from '@onset/engine/mediaprobe';
import * as review from '@onset/engine/review';
import * as scene from '@onset/engine/scene';
import type * as schedule from '@onset/engine/schedule';
import { currentEnvironment } from './cli';
import { findOp, normalizeParams, type OpContext } from './ops/op';
import './seams_cmd';

export interface SeamPreflightOptions {
  unstarted?: ReadonlyMap<string, unknown>;
  toolchain?: mediaprobe.Toolchain;
  threshold?: number;
}

/**
 * 扫描所有声明了 timing.enter.device 且两侧 MP4 均存在的相邻镜头，
 * 用 mediaprobe.Toolchain.frameDifferenceBetween 计算跨镜首尾帧差，只读无副作用。
 */
export function preflightSceneSeams(
  planned: readonly scene.Scene[],
  options: SeamPreflightOptions = {},
): schedule.SeamPreflightCheck[] {
  const threshold = options.threshold ?? review.HandoffLooseDifference;
  const unstarted = options.unstarted;
  let toolchain = options.toolchain;
  const checks: schedule.SeamPreflightCheck[] = [];

  for (let i = 1; i < planned.length; i++) {
    const previous = planned[i - 1];
    const next = planned[i];
    const enter = next.timing?.enter;
    const device = enter?.device ?? '';
    if (device === '') continue;
    if (unstarted?.has(previous.id) || unstarted?.has(next.id)) continue;

    const prevOut = scene.outputPath(previous);
    const nextOut = scene.outputPath(next);
    if (!fs.existsSync(prevOut) || !fs.existsSync(nextOut)) continue;

    if (!toolchain) toolchain = mediaprobe.newToolchain(currentEnvironment());
    const fps = scene.sceneCanvas(next).fps;
    const prevFrames = toolchain.countFrames(prevOut);
    const rawDiff = toolchain.frameDifferenceBetween(prevOut, Math.max(0, prevFrames - 1) / fps, nextOut, 0);
    const difference = goRound(rawDiff * 100) / 100;
    const styleShift = enter?.style_shift ?? '';
    checks.push({
      from: previous.id,
      to: next.id,
      device,
      ...(styleShift !== '' ? { style_shift: styleShift } : {}),
      difference,
      threshold,
      needs_repair: rawDiff >= threshold,
    });
  }
  return checks;
}

/** 构造超阈值接缝的可执行修复提示（写入 run-report.json 与 stdout）。 */
export function formatSeamPreflightHint(flaggedCount: number, threshold: number, scenesArg: string): string {
  const target = scenesArg || 'scenes/';
  return `检测到 ${flaggedCount} 处镜头交接差异超阈值（>= ${formatFixed(threshold, 1)}）：run onset scene seams ${target} --json`;
}

export interface RunSeamPreflightParams {
  planned: readonly scene.Scene[];
  scenesArg: string;
  report: schedule.RunReport;
  unstarted?: ReadonlyMap<string, unknown>;
  autoSeams: boolean;
  jobs: number;
  ctx: OpContext;
}

/**
 * 在 scene_run_all 全部成功结束后执行只读接缝预检；
 * 若开启 autoSeams 且存在超阈值交界，自动委托已注册的 scene_seams 操作修补并复核差异。
 */
export async function runSeamPreflightAndAutoRepair(params: RunSeamPreflightParams): Promise<void> {
  const { planned, scenesArg, report, unstarted, autoSeams, jobs, ctx } = params;
  const threshold = review.HandoffLooseDifference;
  let checks = preflightSceneSeams(planned, { unstarted, threshold });
  if (checks.length === 0) return;

  report.seam_checks = checks;
  let flagged = checks.filter((c) => c.needs_repair);
  if (flagged.length === 0) {
    ctx.out.write(`接缝预检通过：${checks.length} 处声明交接均在阈值内（< ${formatFixed(threshold, 1)}）\n`);
    return;
  }

  for (const c of flagged) {
    const shift = c.style_shift ? ` / ${c.style_shift}` : '';
    ctx.out.write(
      `接缝预检超阈值：${c.from} → ${c.to}（${c.device}${shift}）差异 ${formatFixed(c.difference, 1)} >= ${formatFixed(c.threshold, 1)}\n`,
    );
  }

  if (autoSeams) {
    const seamsOp = findOp('scene_seams');
    if (!seamsOp) throw new Error('内部错误：未登记 scene_seams 操作');
    ctx.out.write(`自动修接缝（--auto-seams）：开始修补 ${flagged.length} 处超阈值交界...\n`);
    const seamsRes = await seamsOp.run(normalizeParams(seamsOp, { scenes: scenesArg, jobs }), ctx);
    report.auto_seams = seamsRes?.data;
    checks = preflightSceneSeams(planned, { unstarted, threshold });
    report.seam_checks = checks;
    flagged = checks.filter((c) => c.needs_repair);
    if (flagged.length === 0) {
      report.seam_hint = undefined;
      ctx.out.write(`自动修接缝完成：${checks.length} 处声明交接均已达标（< ${formatFixed(threshold, 1)}）\n`);
      return;
    }
  }

  const hint = formatSeamPreflightHint(flagged.length, threshold, scenesArg);
  report.seam_hint = hint;
  ctx.out.write(`提示：${hint}\n`);
}
