// QA 探针规则判定与阈值过滤（纯函数，无浏览器/IO 副作用）。
import { formatFixed } from '../gofmt';
import { type FrameStats, isBlank, isDark } from '../mediaprobe';
import {
  type QAFrameStats,
  type QAProbeIssue,
  type QAProbeReport,
  QAProbeSchemaVersion,
  QAThresholds,
  type RawFrameSample,
  type RawHeroSample,
  type RawSafeArea,
  type RawTextBox,
  type SafeAreaRect,
} from './types';

function isAncestor(a: RawTextBox, b: RawTextBox): boolean {
  return a.ancestor_ids.includes(b.node_id) || b.ancestor_ids.includes(a.node_id);
}

function isSameSubtitleGroup(a: RawTextBox, b: RawTextBox): boolean {
  if (!a.is_subtitle || !b.is_subtitle) return false;
  if (a.subtitle_group && b.subtitle_group && a.subtitle_group === b.subtitle_group) return true;
  // 同一条字幕容器内同行/多行文本互相不判重叠。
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

/** 计算 Box3 8 个角点并经列主序 4×4 viewProjection 矩阵投到裁剪空间。 */
export function projectBoxToClip(
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  m: readonly number[],
): Array<[number, number, number, number]> | null {
  if (m.length !== 16 || !m.every(Number.isFinite)) return null;
  if (!min.every(Number.isFinite) || !max.every(Number.isFinite)) return null;
  const xs = [min[0], max[0]];
  const ys = [min[1], max[1]];
  const zs = [min[2], max[2]];
  const corners: Array<[number, number, number, number]> = [];
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const cx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
        const cy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
        const cz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
        const cw = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
        if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz) || !Number.isFinite(cw)) {
          return null;
        }
        corners.push([cx, cy, cz, cw]);
      }
    }
  }
  return corners;
}

