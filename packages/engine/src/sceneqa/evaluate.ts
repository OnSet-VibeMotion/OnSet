// QA 探针规则判定与阈值过滤（纯函数，无浏览器/IO 副作用）。

import { formatFixed } from '../gofmt';
import {
  analyzeBlinkFrames,
  type BlinkMapSummary,
  type FrameStats,
  isBlank,
  isDark,
  summarizeBlinkMap,
} from '../mediaprobe';
import { evaluateHeroFrustum } from './frustum';
import {
  type QAFrameStats,
  type QAProbeIssue,
  type QAProbeReport,
  QAProbeSchemaVersion,
  type QASeverity,
  QAThresholds,
  type RawFrameSample,
  type RawRuntimeError,
  type RawSafeArea,
  type RawTextBox,
  type SafeAreaRect,
} from './types';

export { evaluateHeroFrustum, projectBoxToClip } from './frustum';

export interface SafeAreaEvalOptions {
  strictBroadcast?: boolean;
}

function isAncestor(a: RawTextBox, b: RawTextBox): boolean {
  return a.ancestor_ids.includes(b.node_id) || b.ancestor_ids.includes(a.node_id);
}

function isSameSubtitleGroup(a: RawTextBox, b: RawTextBox): boolean {
  if (!a.is_subtitle || !b.is_subtitle) return false;
  if (a.subtitle_group && b.subtitle_group && a.subtitle_group === b.subtitle_group) return true;
  const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const minH = Math.min(a.height, b.height);
  return minH > 0 && yOverlap / minH > 0.5;
}

/** 1. DOM 文字 AABB 重叠判定（正文 >12% error，正文压字幕 >2% error，排除父子包含与同行字幕）。 */
export function evaluateTextOverlaps(frame: number, boxes: readonly RawTextBox[]): QAProbeIssue[] {
  const issues: QAProbeIssue[] = [];
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i]!;
    const areaA = a.width * a.height;
    if (areaA <= 0) continue;
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j]!;
      const areaB = b.width * b.height;
      if (areaB <= 0) continue;
      if (isAncestor(a, b) || isSameSubtitleGroup(a, b)) continue;
      const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      if (ix <= 0 || iy <= 0) continue;
      const inter = ix * iy;
      const minArea = Math.min(areaA, areaB);
      const ratio = inter / minArea;
      const subtitleCollision = a.is_subtitle !== b.is_subtitle;
      const limit = subtitleCollision ? QAThresholds.subtitleOverlapRatio : QAThresholds.bodyOverlapRatio;
      if (ratio <= limit) continue;
      const pct = formatFixed(ratio * 100, 1);
      const label = subtitleCollision ? '正文与字幕重叠' : '文字元素重叠';
      issues.push({
        code: 'qa.text_overlap',
        severity: 'error',
        frame,
        selector: `${a.selector} ↔ ${b.selector}`,
        message: `${label} ${pct}%（"${truncateText(a.text)}" 与 "${truncateText(b.text)}"）`,
        metric: {
          overlap_ratio: Number(formatFixed(ratio, 4)),
          overlap_px2: Math.round(inter),
          subtitle_collision: subtitleCollision,
        },
      });
    }
  }
  return issues;
}

function measureOverflow(box: RawTextBox, rect: SafeAreaRect, tolerance: number): Array<[string, number]> {
  const dirs: Array<[string, number]> = [];
  const left = rect.left - box.left;
  const right = box.right - rect.right;
  const top = rect.top - box.top;
  const bottom = box.bottom - rect.bottom;
  if (left > tolerance) dirs.push(['left', Math.round(left)]);
  if (right > tolerance) dirs.push(['right', Math.round(right)]);
  if (top > tolerance) dirs.push(['top', Math.round(top)]);
  if (bottom > tolerance) dirs.push(['bottom', Math.round(bottom)]);
  return dirs;
}

function rectOverlapRatio(a: SafeAreaRect, b: SafeAreaRect): number {
  const areaA = Math.max(0, a.right - a.left) * Math.max(0, a.bottom - a.top);
  const areaB = Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);
  const minArea = Math.min(areaA, areaB);
  if (minArea <= 0) return 0;
  const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return (ix * iy) / minArea;
}

function hasTextOrSubtitleCollision(box: RawTextBox, boxes: readonly RawTextBox[], safeArea: RawSafeArea): boolean {
  if (!box.is_subtitle && safeArea.subtitles) {
    if (rectOverlapRatio(box, safeArea.subtitles) > QAThresholds.subtitleOverlapRatio) return true;
  }
  for (const other of boxes) {
    if (other.node_id === box.node_id || other.width <= 0 || other.height <= 0) continue;
    if (isAncestor(box, other) || isSameSubtitleGroup(box, other)) continue;
    const limit =
      box.is_subtitle !== other.is_subtitle ? QAThresholds.subtitleOverlapRatio : QAThresholds.bodyOverlapRatio;
    if (rectOverlapRatio(box, other) > limit) return true;
  }
  return false;
}

