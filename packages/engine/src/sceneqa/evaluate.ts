// QA 探针规则判定与阈值过滤（纯函数，无浏览器/IO 副作用）。
import { formatFixed } from '../gofmt';
import { type FrameStats, isBlank, isDark } from '../mediaprobe';
import { evaluateHeroFrustum } from './frustum';
import {
  type QAFrameStats,
  type QAProbeIssue,
  type QAProbeReport,
  QAProbeSchemaVersion,
  QAThresholds,
  type RawFrameSample,
  type RawRuntimeError,
  type RawSafeArea,
  type RawTextBox,
  type SafeAreaRect,
} from './types';

export { evaluateHeroFrustum, projectBoxToClip } from './frustum';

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

/** 2. 安全框溢出判定（字幕对 subtitles，正文对 critical_text 或 main_content，4px 容差）。 */
export function evaluateSafeAreaOverflow(
  frame: number,
  boxes: readonly RawTextBox[],
  safeArea: RawSafeArea | null,
): QAProbeIssue[] {
  if (!safeArea) return [];
  const issues: QAProbeIssue[] = [];
  const tol = QAThresholds.safeAreaTolerancePx;
  for (const box of boxes) {
    if (box.width <= 0 || box.height <= 0) continue;
    const targetName = box.is_subtitle ? 'subtitles' : safeArea.critical_text ? 'critical_text' : 'main_content';
    const rect = box.is_subtitle ? safeArea.subtitles : (safeArea.critical_text ?? safeArea.main_content);
    if (!rect) continue;
    const dirs = measureOverflow(box, rect, tol);
    if (dirs.length === 0) continue;
    const summary = dirs.map(([side, px]) => `${side} +${px}px`).join(', ');
    const maxPx = Math.max(...dirs.map(([, px]) => px));
    issues.push({
      code: 'qa.safe_area_overflow',
      severity: 'error',
      frame,
      selector: box.selector,
      message: `文字超出安全区 ${targetName}（${summary}，内容 "${truncateText(box.text)}"）`,
      metric: {
        safe_area: targetName,
        max_overflow_px: maxPx,
        overflow: summary,
      },
    });
  }
  return issues;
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
): { issues: QAProbeIssue[]; frameStats: QAFrameStats | null } {
  const issues: QAProbeIssue[] = [
    ...evaluateRuntimeErrors(sample.frame, sample.runtime_errors),
    ...evaluateTextOverlaps(sample.frame, sample.texts),
    ...evaluateSafeAreaOverflow(sample.frame, sample.texts, sample.safe_area),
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

function truncateText(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const chars = [...clean];
  return chars.length > 24 ? chars.slice(0, 24).join('') + '…' : clean;
}
