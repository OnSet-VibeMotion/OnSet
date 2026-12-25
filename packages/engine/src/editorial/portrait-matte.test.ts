import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';

const runtimePath = path.join(assetsBase(), 'assets', 'runtime', 'portrait-matte.js');
type PortraitModule = {
  listPortraitStyles(): string[];
  quantizePortraitTime(time: number, style: string): number;
  renderPortraitTypography(
    ctx: unknown,
    state: Record<string, unknown>,
  ): { quantizedTimeSec: number; lineCount: number; layers: string[] };
};
const load = async () => (await import(pathToFileURL(runtimePath).href)) as PortraitModule;

function mockContext() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const methods = [
    'save',
    'restore',
    'fillRect',
    'drawImage',
    'translate',
    'rotate',
    'scale',
    'strokeText',
    'fillText',
  ];
  const ctx: Record<string, unknown> = { canvas: { width: 1080, height: 1920 } };
  for (const method of methods) ctx[method] = (...args: unknown[]) => calls.push({ method, args });
  return { ctx, calls };
}

describe('offline portrait matte kinetic typography runtime', () => {
  it('ships six quantized styles without dependencies, network, randomness, or wall-clock reads', async () => {
    const source = fs.readFileSync(runtimePath, 'utf8');
    const mod = await load();
    expect(mod.listPortraitStyles()).toEqual(['kinetic', 'neon', 'glow', 'canvas', 'studio', 'aqua']);
    expect(source.split('\n').length).toBeLessThanOrEqual(400);
    expect(source).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|https?:|\bMath\.random|\bDate\.now|@font-face/);
    for (const style of mod.listPortraitStyles()) {
      const { ctx } = mockContext();
      expect(mod.renderPortraitTypography(ctx, { style, text: 'Offline type', timeSec: 0.3 }).lineCount).toBe(1);
    }
  });

  it('composites background, behind-subject type, and foreground matte in strict order', async () => {
    const mod = await load();
    const { ctx, calls } = mockContext();
    const background = { name: 'background', width: 1080, height: 1920 };
    const matte = { name: 'matte', width: 1080, height: 1920 };
    const result = mod.renderPortraitTypography(ctx, {
      style: 'kinetic',
      text: 'BEHIND\nTHE SUBJECT',
      backgroundPlate: background,
      subjectMatte: matte,
      timeSec: 0.5,
    });
    const images = calls.filter((call) => call.method === 'drawImage');
    const typeIndex = calls.findIndex((call) => call.method === 'fillText');
    expect(images[0]?.args[0]).toBe(background);
    expect(images.at(-1)?.args[0]).toBe(matte);
    expect(typeIndex).toBeGreaterThan(calls.indexOf(images[0]!));
    expect(typeIndex).toBeLessThan(calls.indexOf(images.at(-1)!));
    expect(result.layers).toEqual(['background-plate', 'behind-subject-typography', 'foreground-subject-matte']);
  });

  it('quantizes animation time deterministically and uses only system fonts', async () => {
    const mod = await load();
    expect(mod.quantizePortraitTime(0.12, 'kinetic')).toBe(mod.quantizePortraitTime(0.129, 'kinetic'));
    const a = mockContext();
    const b = mockContext();
    const state = { style: 'neon', text: 'Same frame', timeSec: 0.12 };
    const ra = mod.renderPortraitTypography(a.ctx, state);
    const rb = mod.renderPortraitTypography(b.ctx, state);
    expect(rb.quantizedTimeSec).toBe(ra.quantizedTimeSec);
    expect(b.calls).toEqual(a.calls);
    const source = fs.readFileSync(runtimePath, 'utf8');
    expect(source).toContain('system-ui');
    expect(source).not.toContain('FontFace');
  });
});