/**
 * 2. 安全框溢出与视口裁切判定：
 * - 越出视口边界（< 0 或 > width/height）、字幕越界、正文压字幕或左右底安全区溢出保持 error；
 * - 仅越过顶部广电安全边距（如 top_px=48/96）但仍在视口内且无碰撞的页眉默认归类为 warn（strictBroadcast 时为 error）。
 */
export function evaluateSafeAreaOverflow(
  frame: number,
  boxes: readonly RawTextBox[],
  safeArea: RawSafeArea | null,
  options?: SafeAreaEvalOptions,
): QAProbeIssue[] {
  if (!safeArea) return [];
  const issues: QAProbeIssue[] = [];
  const tol = QAThresholds.safeAreaTolerancePx;
  const strictBroadcast = options?.strictBroadcast === true;
  const viewportRect: SafeAreaRect = { left: 0, top: 0, right: safeArea.width_px, bottom: safeArea.height_px };
  for (const box of boxes) {
    if (box.width <= 0 || box.height <= 0) continue;
    const vpDirs = measureOverflow(box, viewportRect, tol);
    const viewportClipped = vpDirs.length > 0;
    const targetName = box.is_subtitle ? 'subtitles' : safeArea.critical_text ? 'critical_text' : 'main_content';
    const rect = box.is_subtitle ? safeArea.subtitles : (safeArea.critical_text ?? safeArea.main_content);
    const dirs = rect ? measureOverflow(box, rect, tol) : [];
    if (!viewportClipped && dirs.length === 0) continue;
    const effectiveDirs = dirs.length > 0 ? dirs : vpDirs;
    const summary = effectiveDirs.map(([side, px]) => `${side} +${px}px`).join(', ');
    const maxPx = Math.max(...effectiveDirs.map(([, px]) => px));
    const onlyTopMargin = !box.is_subtitle && !viewportClipped && dirs.length === 1 && dirs[0]![0] === 'top';
    const broadcastHeaderWarn = onlyTopMargin && !strictBroadcast && !hasTextOrSubtitleCollision(box, boxes, safeArea);
    const severity: QASeverity = broadcastHeaderWarn ? 'warn' : 'error';
    const vpSummary = vpDirs.map(([side, px]) => `${side} +${px}px`).join(', ');
    const message = broadcastHeaderWarn
      ? `页眉超出顶部安全边距 ${targetName}（${summary}，仍在视口内且无碰撞，内容 "${truncateText(box.text)}"）`
      : viewportClipped
        ? `文字越出视口边界（${vpSummary}，内容 "${truncateText(box.text)}"）`
        : `文字超出安全区 ${targetName}（${summary}，内容 "${truncateText(box.text)}"）`;
    issues.push({
      code: 'qa.safe_area_overflow',
      severity,
      frame,
      selector: box.selector,
      message,
      metric: {
        safe_area: dirs.length > 0 ? targetName : 'viewport',
        max_overflow_px: maxPx,
        overflow: summary,
        viewport_clip: viewportClipped,
        broadcast_header_margin: broadcastHeaderWarn,
      },
    });
  }
  return issues;
}

/** 5. 时序静止帧判定：多帧动态镜头（总帧数 > 1 且采样含 >=2 个非初始时间点）最大相邻帧平均像素差 < 0.25 报 error。 */
export function evaluateStaticFrames(input: {
  totalFrames: number;
  frames: readonly number[];
  adjacentDiffs: readonly number[];
  allowStatic?: boolean;
}): QAProbeIssue | null {
  if (input.allowStatic || input.totalFrames <= 1) return null;
  const nonInitialCount = input.frames.filter((f) => f > 0).length;
  if (nonInitialCount < 2 || input.adjacentDiffs.length === 0) return null;
  const maxDiff = Math.max(...input.adjacentDiffs);
  if (maxDiff >= QAThresholds.minMotionFrameDiff) return null;
  const lastFrame = input.frames[input.frames.length - 1] ?? 0;
  return {
    code: 'qa.static_frame',
    severity: 'error',
    frame: lastFrame,
    message: `多帧动态镜头全段画面几乎静止（最大相邻采样帧平均像素差 ${formatFixed(maxDiff, 3)} < ${QAThresholds.minMotionFrameDiff}）`,
    metric: {
      max_frame_diff: Number(formatFixed(maxDiff, 4)),
      threshold: QAThresholds.minMotionFrameDiff,
      pairs_checked: input.adjacentDiffs.length,
    },
  };
}

