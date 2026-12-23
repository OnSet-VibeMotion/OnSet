/**
 * 拼接前接缝降级检测、电影级动态转场派发与 concat.json 回执构造辅助模块（供 media.ts 的 concat 操作复用）。
 */
import path from 'node:path';
import * as concat from '@onset/engine/concat';
import { formatFixed, goRound } from '@onset/engine/gofmt';
import type * as mediaprobe from '@onset/engine/mediaprobe';
import * as review from '@onset/engine/review';
import type * as scene from '@onset/engine/scene';

export interface PlannedSeamBridge {
  from: string;
  to: string;
  fromFrames: number;
  toFrames: number;
  decision: concat.TransitionDecision;
  seam: concat.ConcatSmoothedSeam;
}

export interface ConcatSeamAnalysis {
  declaredHandoffs: number;
  seamsChecked: boolean;
  seamsReportPath?: string;
  unverifiedHandoffs: concat.ConcatUnverifiedHandoff[];
  smoothed: concat.ConcatSmoothedSeam[];
  bridges: PlannedSeamBridge[];
  warnings: string[];
  restraintWarnings: string[];
  degraded: boolean;
  degradedRatio: number;
  frameCounts: Map<string, number>;
}

function round2(n: number): number {
  return goRound(n * 100) / 100;
}

function round4(n: number): number {
  return goRound(n * 10000) / 10000;
}

/** 按项目约定位置查找最近一次 scene_seams 写出的 seams-report.json。 */
export function locateSeamsReport(
  rootDir: string,
  scenesDir: string,
  outDir: string,
): { path: string; report: concat.SeamsReport } | null {
  const candidates = [
    path.join(path.resolve(rootDir), concat.DefaultSeamsReportRel),
    path.join(path.dirname(path.resolve(scenesDir)), concat.DefaultSeamsReportRel),
    path.join(path.resolve(outDir), 'seams-report.json'),
  ];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    const report = concat.readSeamsReport(candidate);
    if (report) return { path: candidate, report };
  }
  return null;
}

/** 解析拼接回执 concat.json 的输出路径：显式传 --report-json 时用之，否则落到 <out 所在目录>/concat.json。 */
export function resolveConcatReportPath(outPath: string, explicitReport: string): string {
  const trimmed = explicitReport.trim();
  if (trimmed !== '') return path.resolve(trimmed);
  return path.join(path.dirname(path.resolve(outPath)), concat.DefaultConcatReceiptName);
}

/** 核对 seams-report.json 条目是否严格绑定当前两侧视频产物 SHA-256 与交接配置。 */
function isSeamEntryFresh(
  entry: concat.SeamReportEntry | undefined,
  prevPath: string,
  nextPath: string,
  enter: scene.Handoff | undefined,
  shaCache: Map<string, string | null>,
): boolean {
  if (!entry) return false;
  if (entry.device !== (enter?.device ?? '')) return false;
  if ((entry.style_shift ?? '') !== (enter?.style_shift ?? '')) return false;
  if ((entry.bridge ?? '') !== (enter?.bridge ?? '')) return false;
  if (!entry.from_sha256 || !entry.to_sha256) return false;
  const shaOf = (file: string): string | null => {
    if (!shaCache.has(file)) shaCache.set(file, concat.hashVideoSha256Sync(file));
    return shaCache.get(file) ?? null;
  };
  return entry.from_sha256 === shaOf(prevPath) && entry.to_sha256 === shaOf(nextPath);
}

