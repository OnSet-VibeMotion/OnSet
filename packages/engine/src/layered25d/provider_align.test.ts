import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decodePngRgba, encodePngRgba, newToolchain, probeImageDimensions } from '../mediaprobe';
import { buildAgyCommandSpec, createAgyLayerProvider, locateAgyArtifact, parseAgyJsonOutput } from './agy_provider';
import { alignLayers, calibrateLayerDepths, computeAlignedDimensions, stripStrayAlphaSpecks } from './align';
import { generateLayers } from './provider';
import type { LayerPlan } from './types';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-layered25d-pa-'));
  temps.push(dir);
  return dir;
}

function makeRectPng(
  width: number,
  height: number,
  fill: [number, number, number, number],
  rect?: { x: number; y: number; w: number; h: number; color: [number, number, number, number] },
): Buffer {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inRect = rect && x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
      const c = inRect ? rect.color : fill;
      const i = (y * width + x) * 4;
      rgba[i] = c[0];
      rgba[i + 1] = c[1];
      rgba[i + 2] = c[2];
      rgba[i + 3] = c[3];
    }
  }
  return encodePngRgba({ width, height, rgba });
}

function makeDepthPng(width: number, height: number): Buffer {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const luma = Math.round((y / Math.max(1, height - 1)) * 255);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      rgba[i] = luma;
      rgba[i + 1] = luma;
      rgba[i + 2] = luma;
      rgba[i + 3] = 255;
    }
  }
  return encodePngRgba({ width, height, rgba });
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('agy provider: workspace isolation, brain lookup, alpha retry guard, --only, --dry-run', () => {
  function setupWorkDir(): { workDir: string; fakeAgy: string; brainDir: string } {
    const root = tempDir();
    const workDir = path.join(root, 'scene');
    const brainDir = path.join(root, 'brain');
    const fakeAgy = path.join(root, 'agy');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(brainDir, { recursive: true });
    fs.writeFileSync(fakeAgy, '#!/bin/sh\necho ok\n', { mode: 0o755 });

    fs.writeFileSync(
      path.join(workDir, 'source.png'),
      makeRectPng(160, 90, [30, 50, 90, 255], { x: 50, y: 20, w: 60, h: 50, color: [220, 80, 60, 255] }),
    );
    const plan: LayerPlan = {
      style: 'Crisp editorial flat vector illustration',
      ratio: '16:9',
      depth: ['red box foreground', 'navy background'],
      layers: [
        { name: 'bg_plate', kind: 'plate', remove: ['red box'] },
        { name: 'fg_box', kind: 'cutout', subject: 'red box' },
      ],
    };
    fs.writeFileSync(path.join(workDir, 'plan.json'), JSON.stringify(plan, null, 2));
    return { workDir, fakeAgy, brainDir };
  }

  it('supports --dry-run without invoking agy and --only selective regeneration', async () => {
    const { workDir, fakeAgy, brainDir } = setupWorkDir();
    let calls = 0;
    const provider = createAgyLayerProvider({
      exec: async () => {
        calls++;
        return { code: 0, stdout: '{}', stderr: '' };
      },
    });

    const dry = await generateLayers(workDir, {
      provider,
      dryRun: true,
      env: { AGY_BIN: fakeAgy, AGY_BRAIN_DIR: brainDir },
    });
    expect(dry.dryRun).toBe(true);
    expect(calls).toBe(0);
    expect(dry.jobs.map((j) => j.name)).toEqual(['bg_plate', 'fg_box', 'depth']);

    const onlyDry = await generateLayers(workDir, {
      provider,
      only: ['fg_box', 'depth'],
      dryRun: true,
      env: { AGY_BIN: fakeAgy, AGY_BRAIN_DIR: brainDir },
    });
    expect(onlyDry.jobs.map((j) => j.name)).toEqual(['fg_box', 'depth']);
    expect(calls).toBe(0);
  });

  it('isolates workspaces, retries 503 & opaque cutouts, and resolves artifacts from brain dir', async () => {
    const { workDir, fakeAgy, brainDir } = setupWorkDir();
    const seenCwds: string[] = [];
    const attemptsByImage = new Map<string, number>();

    const provider = createAgyLayerProvider({
      exec: async (input) => {
        seenCwds.push(input.cwd);
        // Safe mode (default unsafe=false) MUST NOT pass --dangerously-skip-permissions
        expect(input.args).not.toContain('--dangerously-skip-permissions');
        expect(input.args).toContain('--mode');
        expect(input.args).toContain('accept-edits');
        expect(input.args).toContain('--output-format');
        expect(input.args).toContain('json');
        const promptArg = input.args[input.args.indexOf('-p') + 1]!;
        const nameMatch = /^ImageName:\s*(.+)$/m.exec(promptArg)!;
        const imageName = nameMatch[1]!.trim();
        const baseName = imageName.replace(/_\d+$/, '');
        const attempt = (attemptsByImage.get(baseName) ?? 0) + 1;
        attemptsByImage.set(baseName, attempt);

        // Verify reference image was copied into isolated temp cwd/refs
        expect(fs.existsSync(path.join(input.cwd, 'refs', 'ref-0.png'))).toBe(true);

        // Simulate 503 capacity error on attempt 1 of bg_plate
        if (baseName === 'bg_plate' && attempt === 1) {
          return { code: 1, stdout: '', stderr: 'HTTP 503 RESOURCE_EXHAUSTED capacity overloaded' };
        }

        const convId = `conv-${baseName}-${attempt}`;
        const convDir = path.join(brainDir, convId);
        fs.mkdirSync(convDir, { recursive: true });
        const imgFile = path.join(convDir, `${imageName}.png`);

        if (baseName === 'fg_box' && attempt === 1) {
          // Opaque cutout -> must be rejected and retried!
          fs.writeFileSync(imgFile, makeRectPng(160, 90, [255, 255, 255, 255]));
        } else if (baseName === 'fg_box') {
          expect(promptArg).toContain('CRITICAL RETRY REQUIREMENT');
          fs.writeFileSync(
            imgFile,
            makeRectPng(160, 90, [0, 0, 0, 0], { x: 50, y: 20, w: 60, h: 50, color: [220, 80, 60, 255] }),
          );
        } else if (baseName === 'bg_plate') {
          fs.writeFileSync(imgFile, makeRectPng(160, 90, [30, 50, 90, 255]));
        } else {
          fs.writeFileSync(imgFile, makeDepthPng(160, 90));
        }

        // Return only conversation_id (forcing deterministic brain/<conversation_id>/ lookup)
        return { code: 0, stdout: JSON.stringify({ conversation_id: convId, status: 'ok' }), stderr: '' };
      },
    });

    const res = await generateLayers(workDir, {
      provider,
      concurrency: 2,
      retries: 3,
      retryBaseDelayMs: 1,
      env: { AGY_BIN: fakeAgy, AGY_BRAIN_DIR: brainDir },
    });

    expect(res.results).toHaveLength(3);
    const byName = new Map(res.results.map((r) => [r.name, r]));
    expect(byName.get('bg_plate')?.attempts).toBe(2);
    expect(byName.get('fg_box')?.attempts).toBe(2);
    expect(byName.get('fg_box')?.alpha?.transparentRatio).toBeGreaterThan(0.5);
    expect(byName.get('depth')?.attempts).toBe(1);

    // Every isolated temp workspace must be cleaned up after execution
    for (const cwd of seenCwds) {
      expect(fs.existsSync(cwd)).toBe(false);
    }
    expect(fs.existsSync(path.join(workDir, 'layers', 'raw', 'fg_box.png'))).toBe(true);
    expect(fs.existsSync(path.join(workDir, 'layers', 'raw', 'fg_box.prompt.txt'))).toBe(true);
    expect(fs.existsSync(path.join(workDir, 'layers', 'raw', 'fg_box.result.json'))).toBe(true);
  });

  it('enforces safe/unsafe agy args, Windows long-prompt stdin fallback, artifact root isolation, and NDJSON final priority', () => {
    const safeSpec = buildAgyCommandSpec('agy', 'short prompt', false, 'darwin');
    expect(safeSpec.args).toContain('--mode');
    expect(safeSpec.args).not.toContain('--dangerously-skip-permissions');
    expect(safeSpec.stdin).toBe('');

    const unsafeSpec = buildAgyCommandSpec('agy', 'short prompt', true, 'darwin');
    expect(unsafeSpec.args).toContain('--dangerously-skip-permissions');

    const longPrompt = 'x'.repeat(26000);
    const winSpec = buildAgyCommandSpec('agy', longPrompt, false, 'win32');
    expect(winSpec.args).toContain('--input-format');
    expect(winSpec.args).toContain('stream-json');
    expect(winSpec.args).not.toContain('-p');
    expect(JSON.parse(winSpec.stdin)).toEqual({ event: 'user', message: { content: longPrompt } });

    const root = tempDir();
    const brainDir = path.join(root, 'brain');
    const convDir = path.join(brainDir, 'conv-1');
    const workDir = path.join(root, 'work');
    const refsDir = path.join(workDir, 'refs');
    const outsideImg = path.join(root, 'outside.png');
    fs.mkdirSync(convDir, { recursive: true });
    fs.mkdirSync(refsDir, { recursive: true });
    fs.writeFileSync(outsideImg, makeRectPng(10, 10, [1, 2, 3, 255]));
    const previewImg = path.join(convDir, 'old-preview.png');
    const finalImg = path.join(convDir, 'fg_1.png');
    fs.writeFileSync(previewImg, makeRectPng(10, 10, [4, 5, 6, 255]));
    fs.writeFileSync(finalImg, makeRectPng(10, 10, [7, 8, 9, 255]));

    // Final structured image_path wins over earlier progress log path
    const ndjson = [
      JSON.stringify({ conversation_id: 'conv-1', note: `saw ${previewImg}` }),
      JSON.stringify({ conversation_id: 'conv-1', image_path: finalImg }),
    ].join('\n');
    const parsed = parseAgyJsonOutput(ndjson);
    expect(locateAgyArtifact(parsed, 'fg_1', brainDir, workDir, refsDir)).toBe(fs.realpathSync(finalImg));

    // Candidate outside allowed roots (brainDir/convDir or workDir) MUST be rejected
    const outsideParsed = parseAgyJsonOutput(
      JSON.stringify({ conversation_id: 'conv-missing', image_path: outsideImg }),
    );
    expect(locateAgyArtifact(outsideParsed, 'fg_1', brainDir, workDir, refsDir)).toBeNull();
  });

  it('rejects symlink references escaping workDir', async () => {
    const { workDir, fakeAgy, brainDir } = setupWorkDir();
    const secretFile = path.join(tempDir(), 'secret.png');
    fs.writeFileSync(secretFile, makeRectPng(10, 10, [1, 2, 3, 255]));
    const linkPath = path.join(workDir, 'escape.png');
    fs.symlinkSync(secretFile, linkPath);
    const plan = JSON.parse(fs.readFileSync(path.join(workDir, 'plan.json'), 'utf8')) as LayerPlan;
    plan.layers[0]!.refs = ['escape.png'];
    fs.writeFileSync(path.join(workDir, 'plan.json'), JSON.stringify(plan));

    await expect(
      generateLayers(workDir, { dryRun: true, env: { AGY_BIN: fakeAgy, AGY_BRAIN_DIR: brainDir } }),
    ).rejects.toThrow(/逃出工作目录/);
  });
});

