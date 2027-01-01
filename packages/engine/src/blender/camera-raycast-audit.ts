/**
 * Pre-render camera occlusion audit. Casts a ray along each camera view and flags meshes
 * closer than the clearance distance. The generated script is read-only and always runs
 * with --disable-autoexec.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { cameraRaycastAuditPythonSource } from './camera-raycast-audit-script';
import { existingFile, outputPath, parseFrames } from './paths';
import { BlenderProcessError, type BlenderRunResult, type RunBlenderOptions, runBlender } from './runner';

export { cameraClearanceHint, cameraRaycastAuditPythonSource } from './camera-raycast-audit-script';

export interface CameraRaycastFinding {
  scene: string;
  camera: string;
  frame: number;
  occluder: string;
  hitDistance: number;
  hint: string;
}

export interface CameraRaycastAuditOptions {
  minClearanceM?: number;
  ignoreNames?: readonly string[];
  frames?: string;
  outPath?: string;
  env?: Record<string, string | undefined>;
  executable?: string;
  projectDir?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  tempRoot?: string;
  runner?: (options: RunBlenderOptions) => Promise<BlenderRunResult>;
}

export interface CameraRaycastAuditReport {
  ok: true;
  available: boolean;
  totalChecked: number;
  blockedCount: number;
  findings: CameraRaycastFinding[];
  minClearanceM: number;
  ignoreNames: string[];
  readOnly: true;
  disableAutoexec: true;
  reason?: string;
  reportPath?: string;
  executable?: string | null;
}

const MaxAuditFrames = 256;

export function normalizeIgnoreNames(names: readonly string[] | undefined): string[] {
  const cleaned = (names ?? [])
    .flatMap((name) => name.split(','))
    .map((name) => name.trim())
    .filter(Boolean);
  if (cleaned.length > 64) throw new Error('--ignore-names 最多 64 个名称');
  for (const name of cleaned) {
    if (name.includes('\0') || name.includes('/') || name.includes('\\')) {
      throw new Error(`--ignore-names 含非法名称：${name}`);
    }
  }
  return [...new Set(cleaned)].sort();
}

export function normalizeMinClearance(value: number | undefined): number {
  const clearance = value ?? 2;
  if (!Number.isFinite(clearance) || clearance <= 0 || clearance > 1000) {
    throw new Error('--min-clearance-m 必须是 0 到 1000 之间的正数');
  }
  return clearance;
}

function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function asFinding(value: unknown): CameraRaycastFinding {
  const row = value as Record<string, unknown>;
  if (!row || typeof row.camera !== 'string' || typeof row.occluder !== 'string' || typeof row.hint !== 'string') {
    throw new Error('相机审计 findings 缺少 camera、occluder 或 hint');
  }
  const frame = Number(row.frame);
  const hitDistance = Number(row.hitDistance);
  if (!Number.isInteger(frame) || !Number.isFinite(hitDistance)) throw new Error('相机审计 findings 的帧号或距离无效');
  return {
    scene: typeof row.scene === 'string' ? row.scene : '',
    camera: row.camera,
    frame,
    occluder: row.occluder,
    hitDistance,
    hint: row.hint,
  };
}

export async function auditBlenderCameras(
  blend: string,
  options: CameraRaycastAuditOptions = {},
): Promise<CameraRaycastAuditReport> {
  const source = existingFile(blend, 'blend', '.blend');
  const minClearanceM = normalizeMinClearance(options.minClearanceM);
  const ignoreNames = normalizeIgnoreNames(options.ignoreNames);
  const frames = options.frames?.trim() ? parseFrames(options.frames) : undefined;
  if (frames && frames.length > MaxAuditFrames) throw new Error(`--frames 在相机审计中最多 ${MaxAuditFrames} 帧`);
  const blendSha = sha256File(source);
  const temporary = fs.mkdtempSync(path.join(options.tempRoot ?? os.tmpdir(), 'onset-camera-raycast-'));
  const scriptPath = path.join(temporary, 'camera_raycast_audit.py');
  const reportPath = options.outPath ? outputPath(options.outPath, 'out', '.json') : undefined;
  try {
    fs.writeFileSync(scriptPath, cameraRaycastAuditPythonSource(), { mode: 0o600 });
    const args = ['--min-clearance-m', String(minClearanceM), '--ignore-names', ignoreNames.join(',')];
    if (frames) args.push('--frames', frames.join(','));
    const result = await (options.runner ?? runBlender)({
      script: scriptPath,
      blend: source,
      disableAutoexec: true,
      env: options.env,
      executable: options.executable,
      projectDir: options.projectDir,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      args,
    });
    if (sha256File(source) !== blendSha) throw new Error(`相机审计意外改写了源 .blend：${source}`);
    const base = {
      minClearanceM,
      ignoreNames,
      readOnly: true as const,
      disableAutoexec: true as const,
      ...(reportPath ? { reportPath } : {}),
    };
    if (result.code === 2 && result.installHint !== undefined) {
      const report: CameraRaycastAuditReport = {
        ok: true,
        available: false,
        totalChecked: 0,
        blockedCount: 0,
        findings: [],
        reason: result.error ?? result.installHint,
        ...base,
      };
      if (reportPath) atomicWrite(reportPath, `${marshalIndent(report)}\n`, 0o644);
      return report;
    }
    if (!result.ok || !result.data) {
      throw new BlenderProcessError(
        result.code === 0 ? 1 : result.code,
        result.error ?? '相机审计没有返回 JSON',
        result,
      );
    }
    const findings = Array.isArray(result.data.findings) ? result.data.findings.map(asFinding) : [];
    const report: CameraRaycastAuditReport = {
      ok: true,
      available: true,
      totalChecked: Number(result.data.totalChecked ?? findings.length),
      blockedCount: Number(result.data.blockedCount ?? findings.length),
      findings,
      executable: result.executable,
      ...base,
    };
    if (!Number.isFinite(report.totalChecked) || !Number.isFinite(report.blockedCount)) {
      throw new Error('相机审计计数无效');
    }
    if (reportPath) atomicWrite(reportPath, `${marshalIndent(report)}\n`, 0o644);
    return report;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
