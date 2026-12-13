import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as assets from '../assets';
import * as determinism from '../determinism';
import { computePreviewDimensions } from '../mediaprobe';
import { initialize } from '../project/init';
import { builtinSources } from '../project/testsupport';
import { prepareResources } from './resources';
import { previewOutputPath } from './run_preview';
import { buildPrompt, load, outputPath } from './scene';
import {
  Layered25DSkillName,
  layered25DPrompt,
  resolveAllSkills,
  ShowcaseFxSkillName,
  showcaseFxPrompt,
  stagedSkills,
} from './skills';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-showcase-fx-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const expectedModules = [
  'common.js',
  'fisheye-focus.js',
  'terminal-typer.js',
  'candlestick-chart.js',
  'globe-arcs-3d.js',
  'vinyl-player.js',
  'spotlight-reveal.js',
  'colorize-swirl.js',
  'dolly-zoom-3d.js',
  'photo-ticker-3d.js',
  'layered-25d.js',
  'index.js',
];

describe('showcase-fx offline runtime, skill, and preview helpers', () => {
  it('ships all 9 clean-room modules + barrel with zero remote URLs, zero Math.random, and single three.module.js', () => {
    const fxDir = path.join(assets.assetsBase(), 'assets', 'runtime', 'showcase-fx');
    for (const file of expectedModules) {
      const full = path.join(fxDir, file);
      expect(fs.existsSync(full), `missing ${file}`).toBe(true);
      const src = fs.readFileSync(full, 'utf8');
      expect(src, `${file} must not use Math.random`).not.toMatch(/\bMath\.random\s*\(/);
      expect(src, `${file} must not use Date.now`).not.toMatch(/\bDate\.now\s*\(/);
      expect(src, `${file} must not use performance.now`).not.toMatch(/\bperformance\.now\s*\(/);
      expect(src, `${file} must not use requestAnimationFrame`).not.toMatch(/\brequestAnimationFrame\s*\(/);
      expect(src, `${file} must not use setInterval`).not.toMatch(/\bsetInterval\s*\(/);
      expect(src, `${file} must not contain remote URLs`).not.toMatch(/https?:\/\//i);
      expect(src, `${file} must not use remote @import`).not.toMatch(/@import\s+url/i);
      expect(src.split('\n').length, `${file} should stay <= 400 lines`).toBeLessThanOrEqual(400);
    }

    const allAssets = assets.files().walkFiles();
    const threeBundles = allAssets.filter((rel) => path.basename(rel) === 'three.module.js');
    expect(threeBundles).toEqual(['runtime/three/three.module.js']);
  });

  it('passes determinism.scan and determinism.checkSceneGlsl across all 9 showcase-fx modules', () => {
    const dir = tempDir();
    const fxSrc = path.join(assets.assetsBase(), 'assets', 'runtime', 'showcase-fx');
    const fxDst = path.join(dir, 'vendor', 'showcase-fx');
    fs.mkdirSync(fxDst, { recursive: true });
    for (const file of expectedModules) {
      fs.copyFileSync(path.join(fxSrc, file), path.join(fxDst, file));
    }
    const threeDst = path.join(dir, 'vendor', 'three');
    fs.mkdirSync(threeDst, { recursive: true });
    fs.copyFileSync(
      path.join(assets.assetsBase(), 'assets', 'runtime', 'three', 'three.module.js'),
      path.join(threeDst, 'three.module.js'),
    );
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      `<!doctype html><html><body>
        <script type="importmap">{"imports":{"three":"./vendor/three/three.module.js"}}</script>
        <div id="stage"></div>
        <script type="module">
          import './vendor/showcase-fx/common.js';
          import './vendor/showcase-fx/fisheye-focus.js';
          import './vendor/showcase-fx/terminal-typer.js';
          import './vendor/showcase-fx/candlestick-chart.js';
          import './vendor/showcase-fx/globe-arcs-3d.js';
          import './vendor/showcase-fx/vinyl-player.js';
          import './vendor/showcase-fx/spotlight-reveal.js';
          import './vendor/showcase-fx/colorize-swirl.js';
          import './vendor/showcase-fx/dolly-zoom-3d.js';
          import './vendor/showcase-fx/photo-ticker-3d.js';
          import './vendor/showcase-fx/layered-25d.js';
          import { SHOWCASE_FX_CATALOG } from './vendor/showcase-fx/index.js';
          void SHOWCASE_FX_CATALOG;
        </script>
      </body></html>`,
    );

    const det = determinism.scan(dir);
    expect(det.findings).toEqual([]);
    expect(det.ok).toBe(true);
    for (const file of expectedModules) {
      expect(det.files).toContain(`vendor/showcase-fx/${file}`);
    }

    const glsl = determinism.checkSceneGlsl(dir, { files: det.files });
    expect(glsl.errors).toEqual([]);
  });

  it('mounts vendor/showcase-fx on demand and only mounts vendor/three when 3D components are requested', () => {
    const proj = path.join(tempDir(), 'video');
    initialize(proj, ...builtinSources());
    fs.writeFileSync(
      path.join(proj, 'onset.flow.json'),
      JSON.stringify({ version: 1, production: { id: 'speech', canvas: 'landscape-16x9', render_prompt: 9 } }),
    );
    const home = tempDir();
    const env = { HOME: home };

    const makeScene = (name: string, promptMd: string) => {
      const sdir = path.join(proj, 'scenes', name);
      fs.mkdirSync(sdir, { recursive: true });
      fs.writeFileSync(path.join(sdir, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:02,000\nhello\n');
      fs.writeFileSync(
        path.join(sdir, 'scene.json'),
        JSON.stringify({
          id: name,
          duration_seconds: 2,
          output: 'out.mp4',
          transcript: 'transcript.srt',
          text: 'hello',
          film_style: 'none',
        }),
      );
      if (promptMd) fs.writeFileSync(path.join(sdir, 'prompt.md'), promptMd);
      return load(sdir);
    };

    // 1. Plain scene: zero showcase-fx or three mounts
    const plain = makeScene('scene-plain', 'Simple flat typography card.');
    const plainSkills = resolveAllSkills('claude', plain.directory, env, plain);
    expect(plainSkills[ShowcaseFxSkillName]).toBeUndefined();
    const plainRes = prepareResources(plain, plainSkills);
    expect(Object.keys(plainRes).some((k) => k.includes('showcase-fx'))).toBe(false);
    expect(Object.keys(plainRes).some((k) => k.includes('vendor/three'))).toBe(false);

    // 2. 2D showcase-fx scene: mounts vendor/showcase-fx only, zero Three.js mount
    const twoD = makeScene('scene-2d', 'Use terminal-typer from showcase-fx for CLI demo.');
    const twoDSkills = resolveAllSkills('claude', twoD.directory, env, twoD);
    expect(twoDSkills[ShowcaseFxSkillName]).toBe(path.join(proj, '.agents', 'skills'));
    const twoDRes = prepareResources(twoD, twoDSkills);
    expect(twoDRes['asset:vendor/showcase-fx/terminal-typer.js']).toMatch(/^[a-f0-9]{64}$/);
    expect(twoDRes['asset:vendor/showcase-fx/index.js']).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(twoDRes).some((k) => k.includes('vendor/three'))).toBe(false);
    const twoDPrompt = buildPrompt(twoD, twoDSkills);
    expect(twoDPrompt).toContain(path.join(proj, '.agents', 'skills', ShowcaseFxSkillName));
    expect(stagedSkills(twoDSkills, twoDPrompt).map((x) => x.name)).toContain(ShowcaseFxSkillName);

    // 3. 3D showcase-fx scene: mounts BOTH vendor/showcase-fx and shared vendor/three
    const threeD = makeScene('scene-3d', 'Render global flight routes with globe-arcs-3d.');
    const threeDSkills = resolveAllSkills('claude', threeD.directory, env, threeD);
    const threeDRes = prepareResources(threeD, threeDSkills);
    expect(threeDRes['asset:vendor/showcase-fx/globe-arcs-3d.js']).toMatch(/^[a-f0-9]{64}$/);
    expect(threeDRes['asset:vendor/three/three.module.js']).toMatch(/^[a-f0-9]{64}$/);

    // 4. layered-25d scene: resolves BOTH layered-25d and showcase-fx skills and mounts vendor/showcase-fx/layered-25d.js
    const layered = makeScene('scene-layered', 'Use layered-25d single-image parallax for opening hero.');
    const layeredSkills = resolveAllSkills('claude', layered.directory, env, layered);
    expect(layeredSkills[Layered25DSkillName]).toBe(path.join(proj, '.agents', 'skills'));
    expect(layeredSkills[ShowcaseFxSkillName]).toBe(path.join(proj, '.agents', 'skills'));
    const layeredRes = prepareResources(layered, layeredSkills);
    expect(layeredRes['asset:vendor/showcase-fx/layered-25d.js']).toMatch(/^[a-f0-9]{64}$/);
    const layeredPrompt = buildPrompt(layered, layeredSkills);
    expect(stagedSkills(layeredSkills, layeredPrompt).map((x) => x.name)).toContain(Layered25DSkillName);

    // Prompt fallback never leaks local paths
    expect(showcaseFxPrompt('')).toContain(ShowcaseFxSkillName);
    expect(showcaseFxPrompt('')).not.toContain('/tmp/');
    expect(layered25DPrompt('')).toContain(Layered25DSkillName);
    expect(layered25DPrompt('')).not.toContain('/tmp/');
  });

  it('computes even half-res preview dimensions and isolated preview paths', () => {
    expect(computePreviewDimensions(1920, 1080)).toEqual({ widthPx: 960, heightPx: 540 });
    expect(computePreviewDimensions(1080, 1920)).toEqual({ widthPx: 540, heightPx: 960 });
    expect(computePreviewDimensions(1080, 1440)).toEqual({ widthPx: 540, heightPx: 720 });
    expect(computePreviewDimensions(1922, 1082)).toEqual({ widthPx: 960, heightPx: 540 });
    expect(computePreviewDimensions(3, 5)).toEqual({ widthPx: 2, heightPx: 2 });

    const dir = tempDir();
    const s = { directory: dir, output: 'out.mp4' };
    const prev = previewOutputPath(s);
    const prod = outputPath({ ...s } as never);
    expect(prev).not.toBe(prod);
    expect(prev).toBe(path.join(dir, '.onset', 'preview', 'out.preview.mp4'));
  });
});
