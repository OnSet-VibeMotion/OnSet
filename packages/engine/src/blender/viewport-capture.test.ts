import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decodePngRgb, encodePngRgb } from '../mediaprobe/png_codec';
import type { BlenderRunResult, RunBlenderOptions } from './runner';
import { CanonicalViewportViews, captureViewportViews, viewportCapturePythonSource } from './viewport-capture';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-viewport-test-'));
  dirs.push(dir);
  return dir;
}
function blend(): { root: string; file: string } {
  const root = tempDir();
  const file = path.join(root, 'source.blend');
  fs.writeFileSync(file, 'immutable source');
  return { root, file };
}
function result(overrides: Partial<BlenderRunResult> = {}): BlenderRunResult {
  return { ok: true, code: 0, data: { ok: true }, stdout: '', stderr: '', executable: '/mock/blender', ...overrides };
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('six-view read-only viewport capture', () => {
  it('generates bounded auto-framed cameras without any save operator', () => {
    const source = viewportCapturePythonSource();
    expect(source).toContain('("front", (0, -1, 0))');
    expect(source).toContain('("iso-3q", (1, -1, 0.8))');
    expect(source).toContain('to_track_quat');
    expect(source).toContain('camera_data.ortho_scale');
    expect(source).toContain('bpy.ops.render.render(write_still=True)');
    expect(source).not.toContain('save_as_mainfile');
    expect(source).not.toContain('bpy.ops.wm.save');
  });

  it('returns clean planned views without Blender or creating output files', async () => {
    const { root, file } = blend();
    const out = path.join(root, 'views');
    const captured = await captureViewportViews(file, {
      outDir: out,
      runner: async () =>
        result({
          ok: false,
          code: 2,
          data: null,
          error: 'install Blender',
          installHint: 'install Blender',
          executable: null,
        }),
    });
    expect(captured).toEqual({
      ok: true,
      available: false,
      reason: 'install Blender',
      plannedViews: [...CanonicalViewportViews],
      readOnly: true,
    });
    expect(fs.existsSync(out)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('immutable source');
  });

  it('validates six real PNGs, preserves source bytes, and writes a labeled 3x2 sheet', async () => {
    const { root, file } = blend();
    const out = path.join(root, 'views');
    const sheet = path.join(root, 'sheet.png');
    let generated = '';
    const runner = async (options: RunBlenderOptions): Promise<BlenderRunResult> => {
      generated = options.script!;
      const source = fs.readFileSync(generated, 'utf8');
      expect(source).toContain('ONSET_READONLY_INSPECTION');
      expect(options.blend).toBe(file);
      const args = options.args!;
      const output = args[args.indexOf('--out') + 1]!;
      expect(args).toContain('512');
      fs.mkdirSync(output, { recursive: true });
      for (const [index, name] of CanonicalViewportViews.entries()) {
        const value = 20 + index * 30;
        fs.writeFileSync(
          path.join(output, `${name}.png`),
          encodePngRgb({ width: 4, height: 2, rgb: new Uint8Array(24).fill(value) }),
        );
      }
      return result();
    };
    const captured = await captureViewportViews(file, {
      outDir: out,
      contactSheet: sheet,
      resolution: 512,
      runner,
    });
    expect(captured).toMatchObject({ ok: true, available: true, readOnly: true, contactSheet: sheet });
    expect(captured.available && captured.views.map((view) => view.name)).toEqual([...CanonicalViewportViews]);
    const image = decodePngRgb(fs.readFileSync(sheet));
    expect(image.width).toBe(1568);
    expect(image.height).toBe(536);
    expect(fs.readFileSync(file, 'utf8')).toBe('immutable source');
    expect(fs.existsSync(generated)).toBe(false);
  });

  it('rejects missing images and any source mutation', async () => {
    const missing = blend();
    await expect(
      captureViewportViews(missing.file, {
        outDir: path.join(missing.root, 'out'),
        runner: async () => result(),
      }),
    ).rejects.toThrow('缺少输出');
    const mutated = blend();
    await expect(
      captureViewportViews(mutated.file, {
        outDir: path.join(mutated.root, 'out'),
        runner: async () => {
          fs.writeFileSync(mutated.file, 'mutated');
          return result();
        },
      }),
    ).rejects.toThrow('发生变化');
  });

  it('validates output and resolution before launching Blender', async () => {
    const { root, file } = blend();
    let called = false;
    await expect(
      captureViewportViews(file, {
        outDir: path.join(root, 'views'),
        resolution: 0,
        runner: async () => {
          called = true;
          return result();
        },
      }),
    ).rejects.toThrow('resolution');
    expect(called).toBe(false);
  });
});
