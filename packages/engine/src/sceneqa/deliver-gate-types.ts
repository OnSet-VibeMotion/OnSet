/**
 * 成品哈希交付证据锁（deliver-gate）的类型定义、文件 SHA-256 流式计算与证据文件解析。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DeliverGateSchemaVersion = 1;
export const DefaultQaReceiptFile = '.onset-qa-receipt.json';
export const DefaultDeliverMaxAgeHours = 72;

export type DeliverGateStatus = 'passed' | 'missing' | 'stale_hash' | 'expired' | 'failed_floor';
export type DeliverIssueCode = 'missing' | 'stale_hash' | 'expired' | 'failed_floor';
export type DeliverEvidenceKind = 'video_report' | 'plan_report' | 'unknown';

export interface DeliverEvidenceEntry {
  name: string;
  path?: string;
  kind?: DeliverEvidenceKind;
  requires_video_sha256?: boolean;
  ok: boolean;
  sha256?: string;
  video_sha256?: string;
  recorded_at?: string;
  summary?: string;
  blocking_errors?: string[];
  warnings?: string[];
  seam_degraded_count?: number;
  seams_skipped_count?: number;
  seams_failed_count?: number;
}

export interface DeliverReceipt {
  schema_version: number;
  video_path: string;
  video_sha256: string;
  video_size_bytes: number;
  recorded_at: string;
  expires_at?: string;
  ok: boolean;
  blocking_errors: string[];
  evidence: DeliverEvidenceEntry[];
}

export interface DeliverGateIssue {
  code: DeliverIssueCode;
  severity: 'error' | 'warn';
  message: string;
  suggestion: string;
}

export interface DeliverGateReport {
  schema_version: number;
  ok: boolean;
  status: DeliverGateStatus;
  video_path: string;
  video_sha256?: string;
  expected_sha256?: string;
  receipt_path?: string;
  receipt_kind: 'receipt' | 'review' | 'none';
  recorded_at?: string;
  age_seconds?: number;
  evidence_checked: number;
  issues: DeliverGateIssue[];
}

export interface RecordDeliverReceiptOptions {
  videoPath: string;
  receiptPath?: string;
  projectRoot?: string;
  evidencePaths?: string[];
  evidenceEntries?: DeliverEvidenceEntry[];
  ttlHours?: number;
  now?: Date | number;
}

export interface VerifyDeliverGateOptions {
  videoPath: string;
  receiptPath?: string;
  reviewPath?: string;
  projectRoot?: string;
  maxAgeHours?: number;
  verifyReferencedFiles?: boolean;
  strictSeams?: boolean;
  now?: Date | number;
}

/** 同步流式计算任意文件的 SHA-256 十六进制摘要（避免大 MP4 整文件读入内存）。 */
export function hashFileSha256Sync(filePath: string): string {
  const fd = fs.openSync(filePath, 'r');
  try {
    const hash = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

export function resolveNowMs(now?: Date | number): number {
  if (typeof now === 'number') return now;
  if (now instanceof Date) return now.getTime();
  return Date.now();
}

function isObjectRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

/** 严格按受支持报告的必要字段识别结构，拒绝 `{}`、`{"schema_version":1,"ok":true}` 或未绑定的模糊对象。 */
function classifyEvidenceReport(obj: Record<string, unknown>): {
  kind: DeliverEvidenceKind;
  requiresVideoSha: boolean;
  implicitPass: boolean;
} {
  const summary = isObjectRecord(obj.summary) ? obj.summary : null;
  const isJoinProfile = Array.isArray(obj.joins) && summary !== null && typeof summary.totalFrames === 'number';
  const isReviewReport =
    (isObjectRecord(obj.media) && Array.isArray(obj.problems)) ||
    (Array.isArray(obj.problems) && Array.isArray(obj.sheets)) ||
    (Array.isArray(obj.problems) && typeof obj.video_sha256 === 'string');
  const isFilmMetrics =
    summary !== null && typeof summary.total_frames === 'number' && Array.isArray(obj.cut_continuity);
  const isBlinkMap = typeof obj.flickerScore === 'number' && typeof obj.passed === 'boolean';
  const isFrameQc = summary !== null && Array.isArray(obj.issues) && typeof summary.verdict === 'string';
  const isSmearProbe = summary !== null && typeof summary.verdict === 'string' && typeof obj.passed === 'boolean';
  const isConcatReceipt =
    typeof obj.degraded === 'boolean' && Array.isArray(obj.smoothed) && typeof obj.seams_checked === 'boolean';

  if (isJoinProfile) return { kind: 'video_report', requiresVideoSha: true, implicitPass: true };
  if (isReviewReport || isFilmMetrics || isBlinkMap || isFrameQc || isSmearProbe || isConcatReceipt) {
    return { kind: 'video_report', requiresVideoSha: true, implicitPass: isFilmMetrics };
  }

  const isAntiSlideshow =
    typeof obj.verdict === 'string' && Array.isArray(obj.violations) && typeof obj.shot_count === 'number';
  const isSpatialLint = typeof obj.is_three_scene === 'boolean' && Array.isArray(obj.diagnostics);
  const isQaProbe = Array.isArray(obj.frames_checked) && Array.isArray(obj.errors);
  const isSceneLint =
    Array.isArray(obj.entries) &&
    Array.isArray(obj.files) &&
    Array.isArray(obj.findings) &&
    typeof obj.ok === 'boolean';

  if (isAntiSlideshow || isSpatialLint || isQaProbe || isSceneLint) {
    return { kind: 'plan_report', requiresVideoSha: false, implicitPass: false };
  }
  return { kind: 'unknown', requiresVideoSha: false, implicitPass: false };
}

/** 解析单个质检 JSON 报告并提取其摘要、视频绑定哈希、原始时间与阻断级错误。 */
export function inspectEvidenceJson(filePath: string): DeliverEvidenceEntry {
  const resolved = path.resolve(filePath);
  const name = path.basename(resolved, path.extname(resolved));
  if (!fs.existsSync(resolved)) {
    return { name, path: resolved, kind: 'unknown', ok: false, blocking_errors: [`质检证据文件不存在：${filePath}`] };
  }
  const sha256 = hashFileSha256Sync(resolved);
  const fileMtimeIso = new Date(fs.statSync(resolved).mtimeMs).toISOString();
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (err) {
    return {
      name,
      path: resolved,
      kind: 'unknown',
      ok: false,
      sha256,
      recorded_at: fileMtimeIso,
      blocking_errors: [`质检证据 JSON 解析失败：${(err as Error).message}`],
    };
  }
  if (!isObjectRecord(parsed)) {
    return {
      name,
      path: resolved,
      kind: 'unknown',
      ok: false,
      sha256,
      recorded_at: fileMtimeIso,
      blocking_errors: ['质检证据 JSON 根节点必须是对象'],
    };
  }

  const blockingErrors: string[] = [];
  const { kind, requiresVideoSha, implicitPass } = classifyEvidenceReport(parsed);
  if (kind === 'unknown') {
    blockingErrors.push('无法识别的质检证据格式（缺少受支持的质检报告结构或明确结论字段 ok / passed）');
  }

  let recordedAt = fileMtimeIso;
  if (parsed.recorded_at !== undefined) {
    if (typeof parsed.recorded_at !== 'string' || !Number.isFinite(Date.parse(parsed.recorded_at))) {
      blockingErrors.push(`质检证据 recorded_at 时间格式无效：${String(parsed.recorded_at)}`);
    } else {
      recordedAt = parsed.recorded_at;
    }
  }

  if (Array.isArray(parsed.problems)) {
    for (const p of parsed.problems) if (typeof p === 'string' && p.trim()) blockingErrors.push(p);
  }
  if (Array.isArray(parsed.errors)) {
    for (const e of parsed.errors) {
      if (typeof e === 'string' && e.trim()) blockingErrors.push(e);
      else if (isObjectRecord(e) && typeof e.message === 'string') blockingErrors.push(e.message);
    }
  }
  if (Array.isArray(parsed.violations)) {
    for (const v of parsed.violations) {
      if (isObjectRecord(v) && v.severity === 'fail' && typeof v.message === 'string' && v.message.trim()) {
        blockingErrors.push(v.message);
      }
    }
  }

  const okField =
    typeof parsed.ok === 'boolean' ? parsed.ok : typeof parsed.passed === 'boolean' ? parsed.passed : implicitPass;
  const videoSha =
    typeof parsed.video_sha256 === 'string' && parsed.video_sha256.trim() !== ''
      ? parsed.video_sha256.trim()
      : undefined;

  const warnings: string[] = [];
  if (Array.isArray(parsed.warnings)) {
    for (const w of parsed.warnings) if (typeof w === 'string' && w.trim()) warnings.push(w.trim());
  }
  let seamDegradedCount =
    typeof parsed.seam_degraded_count === 'number' && parsed.seam_degraded_count > 0
      ? Math.trunc(parsed.seam_degraded_count)
      : 0;
  let seamsSkippedCount =
    typeof parsed.seams_skipped_count === 'number' && parsed.seams_skipped_count > 0
      ? Math.trunc(parsed.seams_skipped_count)
      : 0;
  let seamsFailedCount =
    typeof parsed.seams_failed_count === 'number' && parsed.seams_failed_count > 0
      ? Math.trunc(parsed.seams_failed_count)
      : 0;
  if (parsed.degraded === true && Array.isArray(parsed.smoothed) && seamDegradedCount === 0) {
    const degradedItems = parsed.smoothed.filter((s) => isObjectRecord(s) && s.degraded !== false);
    seamDegradedCount = degradedItems.length > 0 ? degradedItems.length : parsed.smoothed.length;
    if (warnings.length === 0) {
      warnings.push(`拼接回执记录 ${seamDegradedCount} 处接缝被降级兜底`);
    }
  }
  if (parsed.seams_checked === false && Array.isArray(parsed.unverified_handoffs) && seamsSkippedCount === 0) {
    seamsSkippedCount = parsed.unverified_handoffs.filter(
      (u) => isObjectRecord(u) && u.reason === 'seams_skipped',
    ).length;
  }
  if (Array.isArray(parsed.unverified_handoffs) && seamsFailedCount === 0) {
    seamsFailedCount = parsed.unverified_handoffs.filter(
      (u) => isObjectRecord(u) && u.reason === 'seams_failed',
    ).length;
  }
  if (seamDegradedCount > 0 && !warnings.some((w) => w.includes('降级') || w.includes('static_crossfade'))) {
    warnings.push(`${name} 报告 ${seamDegradedCount} 处接缝被降级为静态叠化兜底`);
  }
  if (seamsSkippedCount > 0 && !warnings.some((w) => w.includes('scene_seams'))) {
    warnings.push(`${name} 报告 ${seamsSkippedCount} 处约定交接跳过了 scene_seams 修复`);
  }
  if (seamsFailedCount > 0 && !warnings.some((w) => w.includes('仍未通过'))) {
    warnings.push(`${name} 报告 ${seamsFailedCount} 处约定交接经 scene_seams 修复后仍未通过按帧核对`);
  }

  return {
    name,
    path: resolved,
    kind,
    requires_video_sha256: requiresVideoSha,
    ok: kind !== 'unknown' && okField && blockingErrors.length === 0,
    sha256,
    recorded_at: recordedAt,
    ...(videoSha ? { video_sha256: videoSha } : {}),
    ...(blockingErrors.length > 0 ? { blocking_errors: blockingErrors } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(seamDegradedCount > 0 ? { seam_degraded_count: seamDegradedCount } : {}),
    ...(seamsSkippedCount > 0 ? { seams_skipped_count: seamsSkippedCount } : {}),
    ...(seamsFailedCount > 0 ? { seams_failed_count: seamsFailedCount } : {}),
  };
}

/** 汇总证据清单或 review.json 中的接缝降级/跳过告警；strictSeams 开启时升级为阻断级错误。 */
export function collectDeliverSeamIssues(
  topObj: Record<string, unknown>,
  evidenceList: readonly DeliverEvidenceEntry[],
  strictSeams: boolean,
): { issues: DeliverGateIssue[]; blocked: boolean } {
  const issues: DeliverGateIssue[] = [];
  const severity: 'error' | 'warn' = strictSeams ? 'error' : 'warn';
  const suggestion = '先运行 onset scene seams scenes/ --json 修复交界，再重新拼接并刷新复查报告';

  if (typeof topObj.seam_degraded_count === 'number' && topObj.seam_degraded_count > 0) {
    issues.push({
      code: 'failed_floor',
      severity,
      message: `复查报告记录 ${topObj.seam_degraded_count} 处接缝被降级为静态叠化兜底`,
      suggestion,
    });
  }
  if (typeof topObj.seams_skipped_count === 'number' && topObj.seams_skipped_count > 0) {
    issues.push({
      code: 'failed_floor',
      severity,
      message: `复查报告记录 ${topObj.seams_skipped_count} 处约定交接跳过了 scene_seams 修复`,
      suggestion,
    });
  }
  if (typeof topObj.seams_failed_count === 'number' && topObj.seams_failed_count > 0) {
    issues.push({
      code: 'failed_floor',
      severity,
      message: `复查报告记录 ${topObj.seams_failed_count} 处约定交接经 scene_seams 修复后仍未通过按帧核对`,
      suggestion,
    });
  }
  for (const ev of evidenceList) {
    if (!ev || typeof ev !== 'object') continue;
    const hasSeamSignal =
      (ev.seam_degraded_count ?? 0) > 0 || (ev.seams_skipped_count ?? 0) > 0 || (ev.seams_failed_count ?? 0) > 0;
    if (Array.isArray(ev.warnings) && ev.warnings.length > 0) {
      for (const w of ev.warnings) {
        if (typeof w !== 'string' || !w.trim()) continue;
        issues.push({ code: 'failed_floor', severity, message: `[${ev.name}] ${w}`, suggestion });
      }
    } else if (hasSeamSignal) {
      issues.push({
        code: 'failed_floor',
        severity,
        message: `[${ev.name}] 存在接缝降级（${ev.seam_degraded_count ?? 0}）或跳过 scene_seams（${ev.seams_skipped_count ?? 0}）`,
        suggestion,
      });
    }
  }
  return { issues, blocked: strictSeams && issues.length > 0 };
}

/** 定位项目下的交付证据清单（.onset-qa-receipt.json）或兼容 review.json。 */
export function locateEvidenceSource(
  opts: VerifyDeliverGateOptions,
  videoResolved: string,
): { path: string; kind: 'receipt' | 'review' } | null {
  if (opts.receiptPath) {
    const p = path.resolve(opts.receiptPath);
    return fs.existsSync(p) ? { path: p, kind: 'receipt' } : null;
  }
  const root = opts.projectRoot ? path.resolve(opts.projectRoot) : path.dirname(videoResolved);
  const candidates: Array<{ path: string; kind: 'receipt' | 'review' }> = [
    { path: path.join(root, DefaultQaReceiptFile), kind: 'receipt' },
    { path: path.join(path.dirname(videoResolved), DefaultQaReceiptFile), kind: 'receipt' },
    { path: path.join(root, 'production', 'review', DefaultQaReceiptFile), kind: 'receipt' },
  ];
  if (opts.reviewPath) {
    candidates.push({ path: path.resolve(opts.reviewPath), kind: 'review' });
  } else {
    candidates.push(
      { path: path.join(root, 'production', 'review', 'review.json'), kind: 'review' },
      { path: path.join(path.dirname(videoResolved), 'review.json'), kind: 'review' },
    );
  }
  for (const c of candidates) {
    if (fs.existsSync(c.path) && fs.statSync(c.path).isFile()) return c;
  }
  return null;
}