describe('alignLayers, alpha speck cleanup, MAD calculation, and 3 QA artifacts', () => {
  it('strips alpha specks < 16, preserves extend margin, and calibrates depths', () => {
    const img = {
      width: 2,
      height: 1,
      rgba: new Uint8Array([200, 100, 50, 12, 10, 20, 30, 240]),
    };
    const cleaned = stripStrayAlphaSpecks(img, 16);
    expect([...cleaned.rgba]).toEqual([0, 0, 0, 0, 10, 20, 30, 240]);

    expect(computeAlignedDimensions(320, 100, 160, 100, 'extend')).toEqual({ width: 320, height: 100 });
    expect(computeAlignedDimensions(320, 100, 160, 100, 'plate')).toEqual({ width: 160, height: 100 });

    const depths = calibrateLayerDepths([
      { name: 'bg', kind: 'extend' },
      { name: 'mid', kind: 'plate' },
      { name: 'fg1', kind: 'cutout' },
      { name: 'fg2', kind: 'cutout' },
    ]);
    expect(depths[0]!).toBeLessThan(depths[1]!);
    expect(depths[1]!).toBeLessThan(depths[2]!);
    expect(depths[2]!).toBeLessThan(depths[3]!);
  });

  it.skipIf(!hasFfmpeg)(
    'aligns layers, computes near-zero MAD for faithful stack, and outputs 3 QA JPEGs + scene-25d.json',
    async () => {
      const workDir = tempDir();
      const rawDir = path.join(workDir, 'layers', 'raw');
      fs.mkdirSync(rawDir, { recursive: true });

      const W = 160;
      const H = 90;
      // Source = navy background + red foreground rectangle
      fs.writeFileSync(
        path.join(workDir, 'source.png'),
        makeRectPng(W, H, [30, 50, 90, 255], { x: 48, y: 20, w: 64, h: 50, color: [220, 80, 60, 255] }),
      );
      const plan: LayerPlan = {
        style: 'Clean vector demo',
        ratio: '16:9',
        depth: true,
        layers: [
          { name: 'bg_extend', kind: 'extend' },
          { name: 'mid_plate', kind: 'plate', holes: 'upper sky' },
          { name: 'fg_hero', kind: 'cutout', subject: 'red rectangle' },
        ],
      };
      fs.writeFileSync(path.join(workDir, 'plan.json'), JSON.stringify(plan, null, 2));

      // Wider extend backdrop (200x90), transparent plate (160x90), cutout with stray alpha specks (alpha=8 outside)
      fs.writeFileSync(path.join(rawDir, 'bg_extend.png'), makeRectPng(200, 90, [30, 50, 90, 255]));
      fs.writeFileSync(path.join(rawDir, 'mid_plate.png'), makeRectPng(W, H, [30, 50, 90, 255]));
      fs.writeFileSync(
        path.join(rawDir, 'fg_hero.png'),
        makeRectPng(W, H, [255, 255, 255, 8], { x: 48, y: 20, w: 64, h: 50, color: [220, 80, 60, 255] }),
      );
      fs.writeFileSync(path.join(rawDir, 'depth.png'), makeDepthPng(W, H));

      const res = await alignLayers(workDir);
      expect(res.recompositionMad).toBe(0);
      expect(res.layers).toHaveLength(3);
      expect(res.layers[0]!.width).toBe(200); // extend margin preserved!
      expect(res.layers[2]!.alpha_coverage).toBeGreaterThan(0.2);

      // Stray alpha specks in fg_hero must be zeroed
      const alignedFg = decodePngRgba(fs.readFileSync(res.layers[2]!.aligned_path));
      expect(alignedFg.rgba[3]).toBe(0);

      // Verify all 3 QA JPEGs exist and probe cleanly
      const tc = newToolchain(process.env as Record<string, string>);
      for (const qaFile of [res.qaCompositePath, res.qaSheetPath, res.qaDepthPath!]) {
        expect(fs.existsSync(qaFile), qaFile).toBe(true);
        const dim = probeImageDimensions(tc, qaFile);
        expect(dim.width).toBeGreaterThan(100);
        expect(dim.height).toBeGreaterThan(50);
      }

      expect(fs.existsSync(res.sceneConfigPath)).toBe(true);
      expect(res.sceneConfig.depth_map).toBe('layers/aligned/depth.png');
      expect(res.sceneConfig.layers).toHaveLength(3);

      // Failed re-align (missing layer) must preserve previous aligned files & scene-25d.json untouched
      const prevBgBytes = fs.readFileSync(res.layers[0]!.aligned_path);
      const prevCfgText = fs.readFileSync(res.sceneConfigPath, 'utf8');
      fs.rmSync(path.join(rawDir, 'fg_hero.png'));
      fs.writeFileSync(path.join(rawDir, 'bg_extend.png'), makeRectPng(200, 90, [99, 99, 99, 255]));
      await expect(alignLayers(workDir)).rejects.toThrow(/fg_hero/);
      expect(fs.readFileSync(res.layers[0]!.aligned_path).equals(prevBgBytes)).toBe(true);
      expect(fs.readFileSync(res.sceneConfigPath, 'utf8')).toBe(prevCfgText);
    },
  );
});
