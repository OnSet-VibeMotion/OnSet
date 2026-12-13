/**
 * 纯 Node + FFmpeg 视觉质检产物生成器（零 Python / 零 OpenCV）：
 * 1. layers/qa-composite.jpg：源图 | 重合成叠层（含 MAD 数值）| 4× 差分图；
 * 2. layers/qa-sheet.jpg：深灰棋盘格底上的全部分层带标签联系表；
 * 3. layers/qa-depth.jpg：灰度深度图预览（含 min/max/mean 亮度标注）。
 */
import path from 'node:path';
import { formatFixed } from '../gofmt';
import {
  defaultContactSheetColumns,
  drawTileBadge,
  encodeRgbImageToJpeg,
  type RgbaImage,
  type RgbImage,
  resizeRgb,
  resizeRgba,
  type Toolchain,
} from '../mediaprobe';
import type { AlignedLayerInfo, DepthMapStats } from './types';

export interface QaLayerInput {
  info: AlignedLayerInfo;
  image: RgbaImage;
}

export interface QaArtifactsResult {
  recompositionMad: number;
  qaCompositePath: string;
  qaSheetPath: string;
  qaDepthPath: string | null;
}

function rgbaToRgbOnChecker(img: RgbaImage, cellSize = 16): RgbImage {
  const { width, height, rgba } = img;
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const cy = Math.floor(y / cellSize) & 1;
    for (let x = 0; x < width; x++) {
      const dark = ((Math.floor(x / cellSize) & 1) ^ cy) === 0;
      const bgR = dark ? 0x22 : 0x31;
      const bgG = dark ? 0x26 : 0x37;
      const bgB = dark ? 0x30 : 0x45;
      const si = (y * width + x) * 4;
      const a = rgba[si + 3]! / 255;
      const inv = 1 - a;
      const di = (y * width + x) * 3;
      rgb[di] = Math.round(rgba[si]! * a + bgR * inv);
      rgb[di + 1] = Math.round(rgba[si + 1]! * a + bgG * inv);
      rgb[di + 2] = Math.round(rgba[si + 2]! * a + bgB * inv);
    }
  }
  return { width, height, rgb };
}

function rgbaToRgbOpaque(img: RgbaImage): RgbImage {
  const { width, height, rgba } = img;
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i]!;
    rgb[j + 1] = rgba[i + 1]!;
    rgb[j + 2] = rgba[i + 2]!;
  }
  return { width, height, rgb };
}

/** 将所有对齐后图层由远及近做精确 Porter-Duff Source-Over 合成，得到与 source.png 同尺寸的 RGB 复原图。 */
export function compositeAlignedLayers(width: number, height: number, layers: readonly QaLayerInput[]): RgbImage {
  const out = new Float32Array(width * height * 3);
  // 以深中性底色起步，避免完全透明空洞残留未定义像素
  out.fill(24);

  for (const { image } of layers) {
    const offX = Math.floor((image.width - width) / 2);
    const offY = Math.floor((image.height - height) / 2);
    for (let y = 0; y < height; y++) {
      const sy = y + offY;
      if (sy < 0 || sy >= image.height) continue;
      for (let x = 0; x < width; x++) {
        const sx = x + offX;
        if (sx < 0 || sx >= image.width) continue;
        const si = (sy * image.width + sx) * 4;
        const a = image.rgba[si + 3]! / 255;
        if (a <= 0) continue;
        const di = (y * width + x) * 3;
        const inv = 1 - a;
        out[di] = image.rgba[si]! * a + out[di]! * inv;
        out[di + 1] = image.rgba[si + 1]! * a + out[di + 1]! * inv;
        out[di + 2] = image.rgba[si + 2]! * a + out[di + 2]! * inv;
      }
    }
  }

  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < rgb.length; i++) {
    rgb[i] = Math.min(255, Math.max(0, Math.round(out[i]!)));
  }
  return { width, height, rgb };
}

/** 计算源图与重合成叠层之间的逐通道平均绝对误差（MAD，0–255）及 4× 放大差分图。 */
export function computeRecompositionDiff(source: RgbImage, recomposed: RgbImage): { mad: number; diffImage: RgbImage } {
  const { width, height } = source;
  if (recomposed.width !== width || recomposed.height !== height) {
    throw new Error(`重合成尺寸不匹配：source=${width}x${height}, recomposed=${recomposed.width}x${recomposed.height}`);
  }
  const len = width * height * 3;
  const diff = new Uint8Array(len);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const d = Math.abs(source.rgb[i]! - recomposed.rgb[i]!);
    sum += d;
    diff[i] = Math.min(255, d * 4);
  }
  const mad = len > 0 ? Math.round((sum / len) * 100) / 100 : 0;
  return { mad, diffImage: { width, height, rgb: diff } };
}

function blitRgb(dst: RgbImage, src: RgbImage, dstX: number, dstY: number): void {
  const rowBytes = src.width * 3;
  for (let y = 0; y < src.height; y++) {
    const srcStart = y * rowBytes;
    const dstStart = ((dstY + y) * dst.width + dstX) * 3;
    dst.rgb.set(src.rgb.subarray(srcStart, srcStart + rowBytes), dstStart);
  }
}

function createSolidCanvas(width: number, height: number, r: number, g: number, b: number): RgbImage {
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < rgb.length; i += 3) {
    rgb[i] = r;
    rgb[i + 1] = g;
    rgb[i + 2] = b;
  }
  return { width, height, rgb };
}

