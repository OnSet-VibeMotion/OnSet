/**
 * 接缝修复回执（seams-report.json）与拼接回执（concat.json）的统一数据结构与读写校验。
 *
 * 将 scene_seams 的执行证据与 concat 阶段 smoothSeams 降级详情绑定视频 SHA-256 落盘，
 * 使 review 与 deliver-gate 能够识破静态叠化对交界差异的掩盖，防止静默绿灯放行。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { marshalIndent } from '../gojson';

export const SeamsReportSchemaVersion = 1;
export const DefaultSeamsReportRel = 'production/seams-report.json';

export const ConcatReceiptSchemaVersion = 1;
export const DefaultConcatReceiptName = 'concat.json';

export interface SeamReportEntry {
  from: string;
  to: string;
  device: string;
  status: 'fixed' | 'failed' | 'joined';
  before: number;
  after?: number;
  problems?: string[];
}

export interface SeamsReport {
  schema_version: number;
  recorded_at: string;
  scenes_dir: string;
  ok: boolean;
  total_handoffs: number;
  fixed_count: number;
  joined_count: number;
  failed_count: number;
  seams: SeamReportEntry[];
}

export interface ConcatSmoothedSeam {
  from: string;
  to: string;
  device: string;
  style_shift?: string;
  motion_effects?: string[];
  /** 抹平前实测的前镜末帧与后镜首帧 RGB 均值绝对差（0–255）。 */
  raw_difference: number;
  /** 向后兼容字段：与 raw_difference 保持一致。 */
  difference: number;
  fallback_mode: 'static_crossfade';
  degraded: true;
}

export interface ConcatUnverifiedHandoff {
  from: string;
  to: string;
  device: string;
  reason: 'seams_skipped' | 'seams_failed';
  raw_difference?: number;
}

export interface ConcatReceipt {
  schema: number;
  schema_version: number;
  recorded_at: string;
  out: string;
  video_sha256: string;
  scenes: number;
  duration_seconds: number;
  declared_handoffs: number;
  seams_checked: boolean;
  seams_report_path?: string;
  unverified_handoffs: ConcatUnverifiedHandoff[];
  smoothed: ConcatSmoothedSeam[];
  warnings: string[];
  degraded: boolean;
  degraded_ratio: number;
  ok: boolean;
}

export interface ReadConcatReceiptOptions {
  /** 可选：项目静音母版路径（用于混音后的 candidate.mp4 / final.mp4 按静音母版血缘核对 concat.json）。 */
  silentMasterPath?: string;
  /** 可选：待复查影片去除品牌片头/片尾后的正片预期帧数，用于校验血缘时长一致。 */
  expectedFrames?: number;
  /** 可选：项目帧率，用于将 receipt.duration_seconds 换算为帧数比对。 */
  fps?: number;
}

export interface ReadConcatReceiptResult {
  receipt: ConcatReceipt | null;
  stale: boolean;
  matchedBy: 'exact' | 'silent_master' | 'none';
}

/** 同步流式计算视频文件的 SHA-256 十六进制摘要（避免大文件一次性读入内存）。 */
export function hashVideoSha256Sync(filePath: string): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const hash = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
    }
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** 原子写出 seams-report.json。 */
export function writeSeamsReportJSON(report: SeamsReport, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  atomicWrite(target, Buffer.from(marshalIndent(report) + '\n', 'utf8'), 0o644);
}

/** 读取 seams-report.json；不存在或结构无效时返回 null。 */
export function readSeamsReport(file: string): SeamsReport | null {
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SeamsReport>;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.seams)) return null;
    return parsed as SeamsReport;
  } catch {
    return null;
  }
}

/** 原子写出 concat.json 回执。 */
export function writeConcatReceiptJSON(receipt: ConcatReceipt, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  atomicWrite(target, Buffer.from(marshalIndent(receipt) + '\n', 'utf8'), 0o644);
}

function isConcatReceiptShape(val: unknown): val is ConcatReceipt {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const obj = val as Record<string, unknown>;
  return (
    typeof obj.degraded === 'boolean' &&
    Array.isArray(obj.smoothed) &&
    typeof obj.seams_checked === 'boolean' &&
    Array.isArray(obj.warnings)
  );
}

/**
 * 读取 concat.json 并按目标视频 SHA-256（或静音母版血缘）校验时效性：
 * 1) 目标视频即静音母版时，video_sha256 直接逐字节匹配；
 * 2) 目标视频为混音后的 candidate.mp4 / final.mp4 时，若 concat.json 的 video_sha256 与当前
 *    silent-master.mp4 逐字节匹配且正片帧数一致，则按血缘承接该拼接回执；
 * 3) 均不匹配时标记 stale: true，忽略过时回执。
 */
export function readConcatReceiptForVideo(
  file: string,
  videoPath: string,
  opts: ReadConcatReceiptOptions = {},
): ReadConcatReceiptResult {
  if (!fs.existsSync(file)) return { receipt: null, stale: false, matchedBy: 'none' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { receipt: null, stale: false, matchedBy: 'none' };
  }
  if (!isConcatReceiptShape(parsed)) return { receipt: null, stale: false, matchedBy: 'none' };
  const receipt = parsed;
  const wantSha = typeof receipt.video_sha256 === 'string' ? receipt.video_sha256.trim() : '';
  if (!wantSha) return { receipt: null, stale: true, matchedBy: 'none' };

  const actualSha = hashVideoSha256Sync(videoPath);
  if (actualSha && actualSha === wantSha) {
    return { receipt, stale: false, matchedBy: 'exact' };
  }

  const candidateMasters = [
    opts.silentMasterPath,
    receipt.out ? path.resolve(path.dirname(file), path.basename(receipt.out)) : undefined,
    receipt.out && path.isAbsolute(receipt.out) ? receipt.out : undefined,
  ].filter((p): p is string => Boolean(p));

  for (const master of candidateMasters) {
    if (!fs.existsSync(master)) continue;
    const masterSha = hashVideoSha256Sync(master);
    if (!masterSha || masterSha !== wantSha) continue;
    if (
      opts.expectedFrames &&
      opts.expectedFrames > 0 &&
      opts.fps &&
      opts.fps > 0 &&
      typeof receipt.duration_seconds === 'number' &&
      receipt.duration_seconds > 0
    ) {
      const receiptFrames = goRound(receipt.duration_seconds * opts.fps);
      if (Math.abs(receiptFrames - opts.expectedFrames) > 2) continue;
    }
    return { receipt, stale: false, matchedBy: 'silent_master' };
  }

  return { receipt: null, stale: true, matchedBy: 'none' };
}
