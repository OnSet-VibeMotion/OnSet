/** Shared Visual QA types and symlink-safe filesystem/JSON helpers. */
import fs from 'node:fs';
import path from 'node:path';
import type { ArgusCheckSummary, ArgusIssue, ArgusSkippedCheck } from '../argus';
import type { FindingItem } from '../sceneqa/findings-ledger';
import { isEnvFile } from './api_ui';

export type QaPreflightStatus = 'pass' | 'warn' | 'fail';

export interface QaPreflightSummary {
  status: QaPreflightStatus;
  ranAt: string;
  cached: boolean;
  mode: 'preflight' | 'full';
  strict: boolean;
  pass: boolean;
  score: number;
  elapsedMs: number;
  checksRun: ArgusCheckSummary[];
  skippedChecks: ArgusSkippedCheck[];
  blockingIssues: ArgusIssue[];
  warnings: ArgusIssue[];
}

export interface QaFindingsTally {
  total: number;
  open: number;
  settled: number;
  unverified: number;
  allVerifiedAndClosed: boolean;
  byState: { open: number; note: number; repair: number; dismissed: number; explained: number; left: number };
}

export interface QaFindingsSummary {
  ledgerPath: string;
  exists: boolean;
  closed?: string;
  tally: QaFindingsTally;
  items: FindingItem[];
  error?: string;
}

export interface QaArtifactItem {
  path: string;
  url: string;
  name: string;
  size: number;
  mtimeMs: number;
  mimeType: 'image/png' | 'image/jpeg';
  width?: number;
  height?: number;
  sceneId?: string;
}

export interface QaShotLockCrop {
  tag: string;
  path: string;
  url: string;
  box: [number, number, number, number];
}

export interface QaShotLockItem {
  path: string;
  url: string;
  shotId: string;
  pass: boolean;
  budgetS: number;
  rulesOnly: boolean;
  rules: Record<string, boolean>;
  rulesFailed: string[];
  unmeasured: string[];
  timing: Record<string, unknown> | null;
  errors: string[];
  proofMidPath?: string;
  proofMidUrl?: string;
  crops: QaShotLockCrop[];
  mtimeMs: number;
}

export interface QaArtifactsCollection {
  contactSheets: QaArtifactItem[];
  xtSlitScans: QaArtifactItem[];
  tiles: QaArtifactItem[];
  spectrograms: QaArtifactItem[];
  blenderSixView: QaArtifactItem[];
  shotLockReceipts: QaShotLockItem[];
}

export interface QaVisualDiffMetrics {
  largest_block: number;
  mean_block: number;
  mean_pixel: number;
  far_pixels: number;
  flicker: number;
}

export interface QaKeepOrRevertSummary {
  path: string;
  mtimeMs: number;
  verdict: 'keep' | 'revert' | 'noop';
  sameImage: boolean;
  passed: boolean;
  frameCount: number;
  width?: number;
  height?: number;
  metrics: QaVisualDiffMetrics;
  bounds: QaVisualDiffMetrics;
  lumaRatio?: number;
  detailRatio?: number;
  reasons: Array<{ code: string; message: string; measured?: number; threshold?: number }>;
  entryId?: string;
  checkpointId?: string;
  checkpointTarget?: string;
  alreadyReverted?: boolean;
}

export interface QaRollbackTargets {
  latestActivityId?: string;
  latestCheckpointId?: string;
  latestCheckpointTarget?: string;
}

export interface ScannedFile {
  rel: string;
  full: string;
  name: string;
  dirRel: string;
  size: number;
  mtimeMs: number;
  ext: string;
}

const MaxJsonParseBytes = 8 * 1024 * 1024;
const PngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const toPosix = (value: string) => value.split(path.sep).join('/');
export const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const asFiniteNum = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

