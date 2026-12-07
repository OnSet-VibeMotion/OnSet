/**
 * 确定性多帧带标签联系表生成器（供 VLM 审片一次看清 4–6 帧与时序跳变）。
 *
 * 算法思路参考 MIT 协议的 `StarKnightt/golden-line/tools/world-check.mjs`（多视角网格联系表）：
 * 将 4–6 张采样关键帧或视角截图按 2×2 / 2×3 网格拼合为单张高清晰度 PNG，
 * 并用纯 Node 零依赖位图字体在每格左上角叠加帧号与时间戳徽章（不依赖 FFmpeg drawtext/libfreetype），
 * 显著降低 VLM 看图 token 消耗，同时让时序跳变一眼可见。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { drawTileBadge, sanitizeBadgeText } from './bitmap_badge';
import { contactSheetPadding, nonEmpty } from './contact';
import { formatFixed } from './gofmt';
import { formatSeconds, joinFilters, type Region, regionFilter } from './mediaprobe';
import { decodePngRgb, encodePngRgb, type RgbImage, resizeRgb } from './png_codec';
import { combined, firstLine, run } from './run';
import type { Toolchain } from './toolchain';

export interface ContactSheetTileInput {
  /** PNG 原始字节（与 file 二选一）。 */
  png?: Buffer;
  /** 磁盘上的 PNG 文件路径（与 png 二选一）。 */
  file?: string;
  /** 可选帧号（用于徽章，如 F045）。 */
  frame?: number;
  /** 可选时间戳（秒，用于徽章，如 1.50s）。 */
  atSeconds?: number;
  /** 可选短标签（如镜头 ID 或视角名）。 */
  label?: string;
  /** 可选自定义徽章文案（覆盖默认拼接）。 */
  badge?: string;
}

export interface ContactSheetTileMeta {
  index: number;
  column: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
  badge: string;
  frame?: number;
  at_seconds?: number;
  label?: string;
}

export interface ContactSheetOptions {
  /** 网格列数；省略时自动选择：1–4 帧用 ≤2 列（4 帧为 2×2），5+ 帧用 3 列（6 帧为 2×3）。 */
  columns?: number;
  /** 单格缩略图宽度（像素，默认 480，最小 16）。 */
  tileWidth?: number;
  /** 格子间距（像素，默认 8）。 */
  padding?: number;
  /** 画布外边距（像素，默认 8）。 */
  margin?: number;
  /** 背景色 RGB（默认 #303030，与既有联系表视觉统一）。 */
  background?: readonly [number, number, number];
  /** 是否叠加帧号/时间戳徽章（默认 true）。 */
  showBadges?: boolean;
}

export interface ContactSheetResult {
  png: Buffer;
  width: number;
  height: number;
  columns: number;
  rows: number;
  tile_width: number;
  tile_height: number;
  tiles: ContactSheetTileMeta[];
}

export interface VideoContactSample {
  atSeconds: number;
  frame?: number;
  label?: string;
  badge?: string;
}

/** 自动网格列数：1 帧→1 列，2–4 帧→2 列（4 帧即 2×2），5+ 帧→3 列（5–6 帧即 2×3）。 */
export function defaultContactSheetColumns(count: number): number {
  if (count <= 1) return 1;
  if (count <= 4) return 2;
  return 3;
}

/** 构造简洁高可读的格内徽章文案（如 `#1 F0 0.00s` 或 `S01 F45 1.50s`）。 */
export function formatTileBadge(tile: ContactSheetTileInput, index: number): string {
  if (tile.badge && tile.badge.trim() !== '') return sanitizeBadgeText(tile.badge);
  const parts: string[] = [];
  const cleanLabel = tile.label ? sanitizeBadgeText(tile.label) : '';
  parts.push(cleanLabel || `#${index + 1}`);
  if (tile.frame !== undefined && Number.isFinite(tile.frame)) {
    parts.push(`F${Math.round(tile.frame)}`);
  }
  if (tile.atSeconds !== undefined && Number.isFinite(tile.atSeconds)) {
    parts.push(`${formatFixed(tile.atSeconds, 2)}s`);
  }
  return parts.join(' ');
}

function loadTilePng(tile: ContactSheetTileInput, index: number): Buffer {
  if (tile.png) return tile.png;
  if (tile.file) return fs.readFileSync(tile.file);
  throw new Error(`联系表第 ${index + 1} 格缺少 png 缓冲或 file 路径`);
}

function fillBackground(rgb: Uint8Array, bg: readonly [number, number, number]): void {
  const [r, g, b] = bg;
  for (let i = 0; i < rgb.length; i += 3) {
    rgb[i] = r;
    rgb[i + 1] = g;
    rgb[i + 2] = b;
  }
}

function blitRgb(dst: RgbImage, src: RgbImage, dstX: number, dstY: number): void {
  const rowBytes = src.width * 3;
  for (let y = 0; y < src.height; y++) {
    const srcStart = y * rowBytes;
    const dstStart = ((dstY + y) * dst.width + dstX) * 3;
    dst.rgb.set(src.rgb.subarray(srcStart, srcStart + rowBytes), dstStart);
  }
}

