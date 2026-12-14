import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodePngRgba, newToolchain, probeImageDimensions } from '../mediaprobe';
import {
  buildDepthPrompt,
  buildLayerPrompt,
  computeCenterCrop,
  layerNeedsTransparency,
  nearestSupportedRatio,
  prepareSourceImage,
  validateLayerPlan,
} from './plan';
import type { LayerPlan } from './types';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-layered25d-plan-'));
  temps.push(dir);
  return dir;
}

function makeSolidPng(width: number, height: number, r: number, g: number, b: number, a = 255): Buffer {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
    rgba[i + 3] = a;
  }
  return encodePngRgba({ width, height, rgba });
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('layered25d ratio matching, center crop, and prepareSourceImage', () => {
  it('picks the nearest supported Nano Banana 3 aspect ratio symmetrically', () => {
    expect(nearestSupportedRatio(1920, 1080)).toBe('16:9');
    expect(nearestSupportedRatio(1080, 1920)).toBe('9:16');
    expect(nearestSupportedRatio(1024, 1024)).toBe('1:1');
    expect(nearestSupportedRatio(1200, 900)).toBe('4:3');
    expect(nearestSupportedRatio(900, 1200)).toBe('3:4');
    expect(nearestSupportedRatio(1500, 1000)).toBe('3:2');
    expect(nearestSupportedRatio(1000, 1500)).toBe('2:3');
    expect(nearestSupportedRatio(2560, 1080)).toBe('16:9');
  });

  it('computes exact centered even crop rectangle and crop percentage', () => {
    const { rect, cropPercent } = computeCenterCrop(1000, 1000, '16:9');
    expect(rect.w).toBe(1000);
    expect(rect.h).toBe(562);
    expect(rect.x).toBe(0);
    expect(rect.y).toBe(219);
    expect(cropPercent).toBeCloseTo(43.8, 1);

    const exact = computeCenterCrop(640, 360, '16:9');
    expect(exact.rect).toEqual({ x: 0, y: 0, w: 640, h: 360 });
    expect(exact.cropPercent).toBe(0);
  });

  it.skipIf(!hasFfmpeg)(
    'prepares source.png, meta.json, and starter plan.json without overwriting existing plan',
    async () => {
      const dir = tempDir();
      const inputImg = path.join(dir, 'input.png');
      fs.writeFileSync(inputImg, makeSolidPng(400, 300, 40, 90, 160));
      const outDir = path.join(dir, 'work');

      const res = await prepareSourceImage(inputImg, outDir, { ratio: '16:9' });
      expect(res.meta.original_width).toBe(400);
      expect(res.meta.original_height).toBe(300);
      expect(res.meta.ratio).toBe('16:9');
      expect(res.meta.width).toBe(400);
      expect(res.meta.height).toBe(224);
      expect(res.meta.crop_percent).toBeGreaterThan(20);
      expect(res.planCreated).toBe(true);
      expect(fs.existsSync(res.sourcePath)).toBe(true);
      expect(fs.existsSync(res.metaPath)).toBe(true);
      expect(fs.existsSync(res.planPath)).toBe(true);

      const probed = probeImageDimensions(newToolchain(process.env as Record<string, string>), res.sourcePath);
      expect(probed).toEqual({ width: 400, height: 224 });

      // Re-running prepare with the SAME ratio preserves custom plan.json
      fs.writeFileSync(res.planPath, '{"ratio":"16:9","custom":true}\n');
      const second = await prepareSourceImage(inputImg, outDir, { ratio: '16:9' });
      expect(second.planCreated).toBe(false);
      expect(second.meta.ratio).toBe('16:9');
      expect(fs.readFileSync(res.planPath, 'utf8')).toBe('{"ratio":"16:9","custom":true}\n');

      // Re-running prepare with a DIFFERENT ratio rejects mismatch against existing plan.json
      await expect(prepareSourceImage(inputImg, outDir, { ratio: '9:16' })).rejects.toThrow(/不一致/);
    },
  );
});

