/** Clean-room concept-image loop, MIT-attributed to achimala/dream-loop; no source copied.
 * FFmpeg is called only through mediaprobe; all metrics run in Node.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { formatFixed } from '../gofmt';
import { marshalIndent } from '../gojson';
import type { RgbImage } from '../mediaprobe/png_codec';
import { commandError, firstLine } from '../mediaprobe/run';
import { newToolchain, type Toolchain } from '../mediaprobe/toolchain';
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
interface ImageStats {
  luma: number;
  chroma: [number, number, number];
  centroidX: number;
  centroidY: number;
  balanceX: number;
  balanceY: number;
}
interface Analysis {
  metrics: DreamMetrics;
  target: ImageStats;
  render: ImageStats;
}
function rounded(value: number, digits = 6): number {
  return Number(formatFixed(value, digits));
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
function stats(image: RgbImage): ImageStats {
  let sum = 0;
  let weightedX = 0;
  let weightedY = 0;
  let left = 0;
  let right = 0;
  let top = 0;
  let bottom = 0;
  const chroma = [0, 0, 0];
  for (let i = 0; i < image.rgb.length; i += 3) {
    const pixel = i / 3;
    const x = pixel % image.width;
    const y = Math.floor(pixel / image.width);
    const r = image.rgb[i]!;
    const g = image.rgb[i + 1]!;
    const b = image.rgb[i + 2]!;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
    sum += luma;
    weightedX += luma * (x + 0.5);
    weightedY += luma * (y + 0.5);
    if (x < image.width / 2) left += luma;
    else right += luma;
    if (y < image.height / 2) top += luma;
    else bottom += luma;
    const total = r + g + b || 765;
    chroma[0]! += r / total;
    chroma[1]! += g / total;
    chroma[2]! += b / total;
  }
  const count = image.width * image.height;
  return {
    luma: sum / count,
    chroma: [chroma[0]! / count, chroma[1]! / count, chroma[2]! / count],
    centroidX: weightedX / sum / image.width,
    centroidY: weightedY / sum / image.height,
    balanceX: (right - left) / sum,
    balanceY: (bottom - top) / sum,
  };
}
function analyze(target: RgbImage, render: RgbImage): Analysis {
  if (target.width !== render.width || target.height !== render.height) throw new Error('RGB 对比图尺寸不一致');
  const lumaTarget = new Uint32Array(32);
  const lumaRender = new Uint32Array(32);
  const channelsTarget = [new Uint32Array(16), new Uint32Array(16), new Uint32Array(16)];
  const channelsRender = [new Uint32Array(16), new Uint32Array(16), new Uint32Array(16)];
  let absolute = 0;
  let chromaError = 0;
  const count = target.width * target.height;
  for (let i = 0; i < target.rgb.length; i += 3) {
    const sums = [0, 0];
    for (let c = 0; c < 3; c++) {
      const a = target.rgb[i + c]!;
      const b = render.rgb[i + c]!;
      absolute += Math.abs(a - b);
      channelsTarget[c]![a >> 4]!++;
      channelsRender[c]![b >> 4]!++;
      sums[0]! += a;
      sums[1]! += b;
    }
    const lumaA = 0.2126 * target.rgb[i]! + 0.7152 * target.rgb[i + 1]! + 0.0722 * target.rgb[i + 2]!;
    const lumaB = 0.2126 * render.rgb[i]! + 0.7152 * render.rgb[i + 1]! + 0.0722 * render.rgb[i + 2]!;
    lumaTarget[Math.min(31, Math.floor(lumaA / 8))]!++;
    lumaRender[Math.min(31, Math.floor(lumaB / 8))]!++;
    for (let c = 0; c < 3; c++) {
      chromaError += Math.abs(target.rgb[i + c]! / (sums[0]! || 765) - render.rgb[i + c]! / (sums[1]! || 765));
    }
  }
  let lumaDistance = 0;
  let paletteDistance = 0;
  for (let i = 0; i < 32; i++) lumaDistance += Math.abs(lumaTarget[i]! - lumaRender[i]!) / count;
  lumaDistance *= 0.5;
  for (let c = 0; c < 3; c++) {
    let distance = 0;
    for (let i = 0; i < 16; i++) distance += Math.abs(channelsTarget[c]![i]! - channelsRender[c]![i]!) / count;
    paletteDistance += (distance * 0.5) / 3;
  }
  const maeRgb = absolute / (count * 3);
  const chromaScore = 100 * (1 - chromaError / (count * 2));
  const colorScore = Math.max(0, Math.min(100, chromaScore * 0.65 + 100 * (1 - paletteDistance) * 0.35));
  const score = Math.max(
    0,
    Math.min(100, 100 * (1 - maeRgb / 255) * 0.55 + 100 * (1 - lumaDistance) * 0.2 + colorScore * 0.25),
  );
  return {
    metrics: {
      maeRgb: rounded(maeRgb),
      lumaDist: rounded(lumaDistance),
      colorScore: rounded(colorScore),
      score: rounded(score),
    },
    target: stats(target),
    render: stats(render),
  };
}
export function compareDreamImages(target: RgbImage, render: RgbImage): DreamMetrics {
  return analyze(target, render).metrics;
}
async function decodeImage(toolchain: Toolchain, file: string, signal?: AbortSignal): Promise<RgbImage> {
  const size = 64;
  const ran = await toolchain.runAsync(
    toolchain.ffmpegPath(),
    [
      '-v',
      'error',
      '-nostdin',
      '-i',
      file,
      '-map',
      '0:v:0',
      '-vf',
      `scale=${size}:${size}:flags=area`,
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    ],
    { signal, captureStdout: true, captureStderr: true },
  );
  signal?.throwIfAborted();
  if (ran.error) throw new Error(`无法解码对比图片 ${file}：${firstLine(commandError(ran))}`);
  if (ran.stdout.length !== size * size * 3) throw new Error(`对比图片没有产出精确 RGB 帧：${file}`);
  return { width: size, height: size, rgb: new Uint8Array(ran.stdout) };
}
function criticHints(analysis: Analysis, converged: boolean): DreamCriticHints {
  const hints: DreamCriticHints = { lighting: [], exposure: [], palette: [], framing: [], converged };
  const exposure = analysis.render.luma - analysis.target.luma;
  if (exposure < -4) hints.exposure.push('Render is darker than target; raise exposure or key-light energy.');
  if (exposure > 4) hints.exposure.push('Render is brighter than target; lower exposure or protect highlights.');
  if (Math.abs(analysis.render.balanceX - analysis.target.balanceX) > 0.025) {
    hints.lighting.push('Match the target left/right key-light direction and rebalance fill light.');
  }
  if (Math.abs(analysis.render.balanceY - analysis.target.balanceY) > 0.025) {
    hints.lighting.push('Match the target top/bottom illumination gradient and soften unintended rims.');
  }
  if (analysis.metrics.colorScore < 90) {
    const delta = analysis.render.chroma.map((value, i) => value - analysis.target.chroma[i]!);
    const channel = ['red', 'green', 'blue'][delta.indexOf(Math.max(...delta))];
    hints.palette.push(`Align the dominant palette with target; reduce excess ${channel} chroma or relight neutrally.`);
  }
  const dx = analysis.render.centroidX - analysis.target.centroidX;
  const dy = analysis.render.centroidY - analysis.target.centroidY;
  if (Math.abs(dx) > 0.025 || Math.abs(dy) > 0.025) {
    const horizontal = dx > 0 ? 'left' : 'right';
    const vertical = dy > 0 ? 'up' : 'down';
    hints.framing.push(`Reframe the visual centroid ${horizontal} and ${vertical} to match the concept composition.`);
  }
  return hints;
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
    decodeImage(toolchain, state.targetImage, options.signal),
    decodeImage(toolchain, renderImage, options.signal),
  ]);
  const analysis = analyze(target, render);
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
    hints: criticHints(analysis, analysis.metrics.score >= state.convergenceScore),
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