/** 将多张 PNG 截图合成为单张带帧号与时间戳徽章的确定性网格联系表 PNG。 */
export function composeContactSheet(
  tiles: readonly ContactSheetTileInput[],
  options: ContactSheetOptions = {},
): ContactSheetResult {
  if (tiles.length === 0) throw new Error('联系表至少需要一帧画面');
  const columns = options.columns ?? defaultContactSheetColumns(tiles.length);
  const tileWidth = options.tileWidth ?? 480;
  if (!Number.isInteger(columns) || columns < 1 || !Number.isInteger(tileWidth) || tileWidth < 2) {
    throw new Error(`联系表列数必须 ≥ 1、缩略图宽度必须 ≥ 2，收到 ${columns} 列、${tileWidth} 像素`);
  }
  const padding = Math.max(0, Math.trunc(options.padding ?? contactSheetPadding));
  const margin = Math.max(0, Math.trunc(options.margin ?? contactSheetPadding));
  const bg = options.background ?? [0x30, 0x30, 0x30];
  const showBadges = options.showBadges !== false;

  const decoded = tiles.map((tile, idx) => decodePngRgb(loadTilePng(tile, idx)));
  const first = decoded[0]!;
  // 按首帧宽高比计算偶数格高，保持与 FFmpeg scale=W:-2 尺寸公式一致。
  const rawHeight = Math.round((tileWidth * first.height) / first.width);
  const tileHeight = Math.max(2, rawHeight % 2 === 0 ? rawHeight : rawHeight + 1);

  const cols = Math.min(columns, tiles.length);
  const rows = Math.ceil(tiles.length / cols);
  const width = margin * 2 + cols * tileWidth + Math.max(0, cols - 1) * padding;
  const height = margin * 2 + rows * tileHeight + Math.max(0, rows - 1) * padding;

  const canvas: RgbImage = { width, height, rgb: new Uint8Array(width * height * 3) };
  fillBackground(canvas.rgb, bg);

  const meta: ContactSheetTileMeta[] = [];
  for (let i = 0; i < decoded.length; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = margin + col * (tileWidth + padding);
    const y = margin + row * (tileHeight + padding);
    const scaled = resizeRgb(decoded[i]!, tileWidth, tileHeight);
    blitRgb(canvas, scaled, x, y);
    const input = tiles[i]!;
    const badgeText = showBadges ? drawTileBadge(canvas, x, y, tileWidth, tileHeight, formatTileBadge(input, i)) : '';
    meta.push({
      index: i,
      column: col,
      row,
      x,
      y,
      width: tileWidth,
      height: tileHeight,
      badge: badgeText,
      ...(input.frame !== undefined ? { frame: input.frame } : {}),
      ...(input.atSeconds !== undefined ? { at_seconds: input.atSeconds } : {}),
      ...(input.label !== undefined ? { label: input.label } : {}),
    });
  }

  return {
    png: encodePngRgb(canvas),
    width,
    height,
    columns: cols,
    rows,
    tile_width: tileWidth,
    tile_height: tileHeight,
    tiles: meta,
  };
}

/** 合成带标签联系表并原子落盘为 PNG 文件。 */
export function writeLabeledContactSheet(
  dest: string,
  tiles: readonly ContactSheetTileInput[],
  options: ContactSheetOptions = {},
): ContactSheetResult {
  const result = composeContactSheet(tiles, options);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  atomicWrite(dest, result.png, 0o644);
  return result;
}

/**
 * 从视频按采样点抽取关键帧并拼合为单张带帧号/时间戳徽章的联系表 PNG。
 * 所有 FFmpeg 调用经 Toolchain 完成，缩放后由纯 Node 合成器叠加徽章并原子写出。
 */
export function labeledContactSheetFromVideo(
  t: Toolchain,
  file: string,
  samples: readonly VideoContactSample[],
  dest: string,
  options: ContactSheetOptions & { region?: Region | null } = {},
): ContactSheetResult {
  if (samples.length === 0) throw new Error('联系表至少需要一个时间点');
  const tileWidth = options.tileWidth ?? 480;
  const columns = options.columns ?? defaultContactSheetColumns(samples.length);
  if (!Number.isInteger(columns) || columns < 1 || !Number.isInteger(tileWidth) || tileWidth < 16) {
    throw new Error(`联系表列数必须 ≥ 1、缩略图宽度必须 ≥ 16，收到 ${columns} 列、${tileWidth} 像素`);
  }
  const ffmpeg = t.ffmpegPath();
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const workDir = fs.mkdtempSync(path.join(path.dirname(dest), '.contact-'));
  try {
    const tileInputs: ContactSheetTileInput[] = samples.map((sample, i) => {
      const thumb = path.join(workDir, `thumb-${String(i + 1).padStart(4, '0')}.png`);
      const ran = run(
        ffmpeg,
        [
          '-v',
          'error',
          '-y',
          '-ss',
          formatSeconds(sample.atSeconds),
          '-i',
          file,
          '-frames:v',
          '1',
          '-vf',
          joinFilters(regionFilter(options.region ?? null), `scale=${tileWidth}:-2`),
          '-f',
          'image2',
          '-c:v',
          'png',
          thumb,
        ],
        t.env,
      );
      if (ran.error) {
        throw new Error(
          `联系表抽帧失败：${file} @ ${formatFixed(sample.atSeconds, 3)} 秒（${firstLine(combined(ran))}）`,
        );
      }
      if (!nonEmpty(thumb)) {
        throw new Error(
          `联系表抽帧没有产出内容：${file} @ ${formatFixed(sample.atSeconds, 3)} 秒（时间点可能超出视频时长）`,
        );
      }
      return {
        png: fs.readFileSync(thumb),
        frame: sample.frame,
        atSeconds: sample.atSeconds,
        label: sample.label,
        badge: sample.badge,
      };
    });
    return writeLabeledContactSheet(dest, tileInputs, {
      ...options,
      columns,
      tileWidth,
    });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
