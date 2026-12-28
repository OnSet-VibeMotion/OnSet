/** Pure RGB image comparison, FFmpeg frame decoding, and critic-hint helpers for dream-loop. */
import { formatFixed } from '../gofmt';
import type { RgbImage } from '../mediaprobe/png_codec';
import { commandError, firstLine } from '../mediaprobe/run';
import type { Toolchain } from '../mediaprobe/toolchain';
import type { DreamCriticHints, DreamMetrics } from './dream-loop';

export interface ImageStats {
  luma: number;
  chroma: [number, number, number];
  centroidX: number;
  centroidY: number;
  balanceX: number;
  balanceY: number;
}

export interface DreamAnalysis {
  metrics: DreamMetrics;
  target: ImageStats;
  render: ImageStats;
}

export function rounded(value: number, digits = 6): number {
  return Number(formatFixed(value, digits));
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

export function analyzeDreamImages(target: RgbImage, render: RgbImage): DreamAnalysis {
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

export async function decodeDreamImage(toolchain: Toolchain, file: string, signal?: AbortSignal): Promise<RgbImage> {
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

export function buildDreamCriticHints(analysis: DreamAnalysis, converged: boolean): DreamCriticHints {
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
