/** Clean-room concept-image loop, MIT-attributed to achimala/dream-loop; no source copied.
 * FFmpeg is called only through mediaprobe; all metrics run in Node.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import type { RgbImage } from '../mediaprobe/png_codec';
import { newToolchain, type Toolchain } from '../mediaprobe/toolchain';
import { analyzeDreamImages, buildDreamCriticHints, decodeDreamImage, rounded } from './dream-loop-metrics';
import { absolutePath, existingFile } from './paths';
export const DefaultDreamLoopIterations = 5;
export const DefaultDreamLoopScore = 90;
export interface DreamLoopInitOptions {
  targetImage: string;
  maxIterations?: number;
  convergenceScore?: number;
  plateauDelta?: number;
  plateauIterations?: number;
}
export interface DreamMetrics {
  maeRgb: number;
  lumaDist: number;
  colorScore: number;
  score: number;
}
export interface DreamCriticHints {
  lighting: string[];
  exposure: string[];
  palette: string[];
  framing: string[];
  converged: boolean;
}
export interface DreamIteration {
  iteration: number;
  renderImage: string;
  renderSha256: string;
  metrics: DreamMetrics;
  improvementDelta: number | null;
  hints: DreamCriticHints;
  notes: string[];
  createdAt: string;
}
export type DreamLoopPhase = 'active' | 'converged' | 'plateaued' | 'max_iterations';
const StopReasons = {
  converged: 'Convergence target reached.',
  max_iterations: 'Maximum iteration count reached.',
  plateaued: 'Score improvement plateaued below the configured delta.',
} as const;
function stopReason(status: DreamLoopPhase): string | null {
  return status === 'active' ? null : StopReasons[status];
}
export interface DreamLoopState {
  version: 1;
  targetImage: string;
  targetSha256: string;
  maxIterations: number;
  convergenceScore: number;
  plateauDelta: number;
  plateauIterations: number;
  status: DreamLoopPhase;
  iterations: DreamIteration[];
  createdAt: string;
  updatedAt: string;
}
export interface DreamLoopEvalOptions {
  renderImage: string;
  notes?: string | readonly string[];
  env?: Record<string, string | undefined>;
  toolchain?: Toolchain;
  signal?: AbortSignal;
}
export interface DreamLoopStatus extends DreamLoopState {
  iterationCount: number;
  remainingIterations: number;
  latestScore: number | null;
  stopRecommended: boolean;
  stopReason: string | null;
}
export interface DreamLoopEvaluation extends DreamIteration {
  status: DreamLoopPhase;
  iterationCount: number;
  stopRecommended: boolean;
  stopReason: string | null;
}
function fileHash(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function stateFile(sessionDir: string): string {
  return path.join(absolutePath(sessionDir, 'sessionDir'), 'dream-loop.json');
}
function writeState(file: string, state: DreamLoopState): void {
  atomicWrite(file, `${marshalIndent(state)}\n`, 0o600);
}
function validateState(value: unknown): DreamLoopState {
  const state = value as DreamLoopState | null;
  if (
    !state ||
    state.version !== 1 ||
    typeof state.targetImage !== 'string' ||
    !/^[a-f0-9]{64}$/.test(state.targetSha256) ||
    !Number.isSafeInteger(state.maxIterations) ||
    !Array.isArray(state.iterations)
  ) {
    throw new Error('dream-loop.json 格式无效');
  }
  return state;
}
function readState(sessionDir: string): DreamLoopState {
  const file = stateFile(sessionDir);
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error('dream-loop.json 不能是符号链接');
  try {
    return validateState(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    throw new Error(`无法读取 dream-loop 状态：${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}
export function initDreamLoop(sessionDir: string, options: DreamLoopInitOptions): DreamLoopState {
  const file = stateFile(sessionDir);
  if (fs.existsSync(file)) throw new Error(`dream-loop 已初始化：${file}`);
  const targetImage = existingFile(options.targetImage, 'targetImage');
  const maxIterations = options.maxIterations ?? DefaultDreamLoopIterations;
  const convergenceScore = options.convergenceScore ?? DefaultDreamLoopScore;
  const plateauDelta = options.plateauDelta ?? 0.25;
  const plateauIterations = options.plateauIterations ?? 2;
  if (!Number.isSafeInteger(maxIterations) || maxIterations < 1 || maxIterations > 100) {
    throw new Error('maxIterations 必须是 1..100 的整数');
  }
  if (!Number.isFinite(convergenceScore) || convergenceScore < 0 || convergenceScore > 100) {
    throw new Error('convergenceScore 必须在 0..100 之间');
  }
  if (!Number.isFinite(plateauDelta) || plateauDelta <= 0) throw new Error('plateauDelta 必须大于 0');
  if (!Number.isSafeInteger(plateauIterations) || plateauIterations < 1 || plateauIterations > 20) {
    throw new Error('plateauIterations 必须是 1..20 的整数');
  }
  const now = new Date().toISOString();
  const state: DreamLoopState = {
    version: 1,
    targetImage,
    targetSha256: fileHash(targetImage),
    maxIterations,
    convergenceScore,
    plateauDelta,
    plateauIterations,
    status: 'active',
    iterations: [],
    createdAt: now,
    updatedAt: now,
  };
  writeState(file, state);
  return structuredClone(state);
}
export function compareDreamImages(target: RgbImage, render: RgbImage): DreamMetrics {
  return analyzeDreamImages(target, render).metrics;
}
function stopStatus(state: DreamLoopState, score: number): { status: DreamLoopPhase; reason: string | null } {
  let status: DreamLoopPhase = 'active';
  if (score >= state.convergenceScore) status = 'converged';
  else if (state.iterations.length >= state.maxIterations) status = 'max_iterations';
  else {
    const recent = state.iterations.slice(-state.plateauIterations).map((item) => item.improvementDelta);
    if (
      recent.length === state.plateauIterations &&
      recent.every((delta) => delta !== null && delta < state.plateauDelta)
    ) {
      status = 'plateaued';
    }
  }
  return { status, reason: stopReason(status) };
}
function statusOf(state: DreamLoopState): DreamLoopStatus {
  const latest = state.iterations.at(-1);
  return {
    ...structuredClone(state),
    iterationCount: state.iterations.length,
    remainingIterations: Math.max(0, state.maxIterations - state.iterations.length),
    latestScore: latest?.metrics.score ?? null,
    stopRecommended: state.status !== 'active',
    stopReason: stopReason(state.status),
  };
}
export function getDreamLoopStatus(sessionDir: string): DreamLoopStatus {
  return statusOf(readState(sessionDir));
}
export async function evaluateDreamIteration(
  sessionDir: string,
  options: DreamLoopEvalOptions,
): Promise<DreamLoopEvaluation> {
  const state = readState(sessionDir);
  if (state.status !== 'active') throw new Error(`dream-loop 已停止（${state.status}）`);
  if (fileHash(state.targetImage) !== state.targetSha256) throw new Error('targetImage 在初始化后发生变化');
  const renderImage = existingFile(options.renderImage, 'renderImage');
  const environment = options.env
    ? Object.fromEntries(
        Object.entries(options.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      )
    : envMap();
  const toolchain = options.toolchain ?? newToolchain(environment);
  const [target, render] = await Promise.all([
    decodeDreamImage(toolchain, state.targetImage, options.signal),
    decodeDreamImage(toolchain, renderImage, options.signal),
  ]);
  const analysis = analyzeDreamImages(target, render);
  const previous = state.iterations.at(-1)?.metrics.score;
  const notes = (Array.isArray(options.notes) ? options.notes : options.notes ? [options.notes] : [])
    .map((note) => note.trim())
    .filter(Boolean);
  if (notes.some((note) => note.length > 20_000)) throw new Error('单条 critic notes 不能超过 20000 字符');
  const item: DreamIteration = {
    iteration: state.iterations.length + 1,
    renderImage,
    renderSha256: fileHash(renderImage),
    metrics: analysis.metrics,
    improvementDelta: previous === undefined ? null : rounded(analysis.metrics.score - previous),
    hints: buildDreamCriticHints(analysis, analysis.metrics.score >= state.convergenceScore),
    notes,
    createdAt: new Date().toISOString(),
  };
  state.iterations.push(item);
  const stopped = stopStatus(state, item.metrics.score);
  state.status = stopped.status;
  state.updatedAt = item.createdAt;
  writeState(stateFile(sessionDir), state);
  return {
    ...structuredClone(item),
    status: state.status,
    iterationCount: state.iterations.length,
    stopRecommended: stopped.status !== 'active',
    stopReason: stopped.reason,
  };
}