export function qaArtifactUrl(projectId: string, relPath: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/qa/artifact?path=${encodeURIComponent(relPath)}`;
}

export function readPngDimensions(fullPath: string): { width: number; height: number } | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(fullPath, 'r');
    const buf = Buffer.alloc(24);
    const bytes = fs.readSync(fd, buf, 0, 24, 0);
    if (bytes < 24 || !buf.subarray(0, 8).equals(PngSignature) || buf.toString('ascii', 12, 16) !== 'IHDR') {
      return undefined;
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

export function readJsonIfSafe(rootReal: string, relPath: string): { parsed: unknown; mtimeMs: number } | null {
  try {
    const candidate = path.resolve(rootReal, relPath);
    if (candidate === rootReal || !candidate.startsWith(rootReal + path.sep)) return null;
    const lst = fs.lstatSync(candidate);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > MaxJsonParseBytes) return null;
    const real = fs.realpathSync(candidate);
    if (real === rootReal || !real.startsWith(rootReal + path.sep)) return null;
    return { parsed: JSON.parse(fs.readFileSync(real, 'utf8')) as unknown, mtimeMs: lst.mtimeMs };
  } catch {
    return null;
  }
}

export const ArtifactMimeTypes: Record<string, 'image/png' | 'image/jpeg' | 'application/json'> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.json': 'application/json',
};

export class QaPathError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function assertRelativeSyntax(rawRel: string): string {
  if (!rawRel || !rawRel.trim()) throw new QaPathError(400, 'invalid_path', '缺少路径参数 path');
  if (rawRel.includes('\0')) throw new QaPathError(403, 'path_outside_project', '路径包含非法空字节');
  const trimmed = rawRel.trim();
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed) || trimmed.includes('\\')) {
    throw new QaPathError(403, 'path_outside_project', '只允许项目内的相对 POSIX 路径');
  }
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === '..')) {
    throw new QaPathError(403, 'path_outside_project', '路径不允许逃出项目根目录');
  }
  if (segments[0] === '.git' || isEnvFile(segments[segments.length - 1])) {
    throw new QaPathError(403, 'path_outside_project', '拒绝访问敏感文件或 .git 目录');
  }
  return segments.join('/');
}

export function resolveSafeSubpath(
  projectPath: string,
  rawRel: string,
  opts: { allowRoot?: boolean; mustExist?: boolean } = {},
): string {
  const rootReal = fs.realpathSync(projectPath);
  if (opts.allowRoot && (!rawRel || rawRel.trim() === '.' || rawRel.trim() === '')) return rootReal;
  const rel = assertRelativeSyntax(rawRel);
  const candidate = path.resolve(rootReal, rel);
  if (candidate !== rootReal && !candidate.startsWith(rootReal + path.sep)) {
    throw new QaPathError(403, 'path_outside_project', '路径越出项目根目录');
  }
  const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
  if (!stat) {
    if (opts.mustExist) throw new QaPathError(404, 'artifact_not_found', `找不到文件：${rel}`);
    let parent = path.dirname(candidate);
    while (!fs.existsSync(parent)) {
      const next = path.dirname(parent);
      if (next === parent) break;
      parent = next;
    }
    const parentReal = fs.realpathSync(parent);
    if (parentReal !== rootReal && !parentReal.startsWith(rootReal + path.sep)) {
      throw new QaPathError(403, 'path_outside_project', '目标父目录经符号链接越出项目根目录');
    }
    return candidate;
  }
  const real = fs.realpathSync(candidate);
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
    throw new QaPathError(403, 'path_outside_project', '路径经符号链接越出项目根目录');
  }
  return real;
}

export function resolveSafeQaArtifact(projectPath: string, rawPath: string): { file: string; contentType: string } {
  const rel = assertRelativeSyntax(rawPath);
  const contentType = ArtifactMimeTypes[path.extname(rel).toLowerCase()];
  if (!contentType) {
    throw new QaPathError(403, 'unsupported_artifact_type', '仅允许读取 .png / .jpg / .jpeg / .json 质检产物');
  }
  const file = resolveSafeSubpath(projectPath, rel, { mustExist: true });
  if (!fs.statSync(file).isFile()) throw new QaPathError(404, 'artifact_not_found', `产物不是常规文件：${rel}`);
  return { file, contentType };
}