function buildPanelStrip(
  panels: readonly { image: RgbImage; label: string }[],
  tileWidth: number,
  columns: number,
): RgbImage {
  const first = panels[0]!.image;
  const rawH = Math.round((tileWidth * first.height) / first.width);
  const tileHeight = Math.max(2, rawH % 2 === 0 ? rawH : rawH + 1);
  const cols = Math.min(columns, panels.length);
  const rows = Math.ceil(panels.length / cols);
  const pad = 10;
  const margin = 10;
  const width = margin * 2 + cols * tileWidth + Math.max(0, cols - 1) * pad;
  const height = margin * 2 + rows * tileHeight + Math.max(0, rows - 1) * pad;
  const canvas = createSolidCanvas(width, height, 0x1a, 0x1d, 0x24);

  for (let i = 0; i < panels.length; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = margin + col * (tileWidth + pad);
    const y = margin + row * (tileHeight + pad);
    const scaled = resizeRgb(panels[i]!.image, tileWidth, tileHeight);
    blitRgb(canvas, scaled, x, y);
    drawTileBadge(canvas, x, y, tileWidth, tileHeight, panels[i]!.label);
  }
  return canvas;
}

/** 将原始深度图缩放到目标尺寸并转为纯灰度 RGBA，同时统计 min/max/mean 亮度。 */
export function normalizeDepthImage(
  img: RgbaImage,
  targetW: number,
  targetH: number,
): { image: RgbaImage; minLuma: number; maxLuma: number; meanLuma: number } {
  const resized = resizeRgba(img, targetW, targetH);
  const rgba = new Uint8Array(targetW * targetH * 4);
  let minLuma = 255;
  let maxLuma = 0;
  let sumLuma = 0;
  const total = targetW * targetH;
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const luma = Math.min(
      255,
      Math.max(0, Math.round(resized.rgba[p]! * 0.299 + resized.rgba[p + 1]! * 0.587 + resized.rgba[p + 2]! * 0.114)),
    );
    rgba[p] = luma;
    rgba[p + 1] = luma;
    rgba[p + 2] = luma;
    rgba[p + 3] = 255;
    if (luma < minLuma) minLuma = luma;
    if (luma > maxLuma) maxLuma = luma;
    sumLuma += luma;
  }
  return {
    image: { width: targetW, height: targetH, rgba },
    minLuma,
    maxLuma,
    meanLuma: total > 0 ? Math.round((sumLuma / total) * 100) / 100 : 0,
  };
}

/** 生成 3 份视觉 QA 产物：qa-composite.jpg、qa-sheet.jpg 与可选 qa-depth.jpg。 */
export async function generateQaArtifacts(opts: {
  toolchain: Toolchain;
  outDir: string;
  source: RgbaImage;
  layers: readonly QaLayerInput[];
  depthImage?: RgbaImage | null;
  depthStats?: DepthMapStats | null;
  signal?: AbortSignal;
}): Promise<QaArtifactsResult> {
  const { toolchain, outDir, source, layers, depthImage, depthStats, signal } = opts;
  const layersDir = path.join(outDir, 'layers');
  const sourceRgb = rgbaToRgbOpaque(source);
  const recomposed = compositeAlignedLayers(source.width, source.height, layers);
  const { mad, diffImage } = computeRecompositionDiff(sourceRgb, recomposed);

  const compTileW = Math.min(640, Math.max(240, source.width));
  const compositeImg = buildPanelStrip(
    [
      { image: sourceRgb, label: 'SOURCE' },
      { image: recomposed, label: `RECOMPOSED MAD:${formatFixed(mad, 2)}` },
      { image: diffImage, label: 'DIFF X4' },
    ],
    compTileW,
    3,
  );
  const qaCompositePath = path.join(layersDir, 'qa-composite.jpg');
  await encodeRgbImageToJpeg(toolchain, compositeImg, qaCompositePath, 3, signal);

  const sheetTileW = Math.min(540, Math.max(240, source.width));
  const sheetCols = defaultContactSheetColumns(layers.length);
  const sheetPanels = layers.map(({ info, image }) => {
    const cov = Math.round(info.alpha_coverage * 100);
    const preview = rgbaToRgbOnChecker(image, Math.max(8, Math.round(Math.min(image.width, image.height) / 36)));
    return {
      image: preview,
      label: `${info.name} ${info.kind} D:${formatFixed(info.depth, 2)} A:${cov}%`,
    };
  });
  const sheetImg = buildPanelStrip(sheetPanels, sheetTileW, sheetCols);
  const qaSheetPath = path.join(layersDir, 'qa-sheet.jpg');
  await encodeRgbImageToJpeg(toolchain, sheetImg, qaSheetPath, 3, signal);

  let qaDepthPath: string | null = null;
  if (depthImage && depthStats) {
    const depthRgb = rgbaToRgbOpaque(depthImage);
    const depthTileW = Math.min(960, Math.max(240, depthRgb.width));
    const depthPanel = buildPanelStrip(
      [
        {
          image: depthRgb,
          label: `DEPTH MIN:${depthStats.min_luma} MAX:${depthStats.max_luma} MEAN:${Math.round(depthStats.mean_luma)}`,
        },
      ],
      depthTileW,
      1,
    );
    qaDepthPath = path.join(layersDir, 'qa-depth.jpg');
    await encodeRgbImageToJpeg(toolchain, depthPanel, qaDepthPath, 3, signal);
  }

  return {
    recompositionMad: mad,
    qaCompositePath,
    qaSheetPath,
    qaDepthPath,
  };
}
