import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import * as assets from '../assets';
import * as determinism from '../determinism';
import * as launch from '../launch';
import { initialize } from '../project/init';
import { builtinSources } from '../project/testsupport';
import * as projectinit from '../projectinit';
import { prepareResources } from './resources';
import { load } from './scene';
import { resolveAllSkills } from './skills';

const temps: string[] = [];
function tempDir(prefix = 'onset-onetake-rt-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

/** Minimal deterministic DOM stub for pure Node verification of ui-kit & onetake-camera. */
function makeFakeDocument() {
  const makeStyle = () => {
    const props = new Map<string, string>();
    return new Proxy<Record<string, unknown>>(
      {
        setProperty(k: string, v: string) {
          props.set(k, v);
        },
        getPropertyValue(k: string) {
          return props.get(k) ?? '';
        },
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop as string];
          return props.get(String(prop)) ?? '';
        },
        set(_target, prop, value) {
          props.set(String(prop), String(value));
          return true;
        },
      },
    );
  };

  const makeNode = (tag: string) => {
    const node: Record<string, unknown> = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      className: '',
      id: '',
      textContent: '',
      innerHTML: '',
      children: [] as unknown[],
      dataset: {} as Record<string, string>,
      style: makeStyle(),
      appendChild(child: Record<string, unknown>) {
        (node.children as unknown[]).push(child);
        child.parentNode = node;
        return child;
      },
    };
    return node;
  };

  return {
    createElement: (tag: string) => makeNode(tag),
    createTextNode: (text: string) => ({ nodeType: 3, textContent: String(text) }),
  };
}

const runtimeDir = () => path.join(assets.assetsBase(), 'assets', 'runtime', 'onset-fx');

