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
import { marshalIndent } from '../gojson';
import type { TransitionEngine, TransitionPrimitive } from './transitions';

export const SeamsReportSchemaVersion = 1;
export const DefaultSeamsReportRel = 'production/seams-report.json';

export const ConcatReceiptSchemaVersion = 1;
export const DefaultConcatReceiptName = 'concat.json';
export const DefaultMuxLineageName = 'mux-lineage.json';

export interface MuxLineageReceipt {
  schema_version: number;
  recorded_at: string;
  source?: string;
  output?: string;
  source_video_sha256: string;
  output_video_sha256: string;
}

export interface SeamReportEntry {
  from: string;
  to: string;
  device: string;
  style_shift?: string;
  bridge?: string;
  from_sha256?: string;
  to_sha256?: string;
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
  /** 拼接时该交界在母版时间轴上的切点帧号（供 review 校验回执与当前计划切点一致）。 */
  cut_frame?: number;
  device: string;
  style_shift?: string;
  motion_effects?: string[];
  /** 抹平前实测的前镜末帧与后镜首帧 RGB 均值绝对差（0–255）。 */
  raw_difference: number;
  /** 向后兼容字段：与 raw_difference 保持一致。 */
  difference: number;
  /** 转场/兜底模式标识（含历史 static_crossfade 与新版电影级动态桥接模式）。 */
  fallback_mode: string;
  /** 桥接执行引擎（ffmpeg_moving_bridge / none）。 */
  transition_engine?: TransitionEngine;
  /** 派发的转场原语（whip_pan / dof_push / occlusion_sweep / soft_dissolve / match_cut_fallback / stylized_*）。 */
  transition_primitive?: TransitionPrimitive;
  /** 是否属于符合电影级隐形剪辑标准的动态帧桥接（未修复的 match/carry 或风格化转场为 false）。 */
  cinema_compliant?: boolean;
  /** 单侧动态帧半窗口 k 与桥接总时长（秒）。 */
  half_window_frames?: number;
  duration_seconds?: number;
  /** 仅当连续性无法被像素滤镜诚实修复（如未解决的 match/carry 或旧版静态叠化）时为 true。 */
  degraded: boolean;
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
  /** 非阻断的电影剪辑克制提示（例如 whip_pan > 3 或 soft_dissolve > 2）。 */
  restraint_warnings?: string[];
  degraded: boolean;
  degraded_ratio: number;
  ok: boolean;
}

export interface ReadConcatReceiptOptions {
  /** 可选：混音/封装产出的血缘凭证路径列表（如 machine-qc.json、mux-lineage.json），同时核对 source_video_sha256 与 output_video_sha256。 */
  lineagePaths?: readonly string[];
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

/** 原子写出混音/封装视频血缘凭证（mux-lineage.json）。 */
export function writeMuxLineageJSON(lineage: MuxLineageReceipt, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  atomicWrite(target, Buffer.from(marshalIndent(lineage) + '\n', 'utf8'), 0o644);
}

function lineageMatchesVideo(lineagePath: string, targetVideoSha: string, receiptMasterSha: string): boolean {
  if (!fs.existsSync(lineagePath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(lineagePath, 'utf8')) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const srcSha = typeof parsed.source_video_sha256 === 'string' ? parsed.source_video_sha256.trim() : '';
    const outSha = typeof parsed.output_video_sha256 === 'string' ? parsed.output_video_sha256.trim() : '';
    return srcSha !== '' && outSha !== '' && outSha === targetVideoSha && srcSha === receiptMasterSha;
  } catch {
    return false;
  }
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
 * 读取 concat.json 并按目标视频 SHA-256（或经密码学验证的混音/封装血缘）校验时效性：
 * 1) 目标视频即静音母版时，video_sha256 直接逐字节匹配；
 * 2) 目标视频为混音/封装后的 candidate.mp4 / final.mp4 时，必须存在血缘凭证同时证明
 *    output_video_sha256 === sha256(videoPath) 且 source_video_sha256 === receipt.video_sha256；
 * 3) 均不匹配时标记 stale: true，绝不仅凭当前母版或帧数误认旧 candidate 的回执。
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
  if (!actualSha) return { receipt: null, stale: true, matchedBy: 'none' };
  if (actualSha === wantSha) {
    return { receipt, stale: false, matchedBy: 'exact' };
  }

  const videoDir = path.dirname(path.resolve(videoPath));
  const receiptDir = path.dirname(path.resolve(file));
  const candidates = [
    ...(opts.lineagePaths ?? []),
    path.join(videoDir, 'machine-qc.json'),
    path.join(videoDir, DefaultMuxLineageName),
    path.join(receiptDir, 'audio', 'machine-qc.json'),
    path.join(receiptDir, DefaultMuxLineageName),
  ];
  const seen = new Set<string>();
  for (const lineagePath of candidates) {
    const resolved = path.resolve(lineagePath);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    if (lineageMatchesVideo(resolved, actualSha, wantSha)) {
      return { receipt, stale: false, matchedBy: 'silent_master' };
    }
  }

  return { receipt: null, stale: true, matchedBy: 'none' };
}
