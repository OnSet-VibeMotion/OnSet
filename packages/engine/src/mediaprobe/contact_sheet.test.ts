import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contactSheetPadding } from './contact';
import {
  composeContactSheet,
  defaultContactSheetColumns,
  formatTileBadge,
  labeledContactSheetFromVideo,
  writeLabeledContactSheet,
} from './contact_sheet';
import { videoResolution } from './mediaprobe';
import { decodePngRgb, encodePngRgb } from './png_codec';
import { hasFfmpeg, sample, tempDir, toolchain } from './testutil';

function makeSolidPng(width: number, height: number, r: number, g: number, b: number): Buffer {
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < rgb.length; i += 3) {
    rgb[i] = r;
    rgb[i + 1] = g;
    rgb[i + 2] = b;
  }
  return encodePngRgb({ width, height, rgb });
}

const sha256 = (buf: Uint8Array): string => crypto.createHash('sha256').update(buf).digest('hex');

describe('labeled contact sheet generator', () => {
  it('chooses 2x2 grid for 4 frames and 2x3 grid for 5-6 frames with deterministic pixel badges', () => {
    expect(defaultContactSheetColumns(1)).toBe(1);
    expect(defaultContactSheetColumns(4)).toBe(2);
    expect(defaultContactSheetColumns(5)).toBe(3);
    expect(defaultContactSheetColumns(6)).toBe(3);

    const fourTiles = [
      { png: makeSolidPng(320, 180, 200, 40, 40), frame: 0, atSeconds: 0 },
      { png: makeSolidPng(320, 180, 40, 200, 40), frame: 15, atSeconds: 0.5 },
      { png: makeSolidPng(320, 180, 40, 40, 200), frame: 30, atSeconds: 1.0 },
      { png: makeSolidPng(320, 180, 200, 200, 40), frame: 45, atSeconds: 1.5 },
    ];
    const grid2x2 = composeContactSheet(fourTiles, { tileWidth: 320 });
    expect(grid2x2.columns).toBe(2);
    expect(grid2x2.rows).toBe(2);
    expect(grid2x2.width).toBe(2 * 320 + 3 * contactSheetPadding);
    expect(grid2x2.height).toBe(2 * 180 + 3 * contactSheetPadding);
    expect(grid2x2.tiles.map((t) => t.badge)).toEqual(['#1 F0 0.00s', '#2 F15 0.50s', '#3 F30 1.00s', '#4 F45 1.50s']);

    // 确认徽章真实绘制在每格左上角，而非纯背景色
    const decoded = decodePngRgb(grid2x2.png);
    expect(decoded.width).toBe(grid2x2.width);
    expect(decoded.height).toBe(grid2x2.height);
    const tile0 = grid2x2.tiles[0]!;
    // 左上角徽章区域（tile0.x + 12, tile0.y + 12）应被深底/白字徽章覆盖，而非纯红 (200,40,40)
    const badgeIdx = ((tile0.y + 12) * decoded.width + (tile0.x + 12)) * 3;
    expect(decoded.rgb[badgeIdx]).not.toBe(200);

    // 6 帧默认拼成 2×3 网格且完全确定性
    const sixTiles = [
      ...fourTiles,
      { png: makeSolidPng(320, 180, 180, 80, 180), frame: 60, atSeconds: 2.0, label: 'scene-02' },
      { png: makeSolidPng(320, 180, 80, 180, 180), frame: 89, atSeconds: 2.97, label: 'end' },
    ];
    const gridA = composeContactSheet(sixTiles, { tileWidth: 300 });
    const gridB = composeContactSheet(sixTiles, { tileWidth: 300 });
    expect(gridA.columns).toBe(3);
    expect(gridA.rows).toBe(2);
    expect(gridA.tiles[4]?.badge).toBe('SCENE-02 F60 2.00s');
    expect(gridA.tiles[5]?.badge).toBe('END F89 2.97s');
    expect(sha256(gridA.png)).toBe(sha256(gridB.png));

    expect(formatTileBadge({ label: '中文', frame: 10, atSeconds: 0.33 }, 0)).toBe('#1 F10 0.33s');
  });

  it('writes labeled contact sheet atomically to disk', () => {
    const dest = path.join(tempDir(), 'nested', 'vlm-sheet.png');
    const result = writeLabeledContactSheet(
      dest,
      [
        { png: makeSolidPng(160, 90, 90, 90, 90), frame: 0, atSeconds: 0 },
        { png: makeSolidPng(160, 90, 150, 150, 150), frame: 29, atSeconds: 0.97 },
      ],
      { tileWidth: 160 },
    );
    expect(fs.existsSync(dest)).toBe(true);
    expect(fs.readFileSync(dest).equals(result.png)).toBe(true);
  });

  it.skipIf(!hasFfmpeg)('extracts and tiles 6 video keyframes into a crisp labeled 2x3 PNG sheet', () => {
    const tc = toolchain();
    const clip = sample('testsrc=size=320x240:rate=30:duration=2');
    const dest = path.join(tempDir(), 'review', 'labeled-2x3.png');
    const samples = [0, 0.4, 0.8, 1.2, 1.6, 1.96].map((atSeconds, i) => ({
      atSeconds,
      frame: Math.round(atSeconds * 30),
      label: `V${i + 1}`,
    }));
    const result = labeledContactSheetFromVideo(tc, clip, samples, dest, { tileWidth: 160 });
    expect(result.columns).toBe(3);
    expect(result.rows).toBe(2);
    expect(result.tiles).toHaveLength(6);
    expect(result.tiles[0]?.badge).toBe('V1 F0 0.00s');
    const probed = tc.probe(dest);
    expect(videoResolution(probed.video!)).toBe(`${result.width}x${result.height}`);
    expect(fs.readdirSync(path.dirname(dest)).filter((n) => n.startsWith('.contact-'))).toEqual([]);
  });
});