/** 3. 3D 视锥与主体包围盒判定（frustum_out / frustum_clip / nan_transform）。 */
export function evaluateHeroFrustum(frame: number, heroes: readonly RawHeroSample[]): QAProbeIssue[] {
  const issues: QAProbeIssue[] = [];
  for (const hero of heroes) {
    const selector = `3d:${hero.id}`;
    if (hero.nan_transform) {
      issues.push({
        code: 'qa.nan_transform',
        severity: 'error',
        frame,
        selector,
        message: `3D 主体 ${hero.id} 或相机矩阵含 NaN/Infinity`,
        metric: { hero: hero.id },
      });
      continue;
    }
    if (hero.hidden) continue;
    if (!hero.box_min || !hero.box_max || !hero.view_projection) continue;
    const clip = projectBoxToClip(hero.box_min, hero.box_max, hero.view_projection);
    if (!clip) {
      issues.push({
        code: 'qa.nan_transform',
        severity: 'error',
        frame,
        selector,
        message: `3D 主体 ${hero.id} 投影矩阵或包围盒含非有限数值`,
        metric: { hero: hero.id },
      });
      continue;
    }

    // 任一裁剪平面把 8 个顶点全部挡在外侧，或全部位于相机背后（w <= 0）→ 彻底出画。
    const allLeft = clip.every(([x, , , w]) => x < -w);
    const allRight = clip.every(([x, , , w]) => x > w);
    const allBottom = clip.every(([, y, , w]) => y < -w);
    const allTop = clip.every(([, y, , w]) => y > w);
    const allNear = clip.every(([, , z, w]) => z < -w);
    const allFar = clip.every(([, , z, w]) => z > w);
    const allBehind = clip.every(([, , , w]) => w <= 0);
    if (allLeft || allRight || allBottom || allTop || allNear || allFar || allBehind) {
      issues.push({
        code: 'qa.frustum_out',
        severity: 'error',
        frame,
        selector,
        message: `3D 主体 ${hero.id} 8 个包围盒顶点全部在相机视锥外（彻底出画）`,
        metric: { hero: hero.id, screen_ratio: 0 },
      });
      continue;
    }

    const frontCorners = clip.filter(([, , , w]) => w > 1e-6);
    const crossesNear = frontCorners.length < clip.length || clip.some(([, , z, w]) => z < -w);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let insideCount = 0;
    for (const [cx, cy, cz, cw] of frontCorners) {
      const nx = cx / cw;
      const ny = cy / cw;
      const nz = cz / cw;
      if (nx < minX) minX = nx;
      if (nx > maxX) maxX = nx;
      if (ny < minY) minY = ny;
      if (ny > maxY) maxY = ny;
      if (Math.abs(nx) <= 1 && Math.abs(ny) <= 1 && Math.abs(nz) <= 1) insideCount++;
    }
    const projW = Math.max(0, maxX - minX);
    const projH = Math.max(0, maxY - minY);
    const projArea = projW * projH;
    const visW = Math.max(0, Math.min(1, maxX) - Math.max(-1, minX));
    const visH = Math.max(0, Math.min(1, maxY) - Math.max(-1, minY));
    const visArea = visW * visH;
    const screenRatio = visArea / 4.0;
    const clipRatio = projArea > 0 ? Math.max(0, 1 - visArea / projArea) : 1;

    if (visArea <= 0 || (insideCount === 0 && !crossesNear && screenRatio === 0)) {
      issues.push({
        code: 'qa.frustum_out',
        severity: 'error',
        frame,
        selector,
        message: `3D 主体 ${hero.id} 投影完全落在画幅外`,
        metric: { hero: hero.id, screen_ratio: 0 },
      });
      continue;
    }
    if (screenRatio < QAThresholds.minHeroScreenRatio) {
      issues.push({
        code: 'qa.frustum_out',
        severity: 'error',
        frame,
        selector,
        message: `3D 主体 ${hero.id} 屏幕投影占比仅 ${formatFixed(screenRatio * 100, 2)}%（低于 0.5%，过小或已出画）`,
        metric: { hero: hero.id, screen_ratio: Number(formatFixed(screenRatio, 5)) },
      });
      continue;
    }
    if (crossesNear || clipRatio > QAThresholds.maxHeroClipRatio) {
      const reason = crossesNear ? '穿越相机近裁剪面' : `被画幅边缘裁切 ${formatFixed(clipRatio * 100, 1)}%`;
      issues.push({
        code: 'qa.frustum_clip',
        severity: 'warn',
        frame,
        selector,
        message: `3D 主体 ${hero.id} ${reason}`,
        metric: {
          hero: hero.id,
          screen_ratio: Number(formatFixed(screenRatio, 4)),
          clip_ratio: Number(formatFixed(clipRatio, 4)),
          crosses_near: crossesNear,
        },
      });
    }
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

/** 汇总单帧全部探针样本与可选截图统计。 */
export function evaluateFrameSample(
  sample: RawFrameSample,
  screenshotStats: FrameStats | null,
): { issues: QAProbeIssue[]; frameStats: QAFrameStats | null } {
  const issues: QAProbeIssue[] = [];
  const seenErrors = new Set<string>();
  for (const err of sample.runtime_errors) {
    const key = normalizeErrorKey(err.kind, err.message);
    if (seenErrors.has(key)) continue;
    seenErrors.add(key);
    const label = err.kind === 'webglcontextlost' ? 'WebGL 上下文丢失' : '运行时未捕获异常';
    issues.push({
      code: 'qa.runtime_error',
      severity: 'error',
      frame: sample.frame,
      selector: err.source || undefined,
      message: `${label}：${err.message.slice(0, 240)}`,
      metric: { kind: err.kind },
    });
  }
  issues.push(...evaluateTextOverlaps(sample.frame, sample.texts));
  issues.push(...evaluateSafeAreaOverflow(sample.frame, sample.texts, sample.safe_area));
  issues.push(...evaluateHeroFrustum(sample.frame, sample.heroes));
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
  return {
    schema_version: QAProbeSchemaVersion,
    ok: errors.length === 0,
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