/** 扫描全部声明交接，核对 scene_seams 回执，派发电影级动态转场桥接并汇总告警与克制提示。 */
export function inspectConcatSeams(opts: {
  scenes: readonly scene.Scene[];
  inputs: readonly concat.Input[];
  toolchain: mediaprobe.Toolchain;
  fps: number;
  smoothSeams: boolean;
  seamTransition?: concat.SeamTransitionMode;
  seamDurationSeconds?: number;
  allowStylizedTransitions?: boolean;
  rootDir: string;
  scenesDir: string;
  outPath: string;
}): ConcatSeamAnalysis {
  const { scenes, inputs, toolchain, fps, smoothSeams, rootDir, scenesDir, outPath } = opts;
  const transitionMode: concat.SeamTransitionMode = smoothSeams ? (opts.seamTransition ?? 'auto') : 'none';
  const outDir = path.dirname(path.resolve(outPath));
  const located = locateSeamsReport(rootDir, scenesDir, outDir);
  const reportByPair = new Map<string, concat.SeamReportEntry>();
  if (located) {
    for (const entry of located.report.seams) {
      reportByPair.set(`${entry.from}->${entry.to}`, entry);
    }
  }

  const frameCounts = new Map<string, number>();
  const shaCache = new Map<string, string | null>();
  const framesOf = (input: concat.Input): number => {
    if (!frameCounts.has(input.id)) frameCounts.set(input.id, toolchain.countFrames(input.path));
    return frameCounts.get(input.id)!;
  };

  let declaredHandoffs = 0;
  let frameCursor = 0;
  const unverifiedHandoffs: concat.ConcatUnverifiedHandoff[] = [];
  const smoothed: concat.ConcatSmoothedSeam[] = [];
  const bridges: PlannedSeamBridge[] = [];
  const decisions: concat.TransitionDecision[] = [];

  for (let i = 1; i < scenes.length; i++) {
    const a = inputs[i - 1]!;
    const aFrames = framesOf(a);
    frameCursor += aFrames;
    const enter = scenes[i]!.timing?.enter;
    const device = enter?.device ?? '';
    if (device === '') continue;
    declaredHandoffs++;
    const prevScene = scenes[i - 1]!;
    const nextScene = scenes[i]!;
    const b = inputs[i]!;
    // 先用未舍入实测差异做阈值判定，再对落盘字段舍入，避免 19.9997 被舍入到 20.0 触发误桥接。
    const rawDiffMeasured = toolchain.frameDifferenceBetween(a.path, (aFrames - 1) / fps, b.path, 0);
    const rawDiff = round2(rawDiffMeasured);

    const entry = reportByPair.get(`${a.id}->${b.id}`);
    const freshEntry = isSeamEntryFresh(entry, a.path, b.path, enter, shaCache) ? entry : undefined;
    if (freshEntry?.status === 'failed') {
      unverifiedHandoffs.push({
        from: prevScene.id,
        to: nextScene.id,
        device,
        reason: 'seams_failed',
        raw_difference: rawDiff,
      });
    } else if (!freshEntry) {
      unverifiedHandoffs.push({
        from: prevScene.id,
        to: nextScene.id,
        device,
        reason: 'seams_skipped',
        raw_difference: rawDiff,
      });
    }

    if (transitionMode !== 'none' && rawDiffMeasured >= review.HandoffLooseDifference) {
      const bFrames = framesOf(b);
      const styleShift = enter?.style_shift || undefined;
      const motionEffects = nextScene.motion_effects.length > 0 ? [...nextScene.motion_effects] : undefined;
      const decision = concat.resolveTransitionDecision(
        {
          from: a.id,
          to: b.id,
          device,
          styleShift,
          motionEffects,
          rawDifference: rawDiff,
          fromFrames: aFrames,
          toFrames: bFrames,
          fps,
        },
        {
          mode: transitionMode,
          durationSeconds: opts.seamDurationSeconds,
          allowStylizedTransitions: opts.allowStylizedTransitions,
        },
      );
      decisions.push(decision);
      const seam: concat.ConcatSmoothedSeam = {
        from: a.id,
        to: b.id,
        cut_frame: frameCursor,
        device,
        ...(styleShift ? { style_shift: styleShift } : {}),
        ...(motionEffects ? { motion_effects: motionEffects } : {}),
        raw_difference: rawDiff,
        difference: rawDiff,
        fallback_mode: decision.fallback_mode,
        transition_engine: decision.transition_engine,
        transition_primitive: decision.transition_primitive,
        cinema_compliant: decision.cinema_compliant,
        ...(decision.half_window_frames > 0 ? { half_window_frames: decision.half_window_frames } : {}),
        ...(decision.duration_seconds > 0 ? { duration_seconds: decision.duration_seconds } : {}),
        degraded: decision.degraded,
      };
      smoothed.push(seam);
      if (decision.applyBridge) {
        bridges.push({ from: a.id, to: b.id, fromFrames: aFrames, toFrames: bFrames, decision, seam });
      }
    }
  }

  const skipped = unverifiedHandoffs.filter((u) => u.reason === 'seams_skipped');
  const failed = unverifiedHandoffs.filter((u) => u.reason === 'seams_failed');
  const degradedSeams = smoothed.filter((s) => s.degraded);
  const warnings: string[] = [];
  if (skipped.length > 0) {
    const names = skipped.map((u) => `${u.from}→${u.to}(${u.device})`).join('、');
    warnings.push(
      `有 ${skipped.length} 处约定交接未执行 scene_seams（${names}）；建议拼接前先运行 onset scene seams scenes/ --json`,
    );
  }
  if (failed.length > 0) {
    const names = failed.map((u) => `${u.from}→${u.to}(${u.device})`).join('、');
    warnings.push(`有 ${failed.length} 处约定交接经 scene_seams 修复后仍未通过按帧核对（${names}）`);
  }
  if (degradedSeams.length > 0) {
    const names = degradedSeams
      .map((s) => `${s.from}→${s.to}[${s.device}, raw_diff=${formatFixed(s.raw_difference, 1)}]`)
      .join('、');
    warnings.push(
      `有 ${degradedSeams.length}/${declaredHandoffs} 处连续性交接（match/carry）无法由像素滤镜诚实修复，已降级为动态柔化兜底（moving_dissolve_fallback）：${names}`,
    );
  }

  const restraintWarnings = concat.collectRestraintWarnings(decisions);
  const seamsChecked = declaredHandoffs === 0 || skipped.length === 0;
  const degraded = degradedSeams.length > 0;
  const degradedRatio = declaredHandoffs > 0 ? round4(degradedSeams.length / declaredHandoffs) : 0;

  return {
    declaredHandoffs,
    seamsChecked,
    ...(located ? { seamsReportPath: located.path } : {}),
    unverifiedHandoffs,
    smoothed,
    bridges,
    warnings,
    restraintWarnings,
    degraded,
    degradedRatio,
    frameCounts,
  };
}

