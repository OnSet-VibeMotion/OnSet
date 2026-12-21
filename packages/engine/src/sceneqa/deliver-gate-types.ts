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

/** 识别受支持的质检报告结构，避免将空对象 `{}` 或分镜文件误判为通过证据。 */
function classifyEvidenceReport(
  obj: Record<string, unknown>,
  name: string,
): { kind: DeliverEvidenceKind; requiresVideoSha: boolean; implicitPass: boolean } {
  const summary = isObjectRecord(obj.summary) ? obj.summary : null;
  const isJoinProfile = Array.isArray(obj.joins) && summary !== null && typeof summary.totalFrames === 'number';
  const isReviewReport =
    isObjectRecord(obj.media) ||
    (Array.isArray(obj.problems) && (Array.isArray(obj.sheets) || name.toLowerCase().includes('review')));
  const isFilmMetrics =
    summary !== null && typeof summary.total_frames === 'number' && Array.isArray(obj.cut_continuity);
  const isBlinkMap = typeof obj.flickerScore === 'number' && typeof obj.passed === 'boolean';
  const isFrameQc = summary !== null && Array.isArray(obj.issues) && typeof obj.schema_version === 'number';
  const isSmearProbe = summary !== null && typeof summary.verdict === 'string' && typeof obj.passed === 'boolean';
  const hasVideoBindingField = typeof obj.video_sha256 === 'string' || typeof obj.video_path === 'string';

  if (isJoinProfile) return { kind: 'video_report', requiresVideoSha: true, implicitPass: true };
  if (isReviewReport || isFilmMetrics || isBlinkMap || isFrameQc || isSmearProbe || hasVideoBindingField) {
    return { kind: 'video_report', requiresVideoSha: true, implicitPass: isFilmMetrics };
  }

  const isAntiSlideshow = typeof obj.verdict === 'string' && Array.isArray(obj.violations);
  const isSpatialLint = typeof obj.is_three_scene === 'boolean' && Array.isArray(obj.diagnostics);
  const isQaProbe = Array.isArray(obj.frames_checked) && Array.isArray(obj.errors);
  const hasExplicitBool = typeof obj.ok === 'boolean' || typeof obj.passed === 'boolean';
  const hasQaSignal =
    typeof obj.schema_version === 'number' ||
    Array.isArray(obj.problems) ||
    Array.isArray(obj.errors) ||
    Array.isArray(obj.violations) ||
    Array.isArray(obj.diagnostics) ||
    Array.isArray(obj.issues) ||
    typeof obj.verdict === 'string';

  if (isAntiSlideshow || isSpatialLint || isQaProbe || (hasExplicitBool && hasQaSignal)) {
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
  const { kind, requiresVideoSha, implicitPass } = classifyEvidenceReport(parsed, name);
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
  };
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
