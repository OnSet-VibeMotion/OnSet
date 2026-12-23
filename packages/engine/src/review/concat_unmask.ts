/**
 * 复查阶段加载 concat.json 并揭露 smoothSeams 静态叠化对交界断层的掩盖。
 *
 * 背景：Runner.smoothSeams 在交界两侧各叠加 50% 对方静帧，导致拼接后的视频在切点处的
 * frameDifference(cursor-1, cursor) ≈ 0，原先的 checkHandoff 会把真实断层误判为「接上了」。
 * 本模块通过匹配视频 SHA-256 或经密码学验证的混音/封装血缘读取 concat.json，把抹平前真实差异
 * 回填到 cuts[]，并在 raw_difference 达到断层阈值或 carry/match 连续性交接被降级时直接计入 problems 阻断放行。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  type ConcatReceipt,
  type ConcatSmoothedSeam,
  DefaultConcatReceiptName,
  readConcatReceiptForVideo,
} from '../concat';
import { formatFixed } from '../gofmt';
import { handoffBreakDifference, type Options, type Report, type Resolved } from './types';

function resolveValidConcatReceipt(
  options: Options,
  opts: Resolved,
): { receipt: ConcatReceipt | null; stalePath: string } {
  const readOpts = { lineagePaths: options.lineagePaths };
  // 显式指定路径保留独立覆盖语义：只校验该路径。
  if (options.concatReceiptPath) {
    const resolved = path.resolve(options.concatReceiptPath);
    if (!fs.existsSync(resolved)) return { receipt: null, stalePath: '' };
    const res = readConcatReceiptForVideo(resolved, opts.video, readOpts);
    return { receipt: res.receipt, stalePath: res.stale ? resolved : '' };
  }

  // 自动候选逐个校验：跳过过期或无效文件，继续尝试后续候选，避免旧邻接文件遮蔽有效回执。
  const rawCandidates = [
    ...(options.concatReceiptCandidates ?? []),
    path.join(path.dirname(path.resolve(opts.video)), DefaultConcatReceiptName),
    opts.outDir ? path.join(opts.outDir, DefaultConcatReceiptName) : undefined,
  ].filter((p): p is string => Boolean(p));

  const seen = new Set<string>();
  let firstStale = '';
  for (const candidate of rawCandidates) {
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    if (!fs.existsSync(resolved)) continue;
    const res = readConcatReceiptForVideo(resolved, opts.video, readOpts);
    if (res.receipt) return { receipt: res.receipt, stalePath: '' };
    if (res.stale && !firstStale) firstStale = resolved;
  }
  return { receipt: null, stalePath: firstStale };
}

/** 读取并应用 concat.json 到复查报告：回填降级交界元数据、追加告警并揭露被叠化掩盖的断层。 */
export function applyConcatReceipt(report: Report, options: Options, opts: Resolved): void {
  const { receipt, stalePath } = resolveValidConcatReceipt(options, opts);
  if (!receipt) {
    if (stalePath) {
      report.hints.push(
        `拼接回执 ${path.basename(stalePath)} 与当前视频/混音血缘 SHA-256 不一致，已忽略旧摘要，请重新拼接或混音`,
      );
    }
    return;
  }

  const skippedCount = (receipt.unverified_handoffs ?? []).filter((u) => u.reason === 'seams_skipped').length;
  if (receipt.smoothed.length > 0) report.seam_degraded_count = receipt.smoothed.length;
  if (skippedCount > 0) {
    report.seams_skipped_count = skippedCount;
    report.hints.push(
      `拼接回执显示有 ${skippedCount} 处约定交接跳过了 scene_seams 修复，建议先运行 onset scene seams scenes/ --json 再重新拼接`,
    );
  }
  if (receipt.smoothed.length === 0) return;

  const smoothedByPair = new Map<string, ConcatSmoothedSeam>();
  for (const sm of receipt.smoothed) {
    smoothedByPair.set(`${sm.from}->${sm.to}`, sm);
  }
  const crossChapterByPair = new Map<string, boolean>();
  for (let i = 0; i + 1 < opts.segments.length; i++) {
    const cur = opts.segments[i]!;
    const next = opts.segments[i + 1]!;
    crossChapterByPair.set(`${cur.id}->${next.id}`, Boolean(next.crossChapter));
  }

  for (const cut of report.cuts) {
    const key = `${cut.from}->${cut.to}`;
    const sm = smoothedByPair.get(key);
    if (!sm) continue;
    const rawDiff = typeof sm.raw_difference === 'number' ? sm.raw_difference : sm.difference;
    const effectiveDevice = sm.device || cut.handoff;
    cut.raw_difference = rawDiff;
    cut.fallback_mode = sm.fallback_mode;
    cut.degraded = true;

    report.hints.push(
      `${cut.from} → ${cut.to} 交界（第 ${cut.frame} 帧，${effectiveDevice || 'handoff'}）在拼接时已降级为 ${sm.fallback_mode} 静态叠化兜底` +
        `（抹平前差异 ${formatFixed(rawDiff, 1)}，成片切点差异 ${formatFixed(cut.difference ?? 0, 1)} 被叠化掩盖）`,
    );

    const alreadyBroken = cut.difference !== null && cut.difference >= handoffBreakDifference;
    const continuityCritical = effectiveDevice === 'carry' || effectiveDevice === 'match';
    if (!alreadyBroken && (rawDiff >= handoffBreakDifference || continuityCritical)) {
      const scope = crossChapterByPair.get(key) ? '章节交界' : '交界';
      report.problems.push(
        `${cut.from} → ${cut.to} ${scope}（第 ${cut.frame} 帧）约定了 ${effectiveDevice} 交接，但抹平前差异 ${formatFixed(rawDiff, 1)} 已被拼接降级为静态叠化（${sm.fallback_mode}）掩盖真实断层：请先运行 scene_seams() 或重渲染未接上的一侧，再重新拼接`,
      );
    }
  }
}
