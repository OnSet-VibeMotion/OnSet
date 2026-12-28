import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetsBase } from '../assets';
import { encodePngRgb } from '../mediaprobe';
import { probeLookdevSession } from './lookdev-probe';

import { analyzeLookdevPixels, compareLookdevReports, emptyLookdevGeometry } from './lookdev-probe-analysis';
import { lookdevBrowserAudit } from './lookdev-probe-browser';
import { decodePngFrame } from './png_stats';

const temps: string[] = [];
afterEach(() => {
  vi.clearAllMocks();
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});
const previousStage = (globalThis as { __ONSET_STAGE__?: unknown }).__ONSET_STAGE__;
afterEach(() => {
  if (previousStage === undefined) delete (globalThis as { __ONSET_STAGE__?: unknown }).__ONSET_STAGE__;
  else (globalThis as { __ONSET_STAGE__?: unknown }).__ONSET_STAGE__ = previousStage;
});

function image(rgb: readonly [number, number, number]) {
  return encodePngRgb({ width: 2, height: 2, rgb: new Uint8Array([...rgb, ...rgb, ...rgb, ...rgb]) });
}

describe('lookdev material and pixel diagnostics', () => {
  it('flags only default material or missing light/shadow participation and retains mesh names', async () => {
    // biome-ignore lint/suspicious/noExplicitAny: untyped vendored THREE
    const THREE = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/three/three.module.js`).href)) as any;
    const scene = new THREE.Scene();
    const geometry = new THREE.BoxGeometry(2, 3, 4);
    const raw = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    raw.name = 'raw-default';
    const styled = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: '#dd5533' }));
    styled.name = 'custom-unlit-color';
    const lit = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ roughness: 0.3 }));
    lit.name = 'default-unlit';
    const configured = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ roughness: 0.4 }));
    configured.name = 'configured';
    configured.castShadow = true;
    const customShader = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    customShader.name = 'custom-shader';
    customShader.material.onBeforeCompile = () => {};
    const light = new THREE.DirectionalLight(0xffffff, 2);
    light.castShadow = true;
    scene.add(raw, styled, lit, configured, customShader, light);
    const gl = {
      finish: vi.fn(),
      getError: vi.fn().mockReturnValueOnce(0x0502).mockReturnValue(0),
    };
    (globalThis as { __ONSET_STAGE__?: unknown }).__ONSET_STAGE__ = { scene, renderer: { getContext: () => gl } };
    const audit = lookdevBrowserAudit() as Record<string, unknown>;
    expect(audit.found).toBe(true);
    expect(audit.vertexCount).toBe(120);
    expect(audit.triangleCount).toBe(60);
    expect(audit.webglError).toBe('WebGL error 0x502');
    expect(gl.finish).toHaveBeenCalledOnce();
    expect(gl.getError).toHaveBeenCalledTimes(2);
    expect(audit.meshes).toEqual([
      expect.objectContaining({ name: 'raw-default', reason: 'default_material' }),
      expect.objectContaining({ name: 'default-unlit', reason: 'missing_shadow_participation' }),
    ]);
  });

  it('deduplicates multi-material issues and respects instance and vertex colors', async () => {
    // biome-ignore lint/suspicious/noExplicitAny: untyped vendored THREE
    const THREE = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/three/three.module.js`).href)) as any;
    const scene = new THREE.Scene();
    const geometry = new THREE.BoxGeometry();
    const multi = new THREE.Mesh(geometry, [new THREE.MeshBasicMaterial(), new THREE.MeshStandardMaterial()]);
    multi.name = 'shared-name';
    const sameName = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    sameName.name = 'shared-name';
    const instanced = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), 1);
    instanced.setColorAt(0, new THREE.Color('#dd5533'));
    const coloredGeometry = geometry.clone();
    const colors = new Float32Array(coloredGeometry.attributes.position.count * 3).fill(1);
    coloredGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const vertexColors = new THREE.Mesh(coloredGeometry, new THREE.MeshBasicMaterial({ vertexColors: true }));
    scene.add(multi, sameName, instanced, vertexColors);
    (globalThis as { __ONSET_STAGE__?: unknown }).__ONSET_STAGE__ = {
      scene,
      renderer: { getContext: () => ({ finish: () => {}, getError: () => 0 }) },
    };

    const audit = lookdevBrowserAudit() as Record<string, unknown>;
    expect(audit.meshCount).toBe(4);
    expect(audit.meshes).toEqual([
      expect.objectContaining({ name: 'shared-name', reason: expect.stringContaining('MeshStandardMaterial') }),
      expect.objectContaining({ name: 'shared-name', reason: 'default_material' }),
    ]);
  });

  it('computes full histogram, clipping ratios, contrast, and dominant RGB/hex palette', () => {
    const report = analyzeLookdevPixels(decodePngFrame(image([0, 0, 255]), 0));
    expect(report.histogram.reduce((a, b) => a + b, 0)).toBe(4);
    expect(report.histogram[18]).toBe(4);
    expect(report.mean).toBeCloseTo(0.0722 * 255, 10);
    expect(report.stddev).toBeCloseTo(0, 10);
    expect(report.p5).toBe(18);
    expect(report.contrast_spread).toBe(0);
    expect(report.dominant_colors).toEqual([{ rgb: [0, 0, 255], hex: '#0000ff', ratio: 1 }]);
    expect(analyzeLookdevPixels(decodePngFrame(image([255, 255, 255]), 0)).blown_highlight_ratio).toBe(1);
    expect(analyzeLookdevPixels(decodePngFrame(image([0, 0, 0]), 0)).crushed_black_ratio).toBe(1);
  });

  it('reports positive/negative deltas without mutating either report', () => {
    const a = analyzeLookdevPixels(decodePngFrame(image([0, 0, 0]), 0));
    const b = analyzeLookdevPixels(decodePngFrame(image([255, 255, 255]), 0));
    const diff = compareLookdevReports(
      { geometry: { ...emptyGeometry(), unstylized_ratio: 0.25 }, luminance: b },
      { geometry: { ...emptyGeometry(), unstylized_ratio: 0.5 }, luminance: a },
      'before.json',
    );
    expect(diff).toMatchObject({ crushed_black_ratio: -1, blown_highlight_ratio: 1, unstylized_ratio: -0.25 });
  });
});

