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

export interface DeliverEvidenceEntry {
  name: string;
  path?: string;
  ok: boolean;
  sha256?: string;
  video_sha256?: string;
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

/** 解析单个质检 JSON 报告并提取其摘要、视频绑定哈希与阻断级错误。 */
export function inspectEvidenceJson(filePath: string): DeliverEvidenceEntry {
  const resolved = path.resolve(filePath);
  const name = path.basename(resolved, path.extname(resolved));
  if (!fs.existsSync(resolved)) {
    return { name, path: resolved, ok: false, blocking_errors: [`质检证据文件不存在：${filePath}`] };
  }
  const sha256 = hashFileSha256Sync(resolved);
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (err) {
    return {
      name,
      path: resolved,
      ok: false,
      sha256,
      blocking_errors: [`质检证据 JSON 解析失败：${(err as Error).message}`],
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { name, path: resolved, ok: false, sha256, blocking_errors: ['质检证据 JSON 根节点必须是对象'] };
  }
  const obj = parsed as Record<string, unknown>;
  const blockingErrors: string[] = [];
  if (Array.isArray(obj.problems)) {
    for (const p of obj.problems) if (typeof p === 'string' && p.trim()) blockingErrors.push(p);
  }
  if (Array.isArray(obj.errors)) {
    for (const e of obj.errors) {
      if (typeof e === 'string' && e.trim()) blockingErrors.push(e);
      else if (e && typeof e === 'object' && typeof (e as Record<string, unknown>).message === 'string') {
        blockingErrors.push((e as Record<string, unknown>).message as string);
      }
    }
  }
  if (Array.isArray(obj.violations)) {
    for (const v of obj.violations) {
      if (v && typeof v === 'object' && (v as Record<string, unknown>).severity === 'fail') {
        const msg = (v as Record<string, unknown>).message;
        if (typeof msg === 'string' && msg.trim()) blockingErrors.push(msg);
      }
    }
  }
  const okField = typeof obj.ok === 'boolean' ? obj.ok : typeof obj.passed === 'boolean' ? obj.passed : true;
  const videoSha = typeof obj.video_sha256 === 'string' ? obj.video_sha256 : undefined;
  return {
    name,
    path: resolved,
    ok: okField && blockingErrors.length === 0,
    sha256,
    ...(videoSha ? { video_sha256: videoSha } : {}),
    ...(blockingErrors.length > 0 ? { blocking_errors: blockingErrors } : {}),
  };
}
