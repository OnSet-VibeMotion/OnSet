// Clean-room unscaled <=960px tile grid & coverage tracker. Inspired by NVIDIA NVlabs/nanolize (Apache-2.0).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import {
  cropImageToPng,
  decodePngRgb,
  encodePngRgb,
  newToolchain,
  pngSize,
  probeImageDimensions,
  type Toolchain,
} from '../mediaprobe';

export const DefaultMaxTileEdge = 960;

export interface TileBox {
  index: number;
  row: number;
  col: number;
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
  pixels: number;
  place: string;
}

export interface TileGrid {
  width: number;
  height: number;
  max_edge: number;
  cols: number;
  rows: number;
  total_pixels: number;
  boxes: TileBox[];
}

export type TileStatus = 'pending' | 'seen' | 'skipped';

export interface TileInspectionEntry {
  index: number;
  row: number;
  col: number;
  box: TileBox;
  path?: string;
  sha256?: string;
  status: TileStatus;
  skipped_reason?: string;
}

export interface TileCoverageSummary {
  total_pixels: number;
  seen_pixels: number;
  coverage_ratio: number;
  total_tiles: number;
  seen_tiles: number;
  skipped_tiles: number;
  unseen_places: string[];
}

export interface TileInspectionReport {
  source?: string;
  source_sha256: string;
  out_dir: string;
  grid: TileGrid;
  tiles: TileInspectionEntry[];
  coverage: TileCoverageSummary;
}

export interface SliceTilesOptions {
  maxEdge?: number;
  prefix?: string;
}

export interface SliceImageToTilesOptions extends SliceTilesOptions {
  sourcePath: string;
  outDir: string;
  toolchain?: Toolchain;
  env?: Record<string, string>;
  signal?: AbortSignal;
  mode?: 'auto' | 'ffmpeg' | 'png';
}