/** 4. 黑帧 / 空白帧判定：严格复用 mediaprobe/model.ts 的 isBlank (flatStdDev < 2.0)。 */
export function evaluateBlankFrame(
  frame: number,
  stats: FrameStats,
): { entry: QAFrameStats; issue: QAProbeIssue | null } {
  const blank = isBlank(stats);
  const dark = isDark(stats);
  const entry: QAFrameStats = {
    frame,
    at_seconds: stats.at_seconds,
    mean: Number(formatFixed(stats.mean, 2)),
    stddev: Number(formatFixed(stats.stddev, 2)),
    blank,
    dark,
  };
  if (!blank) return { entry, issue: null };
  return {
    entry,
    issue: {
      code: 'qa.blank_frame',
      severity: 'error',
      frame,
      message: `第 ${frame} 帧为空白/纯色帧（灰度均值 ${formatFixed(stats.mean, 1)}、标准差 ${formatFixed(stats.stddev, 2)} < 2.0）`,
      metric: { mean: entry.mean, stddev: entry.stddev },
    },
  };
}

function normalizeErrorKey(kind: string, message: string): string {
  const cleaned = message
    .trim()
    .replace(/^Uncaught\s+/i, '')
    .replace(/^(?:[A-Za-z]*Error):\s*/, '');
  return `${kind}:${cleaned}`;
}

/** 把运行时异常或 WebGL 上下文丢失事件去重并转为探针阻断问题。 */
export function evaluateRuntimeErrors(frame: number, errors: readonly RawRuntimeError[]): QAProbeIssue[] {
  const issues: QAProbeIssue[] = [];
  const seenErrors = new Set<string>();
  for (const err of errors) {
    const key = normalizeErrorKey(err.kind, err.message);
    if (seenErrors.has(key)) continue;
    seenErrors.add(key);
    const label = err.kind === 'webglcontextlost' ? 'WebGL 上下文丢失' : '运行时未捕获异常';
    issues.push({
      code: 'qa.runtime_error',
      severity: 'error',
      frame,
      selector: err.source || undefined,
      message: `${label}：${err.message.slice(0, 240)}`,
      metric: { kind: err.kind },
    });
  }
  return issues;
}

/** 汇总单帧全部探针样本与可选截图统计。 */
export function evaluateFrameSample(
  sample: RawFrameSample,
  screenshotStats: FrameStats | null,
  options?: SafeAreaEvalOptions,
): { issues: QAProbeIssue[]; frameStats: QAFrameStats | null } {
  const issues: QAProbeIssue[] = [
    ...evaluateRuntimeErrors(sample.frame, sample.runtime_errors),
    ...evaluateTextOverlaps(sample.frame, sample.texts),
    ...evaluateSafeAreaOverflow(sample.frame, sample.texts, sample.safe_area, options),
    ...evaluateHeroFrustum(sample.frame, sample.heroes),
  ];
  let frameStats: QAFrameStats | null = null;
  if (screenshotStats) {
    const blankRes = evaluateBlankFrame(sample.frame, screenshotStats);
    frameStats = blankRes.entry;
    if (blankRes.issue) issues.push(blankRes.issue);
  }
  return { issues, frameStats };
}

/** 格式化单条探针问题用于终端 / MCP 简报。 */
export function formatQAIssue(issue: QAProbeIssue): string {
  const target = issue.selector ? ` (${issue.selector})` : '';
  return `[${issue.code}] f${issue.frame}${target} ${issue.message}`;
}

/** 构造最终探针报告。 */
export function buildQAProbeReport(
  sceneDir: string,
  entry: string,
  framesChecked: number[],
  elapsedMs: number,
  issues: QAProbeIssue[],
  frameStats: QAFrameStats[],
): QAProbeReport {
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warn');
  const passed = errors.length === 0;
  return {
    schema: QAProbeSchemaVersion,
    schema_version: QAProbeSchemaVersion,
    ok: passed,
    passed,
    scene_dir: sceneDir,
    entry,
    frames_checked: framesChecked,
    elapsed_ms: elapsedMs,
    issues,
    errors,
    warnings,
    frame_stats: frameStats,
  };
}

/** 可选：基于连续截屏 RGB 帧执行轻量 blink_map 频闪诊断（只产 warn，不改变既有阻断阈值）。 */
export function evaluateBlinkSamples(
  frames: readonly { frame: number; rgb: Uint8Array; width: number; height: number }[],
  fps: number,
): { summary: BlinkMapSummary | null; warnings: QAProbeIssue[] } {
  if (frames.length < 3) return { summary: null, warnings: [] };
  const first = frames[0]!;
  if (frames.some((f) => f.width !== first.width || f.height !== first.height)) return { summary: null, warnings: [] };
  const report = analyzeBlinkFrames(
    frames.map((f) => f.rgb),
    first.width,
    first.height,
    { fps },
  );
  const warnings: QAProbeIssue[] = report.events.map((ev) => ({
    code: 'qa.flicker',
    severity: 'warn',
    frame: frames[ev.peak_frame]?.frame ?? ev.peak_frame,
    message: ev.message,
    metric: { peak_delta: ev.peak_delta, flicker_score: report.flickerScore, kind: ev.kind },
  }));
  return { summary: summarizeBlinkMap(report), warnings };
}

function truncateText(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const chars = [...clean];
  return chars.length > 24 ? chars.slice(0, 24).join('') + '…' : clean;
}
