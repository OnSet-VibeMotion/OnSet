import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as assets from '../assets';
import { buildLayeredSceneHtml } from './render';
import type { Scene25DConfig } from './types';

const layeredJsPath = path.join(assets.assetsBase(), 'assets', 'runtime', 'showcase-fx', 'layered-25d.js');

describe('layered-25d.js deterministic math, loop continuity, and scene HTML', () => {
  it('has zero Math.random, zero wall-clock/rAF calls, zero remote URLs, and stays <= 400 lines', () => {
    const src = fs.readFileSync(layeredJsPath, 'utf8');
    expect(src.split('\n').length).toBeLessThanOrEqual(400);
    expect(src).not.toMatch(/\bMath\.random\s*\(/);
    expect(src).not.toMatch(/\bDate\.now\s*\(/);
    expect(src).not.toMatch(/\bperformance\.now\s*\(/);
    expect(src).not.toMatch(/\brequestAnimationFrame\s*\(/);
    expect(src).not.toMatch(/\bsetInterval\s*\(/);
    expect(src).not.toMatch(/https?:\/\//i);
  });

  it('guarantees exact loop seam continuity f(0) === f(T) across camera, layers, and motes', async () => {
    const mod = (await import(pathToFileURL(layeredJsPath).href)) as {
      evaluateLayeredState: (
        t: number,
        cfg: Record<string, unknown>,
      ) => {
        camera: Record<string, number>;
        layers: Array<Record<string, number | string>>;
        motes: Array<Record<string, number>>;
      };
    };

    const cfg = {
      mode: 'loop',
      duration: 3.0,
      fps: 30,
      camera: {
        orbitX: 0.035,
        orbitY: 0.02,
        pushScale: 0.04,
        focusDepth: 0.7,
        focusDepthEnd: 0.85,
        motes: 16,
        seed: 42,
      },
      layers: [
        { name: 'bg', kind: 'extend', depth: 0.1, parallax: 0.65, drift: 0.01 },
        { name: 'mid', kind: 'plate', depth: 0.45, parallax: 1.0 },
        { name: 'fg', kind: 'cutout', depth: 0.88, parallax: 1.3, sway: 0.005 },
      ],
    };

    const s0 = mod.evaluateLayeredState(0, cfg);
    const sMid = mod.evaluateLayeredState(1.0, cfg);
    const sEnd = mod.evaluateLayeredState(3.0, cfg);

    // Exact loop continuity at t = 0 and t = duration
    expect(sEnd.camera).toEqual(s0.camera);
    expect(sEnd.layers).toEqual(s0.layers);
    expect(sEnd.motes).toEqual(s0.motes);

    // Non-trivial parallax motion at mid-cycle (foreground moves faster than background)
    expect(Math.abs(Number(sMid.layers[2]!.offsetX))).toBeGreaterThan(Math.abs(Number(sMid.layers[0]!.offsetX)) * 0.5);
    expect(sMid.camera.camX).not.toBe(0);
  });

  it('produces smooth monotonic push-in and rack-focus progression in oneshot mode', async () => {
    const mod = (await import(pathToFileURL(layeredJsPath).href)) as {
      evaluateLayeredState: (
        t: number,
        cfg: Record<string, unknown>,
      ) => {
        camera: { camX: number; zoom: number; focusDepth: number };
        layers: Array<{ depth: number; scale: number; blur: number }>;
      };
    };

    const cfg = {
      mode: 'oneshot',
      duration: 2.5,
      fps: 30,
      camera: { panX: 0.03, panY: 0.015, pushScale: 0.06, focusDepth: 0.45, focusDepthEnd: 0.88, dofStrength: 0.5 },
      layers: [
        { name: 'bg', kind: 'extend', depth: 0.1 },
        { name: 'mid', kind: 'plate', depth: 0.45 },
        { name: 'fg', kind: 'cutout', depth: 0.88 },
      ],
    };

    const t0 = mod.evaluateLayeredState(0, cfg);
    const tMid = mod.evaluateLayeredState(1.25, cfg);
    const tEnd = mod.evaluateLayeredState(2.5, cfg);

    expect(t0.camera.zoom).toBeCloseTo(1.0, 5);
    expect(tMid.camera.zoom).toBeGreaterThan(t0.camera.zoom);
    expect(tEnd.camera.zoom).toBeGreaterThan(tMid.camera.zoom);
    // Focus shifts from midground (0.45) to foreground (0.88)
    expect(t0.layers[1]!.blur).toBeLessThan(t0.layers[2]!.blur);
    expect(tEnd.layers[2]!.blur).toBeLessThan(tEnd.layers[1]!.blur);
  });

  it('generates self-contained offline scene.html compatible with ONSET_SCENE, __timelines, and hf-seek', () => {
    const spec: Scene25DConfig = {
      version: 1,
      mode: 'oneshot',
      duration_sec: 2.5,
      fps: 30,
      width: 640,
      height: 360,
      ratio: '16:9',
      depth_map: 'layers/aligned/depth.png',
      camera: {
        focus_depth: 0.72,
        focus_depth_end: 0.82,
        push_scale: 0.045,
        pan_x: 0.028,
        pan_y: 0.015,
        orbit_x: 0.03,
        orbit_y: 0.016,
        depth_displace: 0.014,
        dof_strength: 0.32,
        vignette: 0.24,
        motes: 24,
        seed: 1337,
      },
      layers: [
        {
          name: 'bg',
          kind: 'extend',
          src: 'layers/aligned/bg.png',
          width: 640,
          height: 360,
          depth: 0.1,
          parallax: 0.65,
          sway: 0,
          drift: 0.008,
        },
      ],
    };

    const html = buildLayeredSceneHtml(spec, { mode: 'loop', durationSec: 2.0, fps: 24, width: 640, height: 360 });
    expect(html).toContain('./vendor/showcase-fx/layered-25d.js');
    expect(html).toContain('window.ONSET_SCENE');
    expect(html).toContain('window.__timelines');
    expect(html).toContain("addEventListener('hf-seek'");
    expect(html).not.toMatch(/https?:\/\//i);
  });
});