describe('onset-fx onetake-camera.js & ui-kit.js/css determinism and behavior', () => {
  it('ships clean-room files with zero remote URLs, zero non-deterministic APIs, and passes determinism.scan', () => {
    const dir = tempDir();
    const dst = path.join(dir, 'vendor', 'onset-fx');
    fs.mkdirSync(dst, { recursive: true });
    for (const file of ['onetake-camera.js', 'ui-kit.js', 'ui-kit.css']) {
      const full = path.join(runtimeDir(), file);
      expect(fs.existsSync(full), `missing ${file}`).toBe(true);
      const src = fs.readFileSync(full, 'utf8');
      expect(src, file).not.toMatch(/\bMath\.random\s*\(/);
      expect(src, file).not.toMatch(/\bDate\.now\s*\(/);
      expect(src, file).not.toMatch(/\bperformance\.now\s*\(/);
      expect(src, file).not.toMatch(/\brequestAnimationFrame\s*\(/);
      expect(src, file).not.toMatch(/\bsetInterval\s*\(/);
      expect(src, file).not.toMatch(/https?:\/\//i);
      expect(src, file).not.toMatch(/@import\s+url/i);
      expect(src, file).not.toMatch(/animation\s*:[^;]*\binfinite\b/i);
      fs.copyFileSync(full, path.join(dst, file));
    }

    fs.writeFileSync(
      path.join(dir, 'index.html'),
      `<!doctype html><html><head><link rel="stylesheet" href="./vendor/onset-fx/ui-kit.css"></head><body>
        <div id="vp"><div id="world"></div></div>
        <script type="module">
          import { createOneTakeCamera } from './vendor/onset-fx/onetake-camera.js';
          import { createAppWindow, createCommandBar, createCardMorph, createCodePane, createCarryCursor } from './vendor/onset-fx/ui-kit.js';
          void [createOneTakeCamera, createAppWindow, createCommandBar, createCardMorph, createCodePane, createCarryCursor];
        </script>
      </body></html>`,
    );

    const scan = determinism.scan(dir);
    expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
    expect(scan.findings).toEqual([]);
  });

  it('evaluates onetake-camera deterministically with 10x+ zoom, dead-still hold rests, recoil impulses, and morphAnchor', async () => {
    const mod = (await import(pathToFileURL(path.join(runtimeDir(), 'onetake-camera.js')).href)) as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const doc = makeFakeDocument();
    const vp = Object.assign(doc.createElement('div'), { clientWidth: 1920, clientHeight: 1080 });
    const world = doc.createElement('div');
    const cam = mod.createOneTakeCamera(vp, world, {
      viewportWidth: 1920,
      viewportHeight: 1080,
      spring: 0.12,
      drift: { amplitudePx: 6, amplitudeDeg: 0.3, frequency: 0.7, seed: 2026 },
    }) as {
      setKeyframes: (kfs: unknown[]) => unknown;
      impulse: (t: number, s: number, d: number) => unknown;
      focusRect: (r: unknown, p?: number) => { x: number; y: number; zoom: number; rotateDeg: number };
      morphAnchor: (a: unknown, b: unknown, p: number) => Record<string, unknown>;
      seek: (t: number) => Record<string, unknown>;
      evaluate: (t: number) => Record<string, unknown>;
    };

    // focusRect supports 10x+ crisp UI close-up zoom.
    const tinyControl = cam.focusRect({ x: 800, y: 400, width: 140, height: 60 }, 48);
    expect(tinyControl.zoom).toBeGreaterThanOrEqual(10);
    expect(tinyControl.x).toBeCloseTo(870, 3);
    expect(tinyControl.y).toBeCloseTo(430, 3);

    cam.setKeyframes([
      { t: 0.0, x: 960, y: 540, zoom: 1.0, rotateDeg: 0, holdSec: 0.4 },
      { t: 1.6, x: tinyControl.x, y: tinyControl.y, zoom: tinyControl.zoom, rotateDeg: -1.5, holdSec: 0.5 },
      { t: 3.4, x: 960, y: 540, zoom: 0.9, rotateDeg: 0, holdSec: 0.6 },
    ]);
    cam.impulse(2.4, 1.0, 10);

    // Out-of-order seek produces bit-for-bit identical transforms and poses.
    const seq1 = [0.5, 1.5, 2.5, 3.5].map((t) => cam.seek(t));
    const seq2 = [3.5, 0.5, 2.5, 1.5].map((t) => cam.seek(t));
    expect(seq1[0]).toEqual(seq2[1]);
    expect(seq1[1]).toEqual(seq2[3]);
    expect(seq1[2]).toEqual(seq2[2]);
    expect(seq1[3]).toEqual(seq2[0]);

    // Handheld drift is active during motion transit and exact 0 during hold windows.
    const duringHold = cam.evaluate(1.85) as { inHold: boolean; drift: { x: number; y: number; rotateDeg: number } };
    expect(duringHold.inHold).toBe(true);
    expect(duringHold.drift).toEqual({ x: 0, y: 0, rotateDeg: 0 });

    const duringMove = cam.evaluate(1.0) as { inHold: boolean; drift: { x: number; y: number; rotateDeg: number } };
    expect(duringMove.inHold).toBe(false);
    expect(Math.abs(duringMove.drift.x) + Math.abs(duringMove.drift.y)).toBeGreaterThan(0);

    // Recoil impulse is zero before tHit, positive immediately after, and decays cleanly.
    const beforeHit = cam.evaluate(2.39) as { recoil: { y: number; zoomMul: number } };
    const atPeak = cam.evaluate(2.5) as { recoil: { y: number; zoomMul: number } };
    const afterDecay = cam.evaluate(3.9) as { recoil: { y: number; zoomMul: number } };
    expect(beforeHit.recoil.y).toBe(0);
    expect(beforeHit.recoil.zoomMul).toBe(1);
    expect(atPeak.recoil.y).toBeGreaterThan(5);
    expect(atPeak.recoil.zoomMul).toBeGreaterThan(1.02);
    expect(Math.abs(afterDecay.recoil.y)).toBeLessThan(0.01);

    // morphAnchor smoothly crossfades and cleanly resets on reverse seek.
    const fromEl = doc.createElement('div');
    fromEl.dataset = { worldRect: '660,480,600,72' };
    const toEl = doc.createElement('div');
    toEl.dataset = { worldRect: '240,140,1440,800' };
    const mid = cam.morphAnchor(fromEl, toEl, 0.5);
    expect(Number(mid.width)).toBeCloseTo(1020, 1);
    expect(Number(mid.fromOpacity)).toBeGreaterThan(0);
    expect(Number(mid.toOpacity)).toBeGreaterThan(0);
    cam.morphAnchor(fromEl, toEl, 0);
    expect((fromEl.style as Record<string, string>).transform).toBe('');
    expect((fromEl.style as Record<string, string>).opacity).toBe('1');
    expect((toEl.style as Record<string, string>).opacity).toBe('0');
  });

  it('drives all 5 ui-kit primitives deterministically from timestamps', async () => {
    const ui = (await import(pathToFileURL(path.join(runtimeDir(), 'ui-kit.js')).href)) as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const doc = makeFakeDocument();

    const win = ui.createAppWindow({
      document: doc,
      variant: 'web',
      url: 'app.example.dev/stage',
      sidebarItems: ['Stage', 'Beats'],
      palette: { bg: '#090b10', accent: '#38bdf8' },
    }) as { el: Record<string, unknown>; variant: string; sidebarEl: unknown };
    expect(win.variant).toBe('web');
    expect(win.sidebarEl).toBeTruthy();

    const mob = ui.createAppWindow({ document: doc, variant: 'mobile' }) as { variant: string; sidebarEl: unknown };
    expect(mob.variant).toBe('mobile');
    expect(mob.sidebarEl).toBeNull();

    let lastMorphP = -1;
    const cmd = ui.createCommandBar({
      document: doc,
      text: 'onset deploy',
      startTime: 0.2,
      charsPerSec: 20,
      submitAt: 1.0,
      submitDuration: 0.3,
      items: [{ label: 'Deploy production', hint: '↵' }],
      onSubmitMorph: (p: number) => {
        lastMorphP = p;
      },
    }) as { seek: (t: number) => Record<string, unknown> };
    const atHalf = cmd.seek(0.5);
    expect(atHalf.text).toBe('onset ');
    const atSubmit = cmd.seek(1.15);
    expect(atSubmit.text).toBe('onset deploy');
    expect(Number(atSubmit.submitProgress)).toBeCloseTo(0.5, 4);
    expect(lastMorphP).toBeCloseTo(0.5, 4);
    expect(cmd.seek(0).text).toBe('');

    const card = ui.createCardMorph({
      document: doc,
      collapsed: { width: 300, height: 150, radius: 14 },
      expanded: { width: 700, height: 420, radius: 22 },
      startTime: 1.0,
      duration: 0.8,
    }) as { seek: (t: number) => Record<string, number> };
    expect(card.seek(1.0).width).toBeCloseTo(300, 1);
    expect(card.seek(1.4).width).toBeCloseTo(500, 1);
    expect(card.seek(1.8).width).toBeCloseTo(700, 1);
    expect(card.seek(1.0).width).toBeCloseTo(300, 1);

    const tokens = ui.tokenizeCodeLine('const fps = 30; // deterministic', 'js') as Array<{
      kind: string;
      text: string;
    }>;
    expect(tokens.some((t) => t.kind === 'kw' && t.text === 'const')).toBe(true);
    expect(tokens.some((t) => t.kind === 'num' && t.text === '30')).toBe(true);
    expect(tokens.some((t) => t.kind === 'com')).toBe(true);

    const pane = ui.createCodePane({
      document: doc,
      lines: ['import cam from "./cam.js";', 'cam.seek(1.5);', 'cam.impulse(2.0, 1);'],
      focusKeyframes: [
        { t: 0, lines: [1], scrollLine: 0 },
        { t: 1, lines: [2, 3], scrollLine: 1 },
      ],
    }) as { seek: (t: number) => Record<string, unknown>; lineEls: Array<{ className: string }> };
    pane.seek(1.2);
    expect(pane.lineEls[0].className).toContain('oui-code__line--dim');
    expect(pane.lineEls[1].className).toContain('oui-code__line--focus');

    const cursor = ui.createCarryCursor({
      document: doc,
      waypoints: [
        { t: 0, x: 100, y: 100 },
        { t: 1.0, x: 500, y: 300, click: true },
        { t: 2.0, x: 900, y: 400 },
      ],
    }) as { seek: (t: number) => Record<string, unknown>; getClickTimestamps: () => number[] };
    expect(cursor.getClickTimestamps()).toEqual([1.0]);
    const atClick = cursor.seek(1.05) as { pressScale: number; rippleOpacity: number };
    expect(atClick.pressScale).toBeLessThan(1);
    expect(atClick.rippleOpacity).toBeGreaterThan(0.2);
    expect(cursor.seek(1.05)).toEqual(cursor.seek(1.05));
  });

  it('mounts vendor/onset-fx/{onetake-camera.js,ui-kit.js,ui-kit.css} on demand with zero bloat on unrelated tracks', () => {
    const home = tempDir('onset-home-');
    const env = { HOME: home };

    // 1. Plain speech project: zero onetake-camera / ui-kit mounts
    const speechProj = path.join(tempDir(), 'speech');
    initialize(speechProj, ...builtinSources());
    const sPlainDir = path.join(speechProj, 'scenes', 'scene-001');
    fs.mkdirSync(sPlainDir, { recursive: true });
    fs.writeFileSync(path.join(sPlainDir, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:02,000\nhi\n');
    fs.writeFileSync(
      path.join(sPlainDir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 2,
        output: 'out.mp4',
        transcript: 'transcript.srt',
        text: 'hi',
        film_style: 'none',
      }),
    );
    const plain = load(sPlainDir);
    const plainMounted = prepareResources(plain, resolveAllSkills('claude', sPlainDir, env, plain));
    expect(Object.keys(plainMounted).some((k) => k.includes('onetake-camera') || k.includes('ui-kit'))).toBe(false);

    // 2. Launch project with production_mode: one_take -> mounts ONLY the 3 lightweight files, zero Three.js!
    const launchProj = path.join(tempDir(), 'launch-ot');
    projectinit.create({ target: launchProj, canvas: 'landscape-16x9', delivery: 'launch', narration: 'solo' });
    launch.writeLaunchConfig(launchProj, {
      schema: 1,
      production_mode: 'one_take',
      audio_mode: 'music_sfx',
      language: 'en',
      duration_seconds: 20,
    });
    const sOtDir = path.join(launchProj, 'scenes', 'scene-001');
    fs.mkdirSync(sOtDir, { recursive: true });
    fs.writeFileSync(path.join(sOtDir, 'transcription.srt'), '');
    fs.writeFileSync(
      path.join(sOtDir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 20,
        output: 'out.mp4',
        transcript: 'transcription.srt',
        text: 'One take',
        film_style: 'none',
      }),
    );
    const otScene = load(sOtDir);
    const otMounted = prepareResources(otScene, resolveAllSkills('claude', sOtDir, env, otScene));
    expect(otMounted['asset:vendor/onset-fx/onetake-camera.js']).toMatch(/^[a-f0-9]{64}$/);
    expect(otMounted['asset:vendor/onset-fx/ui-kit.js']).toMatch(/^[a-f0-9]{64}$/);
    expect(otMounted['asset:vendor/onset-fx/ui-kit.css']).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(otMounted).some((k) => k.includes('vendor/three'))).toBe(false);
    expect(Object.keys(otMounted).some((k) => k.includes('stage-host.js'))).toBe(false);
  });
});
