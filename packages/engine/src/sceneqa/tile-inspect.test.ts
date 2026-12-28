import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decodePngRgb, encodePngRgb, pngSize } from '../mediaprobe';
import { hasFfmpeg, toolchain as realToolchain } from '../mediaprobe/testutil';
import {
  computeTileCoverage,
  computeTileGrid,
  DefaultMaxTileEdge,
  markTileStatus,
  sliceImageToTiles,
  slicePngBufferToTiles,
} from './tile-inspect';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-tile-inspect-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('unscaled <=960px tile inspection', () => {
  it('partitions arbitrary resolutions into balanced, non-overlapping <=960px grids with no slivers', () => {
    for (const [w, h] of [
      [1920, 1080],
      [1080, 1920],
      [1280, 720],
      [1000, 1000],
      [1001, 960],
      [800, 600],
      [3840, 2160],
    ] as const) {
      const grid = computeTileGrid(w, h, DefaultMaxTileEdge);
      expect(grid.total_pixels).toBe(w * h);
      expect(grid.boxes.length).toBe(grid.cols * grid.rows);
      let sum = 0;
      const widths = grid.boxes.map((b) => b.width);
      const heights = grid.boxes.map((b) => b.height);
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
      expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
      for (const box of grid.boxes) {
        expect(box.width).toBeLessThanOrEqual(DefaultMaxTileEdge);
        expect(box.height).toBeLessThanOrEqual(DefaultMaxTileEdge);
        expect(box.width).toBeGreaterThan(0);
        expect(box.height).toBeGreaterThan(0);
        sum += box.pixels;
      }
      expect(sum).toBe(w * h);
    }
    expect(() => computeTileGrid(0, 100)).toThrow();
    expect(() => computeTileGrid(100, 100, 0)).toThrow();
  });

  it('slices unscaled PNG tiles with exact quadrant pixels and tracks coverage accurately', () => {
    const dir = tempDir();
    const w = 10;
    const h = 8;
    const rgb = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        rgb[i] = x < 5 ? 255 : 0;
        rgb[i + 1] = y < 4 ? 200 : 20;
        rgb[i + 2] = 64;
      }
    }
    const png = encodePngRgb({ width: w, height: h, rgb });
    const report = slicePngBufferToTiles(png, dir, { maxEdge: 5, prefix: 'q' });
    expect(report.grid.cols).toBe(2);
    expect(report.grid.rows).toBe(2);
    expect(report.coverage).toMatchObject({ total_pixels: 80, seen_pixels: 0, coverage_ratio: 0, total_tiles: 4 });

    for (const tile of report.tiles) {
      expect(pngSize(tile.path!)).toEqual({ width: tile.box.width, height: tile.box.height });
      const decoded = decodePngRgb(fs.readFileSync(tile.path!));
      const wantR = tile.col === 0 ? 255 : 0;
      const wantG = tile.row === 0 ? 200 : 20;
      expect([decoded.rgb[0], decoded.rgb[1], decoded.rgb[2]]).toEqual([wantR, wantG, 64]);
    }

    const afterSeen = markTileStatus(report, 0, 'seen');
    const afterSkipped = markTileStatus(afterSeen, 1, 'skipped', 'unreadable');
    expect(afterSkipped.coverage).toMatchObject({
      total_pixels: 80,
      seen_pixels: 20,
      coverage_ratio: 0.25,
      seen_tiles: 1,
      skipped_tiles: 1,
    });
    expect(afterSkipped.coverage.unseen_places).toHaveLength(3);
    expect(computeTileCoverage(w, h, afterSkipped.tiles).seen_pixels).toBe(20);
  });

  it.skipIf(!hasFfmpeg)('slices 1920x1080 PNG into 4 unscaled 960x540 tiles via mediaprobe ffmpeg', async () => {
    const dir = tempDir();
    const src = path.join(dir, 'frame.png');
    const out = path.join(dir, 'tiles');
    fs.writeFileSync(src, encodePngRgb({ width: 1920, height: 1080, rgb: new Uint8Array(1920 * 1080 * 3).fill(120) }));
    const report = await sliceImageToTiles({
      sourcePath: src,
      outDir: out,
      mode: 'ffmpeg',
      toolchain: realToolchain(),
    });
    expect(report.grid).toMatchObject({ cols: 2, rows: 2, total_pixels: 1920 * 1080 });
    expect(report.tiles).toHaveLength(4);
    for (const tile of report.tiles) {
      expect(pngSize(tile.path!)).toEqual({ width: 960, height: 540 });
    }
  });
});