describe('layered25d plan.json validation and clean-room prompt builders', () => {
  const validPlan: LayerPlan = {
    style: 'Warm hand-painted gouache animation background with crisp ink outlines',
    ratio: '16:9',
    depth: {
      order: ['foreground traveler with red scarf', 'stone archway midground', 'distant snow-capped peaks and sky'],
      ignore: 'bright white snow and sunlit clouds',
    },
    layers: [
      { name: 'sky_extend', kind: 'extend', subject: 'distant mountains and sunset clouds' },
      { name: 'arch_plate', kind: 'plate', remove: ['traveler'], keep: 'stone archway', holes: 'central arch opening' },
      { name: 'traveler_fg', kind: 'cutout', subject: 'traveler wearing a red scarf', exclude: 'stone arch' },
    ],
  };

  it('validates clean plan and rejects duplicate slugs, reserved names, invalid kinds, and ref path traversal', () => {
    const dir = tempDir();
    const ok = validateLayerPlan(validPlan, dir);
    expect(ok.layers).toHaveLength(3);
    expect(layerNeedsTransparency(ok.layers[0]!)).toBe(false);
    expect(layerNeedsTransparency(ok.layers[1]!)).toBe(true); // plate with holes
    expect(layerNeedsTransparency(ok.layers[2]!)).toBe(true); // cutout

    // Duplicate layer name (exact & case-insensitive)
    expect(() => validateLayerPlan({ ...validPlan, layers: [validPlan.layers[0], validPlan.layers[0]] }, dir)).toThrow(
      /重复/,
    );
    expect(() =>
      validateLayerPlan(
        {
          ...validPlan,
          layers: [
            { name: 'hero', kind: 'cutout' },
            { name: 'Hero', kind: 'plate' },
          ],
        },
        dir,
      ),
    ).toThrow(/重复/);

    // Reserved name & Windows reserved device names
    expect(() => validateLayerPlan({ ...validPlan, layers: [{ name: 'depth', kind: 'cutout' }] }, dir)).toThrow(
      /保留名/,
    );
    for (const winReserved of ['CON', 'nul', 'COM1', 'lpt9']) {
      expect(() => validateLayerPlan({ ...validPlan, layers: [{ name: winReserved, kind: 'cutout' }] }, dir)).toThrow(
        /保留名/,
      );
    }

    // Unsafe slug
    expect(() => validateLayerPlan({ ...validPlan, layers: [{ name: '../bad', kind: 'cutout' }] }, dir)).toThrow(
      /slug/,
    );

    // Invalid kind
    expect(() => validateLayerPlan({ ...validPlan, layers: [{ name: 'fg', kind: 'backdrop' }] }, dir)).toThrow(/kind/);

    // Path traversal in refs
    expect(() =>
      validateLayerPlan({ ...validPlan, layers: [{ name: 'fg', kind: 'cutout', refs: ['../secret.png'] }] }, dir),
    ).toThrow(/路径穿越/);

    expect(() =>
      validateLayerPlan({ ...validPlan, layers: [{ name: 'fg', kind: 'cutout', refs: ['/etc/passwd'] }] }, dir),
    ).toThrow(/绝对路径/);
  });

  it('builds clean-room prompts without forbidden checkerboard wording and enforces depth ordering', () => {
    const extPrompt = buildLayerPrompt(validPlan, validPlan.layers[0]!);
    const platePrompt = buildLayerPrompt(validPlan, validPlan.layers[1]!);
    const cutoutPrompt = buildLayerPrompt(validPlan, validPlan.layers[2]!);
    const depthPrompt = buildDepthPrompt(validPlan);

    for (const p of [extPrompt, platePrompt, cutoutPrompt, depthPrompt]) {
      expect(p.toLowerCase()).not.toContain('checkerboard');
    }

    expect(cutoutPrompt).toContain(validPlan.style);
    expect(cutoutPrompt).toContain('alpha = 0');
    expect(cutoutPrompt).toContain('solid and opaque');
    expect(cutoutPrompt.toLowerCase()).toContain('occluded');

    expect(platePrompt).toContain('traveler');
    expect(platePrompt).toContain('central arch opening');
    expect(platePrompt).toContain('alpha = 0');

    expect(extPrompt).toContain('parallax margin');

    expect(depthPrompt).toContain('#FFFFFF');
    expect(depthPrompt).toContain('#000000');
    expect(depthPrompt).toContain('1. foreground traveler with red scarf');
    expect(depthPrompt).toContain('3. distant snow-capped peaks and sky');
    expect(depthPrompt).toContain('bright white snow');
  });
});