/** 构造并原子写出 concat.json 回执，返回结构化对象。 */
export function writeConcatReceipt(opts: {
  reportPath: string;
  outPath: string;
  scenesCount: number;
  durationSeconds: number;
  analysis: ConcatSeamAnalysis;
  ok: boolean;
}): concat.ConcatReceipt {
  const videoSha = concat.hashVideoSha256Sync(opts.outPath) ?? '';
  const receipt: concat.ConcatReceipt = {
    schema: concat.ConcatReceiptSchemaVersion,
    schema_version: concat.ConcatReceiptSchemaVersion,
    recorded_at: new Date().toISOString(),
    out: opts.outPath,
    video_sha256: videoSha,
    scenes: opts.scenesCount,
    duration_seconds: opts.durationSeconds,
    declared_handoffs: opts.analysis.declaredHandoffs,
    seams_checked: opts.analysis.seamsChecked,
    ...(opts.analysis.seamsReportPath ? { seams_report_path: opts.analysis.seamsReportPath } : {}),
    unverified_handoffs: opts.analysis.unverifiedHandoffs,
    smoothed: opts.analysis.smoothed,
    warnings: opts.analysis.warnings,
    ...(opts.analysis.restraintWarnings.length > 0 ? { restraint_warnings: opts.analysis.restraintWarnings } : {}),
    degraded: opts.analysis.degraded,
    degraded_ratio: opts.analysis.degradedRatio,
    ok: opts.ok,
  };
  concat.writeConcatReceiptJSON(receipt, opts.reportPath);
  return receipt;
}

/** --strict-seams / --fail-on-degraded 阻断文案；全部达标时返回 null。 */
export function strictSeamsError(analysis: ConcatSeamAnalysis, reportPath?: string): string | null {
  if (analysis.seamsChecked && !analysis.degraded && analysis.unverifiedHandoffs.length === 0) return null;
  const details = analysis.warnings.length > 0 ? analysis.warnings : ['存在未验证或已降级的镜头交界'];
  const loc = reportPath ? `（详情见 ${reportPath}）` : '';
  return `严格接缝检查未通过（--strict-seams）${loc}：\n  - ${details.join('\n  - ')}`;
}