function sha256Bytes(data: Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function assertPosInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive safe integer, got ${String(value)}`);
  }
}

/**
 * Compute an exact integer, non-overlapping, balanced tile grid where every tile edge is `<= maxEdge`.
 * Remainders are distributed across columns/rows (at most 1px difference) so there are zero thin edge slivers.
 */
export function computeTileGrid(width: number, height: number, maxEdge = DefaultMaxTileEdge): TileGrid {
  assertPosInt(width, 'width');
  assertPosInt(height, 'height');
  assertPosInt(maxEdge, 'maxEdge');
  const cols = Math.ceil(width / maxEdge);
  const rows = Math.ceil(height / maxEdge);
  const boxes: TileBox[] = [];
  let index = 0;
  for (let row = 0; row < rows; row++) {
    const y = Math.floor((row * height) / rows);
    const bottom = Math.floor(((row + 1) * height) / rows);
    const tileH = bottom - y;
    for (let col = 0; col < cols; col++) {
      const x = Math.floor((col * width) / cols);
      const right = Math.floor(((col + 1) * width) / cols);
      const tileW = right - x;
      boxes.push({
        index,
        row,
        col,
        x,
        y,
        width: tileW,
        height: tileH,
        right,
        bottom,
        pixels: tileW * tileH,
        place: `${tileW} x ${tileH} at (${x}, ${y})`,
      });
      index++;
    }
  }
  return { width, height, max_edge: maxEdge, cols, rows, total_pixels: width * height, boxes };
}

/** Compute pixel coverage strictly from tiles explicitly marked `seen` (`pending`/`skipped` never count as seen). */
export function computeTileCoverage(
  width: number,
  height: number,
  tiles: readonly TileInspectionEntry[],
): TileCoverageSummary {
  const totalPixels = width * height;
  const seenIndices = new Set<number>();
  let seenPixels = 0;
  let skippedTiles = 0;
  const unseenPlaces: string[] = [];
  for (const tile of tiles) {
    if (tile.status === 'seen') {
      if (!seenIndices.has(tile.index)) {
        seenIndices.add(tile.index);
        seenPixels += tile.box.pixels;
      }
      continue;
    }
    if (tile.status === 'skipped') skippedTiles++;
    unseenPlaces.push(tile.box.place);
  }
  return {
    total_pixels: totalPixels,
    seen_pixels: seenPixels,
    coverage_ratio: totalPixels > 0 ? Number((seenPixels / totalPixels).toFixed(6)) : 0,
    total_tiles: tiles.length,
    seen_tiles: seenIndices.size,
    skipped_tiles: skippedTiles,
    unseen_places: unseenPlaces,
  };
}

/** Return a new TileInspectionReport with one tile's status updated and coverage recomputed. */
export function markTileStatus(
  report: TileInspectionReport,
  index: number,
  status: TileStatus,
  skippedReason?: string,
): TileInspectionReport {
  const found = report.tiles.some((t) => t.index === index);
  if (!found) throw new Error(`Unknown tile index: ${index}`);
  const tiles = report.tiles.map((tile) => {
    if (tile.index !== index) return tile;
    const next: TileInspectionEntry = {
      index: tile.index,
      row: tile.row,
      col: tile.col,
      box: tile.box,
      ...(tile.path ? { path: tile.path } : {}),
      ...(tile.sha256 ? { sha256: tile.sha256 } : {}),
      status,
      ...(status === 'skipped' && skippedReason ? { skipped_reason: skippedReason } : {}),
    };
    return next;
  });
  return {
    ...report,
    tiles,
    coverage: computeTileCoverage(report.grid.width, report.grid.height, tiles),
  };
}

function cropRgbTile(
  src: { width: number; height: number; rgb: Uint8Array },
  box: TileBox,
): { width: number; height: number; rgb: Uint8Array } {
  const out = new Uint8Array(box.width * box.height * 3);
  const srcStride = src.width * 3;
  const dstStride = box.width * 3;
  for (let y = 0; y < box.height; y++) {
    const srcStart = (box.y + y) * srcStride + box.x * 3;
    out.set(src.rgb.subarray(srcStart, srcStart + dstStride), y * dstStride);
  }
  return { width: box.width, height: box.height, rgb: out };
}

/** Slice an 8-bit PNG buffer into exact unscaled `<=maxEdge` PNG tiles using pure Node pixel cropping. */
export function slicePngBufferToTiles(
  png: Buffer,
  outDir: string,
  options: SliceTilesOptions = {},
): TileInspectionReport {
  const maxEdge = options.maxEdge ?? DefaultMaxTileEdge;
  const prefix = options.prefix ?? 'tile';
  const decoded = decodePngRgb(png);
  const grid = computeTileGrid(decoded.width, decoded.height, maxEdge);
  const resolvedOut = path.resolve(outDir);
  fs.mkdirSync(resolvedOut, { recursive: true });
  const tiles: TileInspectionEntry[] = [];
  for (const box of grid.boxes) {
    const tilePng = encodePngRgb(cropRgbTile(decoded, box));
    const filePath = path.join(resolvedOut, `${prefix}_r${box.row}_c${box.col}.png`);
    atomicWrite(filePath, tilePng, 0o644);
    const actual = pngSize(filePath);
    if (!actual || actual.width !== box.width || actual.height !== box.height) {
      throw new Error(
        `Tile crop mismatch for ${box.place}: got ${actual ? `${actual.width}x${actual.height}` : 'none'}`,
      );
    }
    tiles.push({
      index: box.index,
      row: box.row,
      col: box.col,
      box,
      path: filePath,
      sha256: sha256Bytes(tilePng),
      status: 'pending',
    });
  }
  return {
    source_sha256: sha256Bytes(png),
    out_dir: resolvedOut,
    grid,
    tiles,
    coverage: computeTileCoverage(grid.width, grid.height, tiles),
  };
}

/**
 * Slice any image file into exact unscaled `<=maxEdge` PNG tiles.
 * Uses pure Node PNG cropping for `.png` when no explicit toolchain/ffmpeg mode is requested,
 * otherwise routes through `mediaprobe` (`cropImageToPng` / `probeImageDimensions`).
 */
export async function sliceImageToTiles(options: SliceImageToTilesOptions): Promise<TileInspectionReport> {
  const sourcePath = path.resolve(options.sourcePath);
  const mode = options.mode ?? 'auto';
  const isPng = path.extname(sourcePath).toLowerCase() === '.png';
  const usePurePng = mode === 'png' || (mode === 'auto' && isPng && !options.toolchain);
  if (usePurePng) {
    const png = fs.readFileSync(sourcePath);
    return { ...slicePngBufferToTiles(png, options.outDir, options), source: sourcePath };
  }
  const tc = options.toolchain ?? newToolchain(options.env ?? envMap());
  const dims = (isPng ? pngSize(sourcePath) : null) ?? probeImageDimensions(tc, sourcePath);
  const maxEdge = options.maxEdge ?? DefaultMaxTileEdge;
  const prefix = options.prefix ?? 'tile';
  const grid = computeTileGrid(dims.width, dims.height, maxEdge);
  const resolvedOut = path.resolve(options.outDir);
  fs.mkdirSync(resolvedOut, { recursive: true });
  const tiles: TileInspectionEntry[] = [];
  for (const box of grid.boxes) {
    const filePath = path.join(resolvedOut, `${prefix}_r${box.row}_c${box.col}.png`);
    await cropImageToPng(tc, sourcePath, { x: box.x, y: box.y, w: box.width, h: box.height }, filePath, options.signal);
    const actual = pngSize(filePath);
    if (!actual || actual.width !== box.width || actual.height !== box.height) {
      throw new Error(
        `Tile crop mismatch for ${box.place}: got ${actual ? `${actual.width}x${actual.height}` : 'none'}`,
      );
    }
    tiles.push({
      index: box.index,
      row: box.row,
      col: box.col,
      box,
      path: filePath,
      sha256: sha256Bytes(fs.readFileSync(filePath)),
      status: 'pending',
    });
  }
  return {
    source: sourcePath,
    source_sha256: sha256Bytes(fs.readFileSync(sourcePath)),
    out_dir: resolvedOut,
    grid,
    tiles,
    coverage: computeTileCoverage(grid.width, grid.height, tiles),
  };
}