function emptyGeometry() {
  return { ...emptyLookdevGeometry(), vertex_count: 0, unstylized_ratio: 0 };
}

describe('headless probe orchestration', () => {
  it('uses the shared session for scene, screenshot, sheet and before/after PNG comparison', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-lookdev-'));
    temps.push(dir);
    const before = path.join(dir, 'before.png');
    fs.writeFileSync(before, image([0, 0, 0]));
    const audit = {
      found: true,
      meshes: [{ name: 'cube', material: 'MeshBasicMaterial', reason: 'default_material' }],
      vertexCount: 24,
      triangleCount: 12,
      drawCalls: 1,
      meshCount: 1,
      materialCount: 1,
    };
    const session = {
      entry: 'index.html',
      fps: 30,
      captureScreenshot: vi.fn(async () => image([128, 64, 32])),
      evaluate: vi.fn(async (expression: string) => {
        if (expression.includes('lookdevBrowserAudit')) {
          return { value: audit, errors: [{ message: 'shader compile warning', source: 'console' }] };
        }
        return { value: true, errors: [] };
      }),
    };
    const report = await probeLookdevSession(
      {
        sceneDir: dir,
        before,
        sampleTimeSeconds: 0.25,
        contactSheetPath: path.join(dir, 'sheet.png'),
        orbitAngles: [0, 90],
      },
      session as never,
    );
    expect(report.geometry.unstylized_count).toBe(1);
    expect(report.geometry.unstylized_ratio).toBe(1);
    expect(report.aaaLookdev).toMatchObject({ applicable: true, pbrDetailCoverage: 0, shadowMapEnabled: false });
    expect(report.aaaLookdev.diagnostics.map((item) => item.code)).toContain('missing_contact_shadow');
    expect(report.runtime.errors).toEqual(['shader compile warning']);
    expect(report.before?.mean_absolute_pixel_difference).toBeGreaterThan(0);
    expect(report.before).not.toHaveProperty('vertex_count');
    expect(report.before).not.toHaveProperty('unstylized_ratio');
    expect(report.contact_sheet?.angles).toEqual([0, 90]);
    expect(fs.existsSync(path.join(dir, 'sheet.png'))).toBe(true);
    expect(session.evaluate).toHaveBeenCalledWith(expect.any(String), { collectErrors: true });
    expect(session.evaluate.mock.calls[0]?.[0]).toContain('await __onsetSeekTo(8, 0.25)');
    expect(session.evaluate.mock.calls[0]?.[0]).toContain("new CustomEvent('hf-seek'");
    expect(session.evaluate.mock.calls[0]?.[0]).toContain('h.renderer.render(h.scene, h.camera)');
    expect(session.evaluate.mock.calls[1]?.[0]).toContain('lookdevBrowserAudit');
    expect(session.captureScreenshot.mock.invocationCallOrder[0]).toBeLessThan(
      session.evaluate.mock.invocationCallOrder[1]!,
    );
    expect(fs.readFileSync(path.join(dir, 'sheet.png')).subarray(1, 4).toString()).toBe('PNG');
  });

  it('does not emit duplicate angle tiles when camera orbit is unavailable', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-lookdev-no-orbit-'));
    temps.push(dir);
    const session = {
      entry: 'index.html',
      fps: 30,
      captureScreenshot: vi.fn(async () => image([128, 64, 32])),
      evaluate: vi.fn(async (expression: string) => {
        if (expression.includes('lookdevBrowserAudit')) {
          return { value: { found: true, meshes: [], meshCount: 0 }, errors: [] };
        }
        if (expression.includes('h.__lookdevOrbit =')) return { value: false, errors: [] };
        return { value: true, errors: [] };
      }),
    };
    const report = await probeLookdevSession(
      { sceneDir: dir, sampleTimeSeconds: 0, contactSheetPath: path.join(dir, 'sheet.png'), orbitAngles: [0, 90] },
      session as never,
    );
    expect(report.ok).toBe(false);
    expect(report.contact_sheet?.angles).toEqual([]);
    expect(report.warnings.join('\n')).toContain('不支持相机环绕');
    expect(session.captureScreenshot).toHaveBeenCalledTimes(2);
    expect(session.evaluate.mock.calls[0]?.[0]).toContain('await __onsetSeekTo(0, 0)');
    expect(fs.existsSync(path.join(dir, 'sheet.png'))).toBe(true);
  });

  it('writes unscaled <=960px tile inspection outputs when tilesDir is provided', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-lookdev-tiles-'));
    temps.push(dir);
    const tilesDir = path.join(dir, 'tiles');
    const session = {
      entry: 'index.html',
      fps: 30,
      captureScreenshot: vi.fn(async () => image([64, 128, 192])),
      evaluate: vi.fn(async (expression: string) => {
        if (expression.includes('lookdevBrowserAudit')) {
          return { value: { found: true, meshes: [], meshCount: 0 }, errors: [] };
        }
        return { value: true, errors: [] };
      }),
    };
    const report = await probeLookdevSession({ sceneDir: dir, tilesDir, sampleTimeSeconds: 0 }, session as never);
    expect(report.tiles?.grid).toMatchObject({ width: 2, height: 2, total_pixels: 4 });
    expect(report.tiles?.coverage).toMatchObject({ total_pixels: 4, seen_pixels: 0 });
    expect(fs.existsSync(report.tiles!.tiles[0]!.path!)).toBe(true);
  });
});
