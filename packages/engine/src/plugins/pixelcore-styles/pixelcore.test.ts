import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import * as determinism from '../../determinism';
import * as filmstyle from '../../filmstyle';
import '../../plugin';
import { load as loadScene, resolveAllSkills } from '../../scene';
import { verifySceneMotionEffects } from '../../scene/motion_prompt';
import { prepareResources } from '../../scene/resources';
import {
  CoreRuntimeFiles,
  catalog,
  checkBackgroundLightStability,
  checkPaletteFit,
  checkPixelcoreSceneQA,
  countDistinctColors,
  decodeDepthMap,
  detectPixelScale,
  entryStyle,
  find,
  LicenseName,
  PinnedCommit,
  PinnedStyleCount,
  PinnedVersion,
  pixelcoreSource,
  type RGBAImage,
  runtimeFilesFor,
  SourceID,
  UpstreamRepo,
  UpstreamVersion,
} from './index';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-pixelcore-'));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

function makeSolidImage(width: number, height: number, rgb: [number, number, number]): RGBAImage {
  const data = new Uint8Array(width * height * 4);
  for (let p = 0; p < data.length; p += 4) {
    data[p] = rgb[0];
    data[p + 1] = rgb[1];
    data[p + 2] = rgb[2];
    data[p + 3] = 255;
  }
  return { width, height, data };
}

function upscaleNearest(img: RGBAImage, k: number): RGBAImage {
  const w = img.width * k;
  const h = img.height * k;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const s = (y * img.width + x) * 4;
      for (let dy = 0; dy < k; dy++) {
        for (let dx = 0; dx < k; dx++) {
          const t = ((y * k + dy) * w + (x * k + dx)) * 4;
          data[t] = img.data[s];
          data[t + 1] = img.data[s + 1];
          data[t + 2] = img.data[s + 2];
          data[t + 3] = img.data[s + 3];
        }
      }
    }
  }
  return { width: w, height: h, data };
}

describe('pixelcore-styles catalog & packaging', () => {
  it('ships 2 offline MIT WebGL2 styles with valid contracts, motion effects, and zero three.js or audio duplication', () => {
    const list = catalog();
    expect(list.length).toBe(PinnedStyleCount);
    expect(list.map((s) => s.slug)).toEqual(['lit-diorama', 'pixel-stage']);

    for (const entry of list) {
      expect(entry.cn).not.toBe('');
      expect(entry.en).not.toBe('');
      expect(entry.summary).not.toBe('');
      expect(entry.uses.length).toBeGreaterThanOrEqual(2);
      expect(entry.taboos.length).toBeGreaterThanOrEqual(3);
      expect(entry.engine_contract).toMatchObject({ required: ['webgl2'], severity: 'error' });

      const hits = verifySceneMotionEffects(entry.motion_effects, undefined, entry.slug);
      expect(hits.length).toBe(entry.motion_effects.length);

      // 不引入重复 three.module.js，也不包含音频或 node_modules（electron-builder 会丢弃 node_modules）。
      const files = runtimeFilesFor(entry);
      expect(files.length).toBe(CoreRuntimeFiles.length + 1);
      for (const rel of files) {
        expect(rel).not.toContain('node_modules');
        expect(rel).not.toContain('three');
        expect(rel).not.toContain('audio');
      }
      expect(entryStyle(entry).shared_runtimes).toBeUndefined();
    }
  });

  it('passes check() offline and exposes valid posters for both styles', () => {
    expect(() => pixelcoreSource.check({})).not.toThrow();
    for (const entry of catalog()) {
      const poster = pixelcoreSource.poster({}, entry.slug);
      expect(fs.existsSync(poster), poster).toBe(true);
      expect(fs.statSync(poster).size).toBeGreaterThan(1024);
    }
  });

  it('registers in filmstyle catalog without colliding with any other source', () => {
    expect(filmstyle.sourceByID(SourceID)).toBeDefined();
    expect(filmstyle.sourceByID(SourceID)!.runtimeAssets).toEqual(['pixelcore']);
    expect(filmstyle.categories(SourceID)).toEqual(['动态像素光影']);

    const others = filmstyle
      .sources()
      .filter((s) => s.id() !== SourceID)
      .flatMap((s) => s.catalog());
    const otherCN = new Set(others.map((o) => o.cn));
    const otherSlugs = new Set(others.map((o) => o.slug));

    for (const entry of catalog()) {
      expect(otherCN.has(entry.cn), `中文名撞车：${entry.cn}`).toBe(false);
      expect(otherSlugs.has(entry.slug), `slug 撞车：${entry.slug}`).toBe(false);
      for (const query of [`${SourceID}/${entry.slug}`, entry.slug, entry.cn, entry.en]) {
        expect(filmstyle.styleKey(filmstyle.lookup(query)), query).toBe(`${SourceID}/${entry.slug}`);
      }
    }
  });
});

describe('pixelcore-styles install, runtimeAssets mounting, determinism & WebGL2 engine contract', () => {
  function setupProjectWithStyle(slug: 'lit-diorama' | 'pixel-stage') {
    const project = tempDir();
    fs.writeFileSync(path.join(project, 'onset.conf'), '');
    fs.writeFileSync(
      path.join(project, 'frame.md'),
      '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n',
    );
    const entry = find(slug)!;
    const res = filmstyle.install({
      projectDir: project,
      style: entryStyle(entry),
      now: new Date('2026-12-07T00:00:00Z'),
    });
    const sceneDir = path.join(project, 'scenes', 'scene-001');
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.writeFileSync(path.join(sceneDir, 'voice.srt'), '1\n00:00:00,000 --> 00:00:02,000\n像素光影测试\n');
    fs.writeFileSync(
      path.join(sceneDir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 2,
        output: 'out.mp4',
        transcript: 'voice.srt',
        text: '像素光影测试',
      }),
    );
    const s = loadScene(sceneDir);
    const resolved = resolveAllSkills('claude', sceneDir, {}, s);
    const mounted = prepareResources(s, resolved);
    return { project, sceneDir, entry, res, mounted };
  }

  for (const slug of ['lit-diorama', 'pixel-stage'] as const) {
    it(`installs ${slug} offline and passes determinism scan + WebGL2 hard engine contract`, () => {
      const { project, sceneDir, entry, res, mounted } = setupProjectWithStyle(slug);
      expect(res.unchanged).toBe(false);
      expect(res.manifest).toMatchObject({ source: SourceID, slug, version: PinnedVersion });

      const styleDir = filmstyle.skillDir(project);
      expect(fs.readFileSync(path.join(styleDir, 'ATTRIBUTION.md'), 'utf8')).toContain(PinnedCommit);
      expect(fs.readFileSync(path.join(styleDir, 'LICENSE'), 'utf8')).toContain('MIT License');
      const styleJSON = JSON.parse(fs.readFileSync(path.join(styleDir, 'style.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(styleJSON.license).toBe(LicenseName);
      expect(styleJSON.upstream).toBe(UpstreamRepo);
      expect(styleJSON.upstream_version).toBe(UpstreamVersion);
      expect(styleJSON.shared_runtimes).toBeUndefined();

      expect(fs.existsSync(path.join(sceneDir, 'pixelcore', 'pixelcore-engine.js'))).toBe(true);
      expect(fs.existsSync(path.join(sceneDir, 'pixelcore', 'onset-pixelcore.js'))).toBe(true);
      expect(fs.existsSync(path.join(sceneDir, 'pixelcore', entry.template))).toBe(true);
      expect(mounted['asset:pixelcore/pixelcore-engine.js']).toMatch(/^[a-f0-9]{64}$/);
      expect(mounted['asset:pixelcore/onset-pixelcore.js']).toMatch(/^[a-f0-9]{64}$/);

      const html = fs
        .readFileSync(path.join(sceneDir, 'pixelcore', entry.template), 'utf8')
        .replaceAll('__W__', '1920')
        .replaceAll('__H__', '1080')
        .replaceAll('__DUR__', '4');
      fs.writeFileSync(path.join(sceneDir, 'index.html'), html);
      expect(html).not.toMatch(/https?:\/\//);

      const scan = determinism.scan(sceneDir);
      expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
      expect(scan.findings).toEqual([]);
      expect(scan.files).toContain('pixelcore/pixelcore-engine.js');
      expect(scan.files).toContain('pixelcore/onset-pixelcore.js');
      expect(scan.skipped ?? []).toEqual([]);

      const contract = determinism.checkEngineContract(sceneDir, { files: scan.files });
      expect(contract.ok, JSON.stringify(contract.errors)).toBe(true);
      expect(contract.errors).toEqual([]);
      expect(contract.warnings).toEqual([]);
      expect(contract.style_key).toBe(`${SourceID}/${slug}`);

      const second = filmstyle.install({ projectDir: project, style: entryStyle(entry) });
      expect(second.unchanged).toBe(true);
    });
  }

  it('loads runtime, steps seeded simulation deterministically across out-of-order seeks, and passes QA checks', async () => {
    const { sceneDir, entry } = setupProjectWithStyle('lit-diorama');
    const engineURL = pathToFileURL(path.join(sceneDir, 'pixelcore', 'pixelcore-engine.js')).href;
    const adapterURL = pathToFileURL(path.join(sceneDir, 'pixelcore', 'onset-pixelcore.js')).href;

    const adapter = (await import(adapterURL)) as {
      computePixelResolution: (
        w: number,
        h: number,
        opts?: Record<string, unknown>,
      ) => { width: number; height: number; scale: number };
    };
    expect(adapter.computePixelResolution(1920, 1080)).toEqual({ width: 480, height: 270, scale: 4 });
    expect(adapter.computePixelResolution(1080, 1920)).toEqual({ width: 270, height: 480, scale: 4 });
    expect(adapter.computePixelResolution(1080, 1440)).toEqual({ width: 270, height: 360, scale: 4 });

    const html = fs.readFileSync(path.join(sceneDir, 'pixelcore', entry.template), 'utf8');
    const scriptMatch = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    const tmpMod = path.join(tempDir(), 'template-diorama-run.mjs');
    fs.writeFileSync(
      tmpMod,
      scriptMatch![1]!
        .replaceAll('pixelcore/pixelcore-engine.js', engineURL)
        .replaceAll('pixelcore/onset-pixelcore.js', adapterURL),
    );

    const listeners = new Map<string, (ev: { detail?: { time?: number } }) => void>();
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevDocument = (globalThis as Record<string, unknown>).document;
    try {
      (globalThis as Record<string, unknown>).window = {
        ONSET_SCENE: { width: 1920, height: 1080, duration: 4, fps: 30 },
        addEventListener(type: string, fn: (ev: { detail?: { time?: number } }) => void) {
          listeners.set(type, fn);
        },
      };
      (globalThis as Record<string, unknown>).document = {
        getElementById: () => ({ width: 1920, height: 1080, style: {}, getContext: () => null }),
        createElement: () => ({ width: 0, height: 0, getContext: () => null }),
      };

      await import(pathToFileURL(tmpMod).href);

      const win = (globalThis as Record<string, unknown>).window as {
        __onsetPixelcore: {
          backend: string;
          width: number;
          height: number;
          palette: () => number[] | null;
          layers: () => Array<{ name: string; z: number; parallax: number }>;
          capture: (view?: string) => RGBAImage;
          seek: (t: number) => { camera: { x: number; y: number } };
        };
        __hf?: { buildReady?: { pixelcore?: Promise<boolean> } };
      };
      expect(await win.__hf?.buildReady?.pixelcore).toBe(true);
      const stage = win.__onsetPixelcore;
      expect(stage.backend).toBe('canvas2d-fallback');
      expect(stage.width).toBe(480);
      expect(stage.height).toBe(270);

      const seekHandler = listeners.get('hf-seek')!;
      expect(typeof seekHandler).toBe('function');

      const f0a = stage.capture('final');
      const d0 = stage.capture('depth');
      seekHandler({ detail: { time: 2.0 } });
      const f2a = stage.capture('final');
      const d2 = stage.capture('depth');
      seekHandler({ detail: { time: 0.0 } });
      const f0b = stage.capture('final');
      seekHandler({ detail: { time: 2.0 } });
      const f2b = stage.capture('final');

      // 乱序 seek 后第 0 帧与 t=2.0 帧逐字节完全一致。
      expect(Buffer.from(f0a.data).equals(Buffer.from(f0b.data))).toBe(true);
      expect(Buffer.from(f2a.data).equals(Buffer.from(f2b.data))).toBe(true);
      expect(Buffer.from(f0a.data).equals(Buffer.from(f2a.data))).toBe(false);

      // 将渲染出的帧直接喂入移植自 look.mjs / rigid.mjs 的 QA 检查。
      const pal = stage.palette()!;
      expect(pal.length).toBeGreaterThan(8);
      expect(pal.length).toBeLessThanOrEqual(256);

      const cam0 = stage.seek(0).camera;
      const cam2 = stage.seek(2.0).camera;
      const qa = checkPixelcoreSceneQA({
        frame: f0a,
        palette: { palette: pal, maxColors: 256, maxOffPalettePct: 0.5, maxIsolatedPct: 2.5 },
        stability: {
          frameA: f0a,
          frameB: f2a,
          depthA: d0,
          depthB: d2,
          camA: cam0,
          camB: cam2,
          layers: stage.layers(),
        },
      });
      expect(qa.palette.ok, JSON.stringify(qa.palette.findings)).toBe(true);
      expect(qa.palette.offPalettePct).toBe(0);
      expect(qa.stability?.hasBackground).toBe(true);
      expect(qa.stability?.pass, JSON.stringify(qa.stability?.findings)).toBe(true);
      expect(qa.ok).toBe(true);
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });
});

describe('pixelcore QA helpers (ported from look.mjs & rigid.mjs)', () => {
  it('detects integer pixel upscale, verifies palette quantization, and flags off-palette / speckle / overflow', () => {
    const pal = [0x141726, 0x353d56, 0x8f593c, 0xffb84d];
    const native = makeSolidImage(32, 32, [0x14, 0x17, 0x26]);
    // 写入奇数起点色块，确保 native 自身处于 1× 原生分辨率而非 2× 放大
    for (let y = 5; y < 16; y++) {
      for (let x = 5; x < 16; x++) {
        const p = (y * 32 + x) * 4;
        native.data[p] = 0x8f;
        native.data[p + 1] = 0x59;
        native.data[p + 2] = 0x3c;
      }
    }
    const up3x = upscaleNearest(native, 3);
    expect(detectPixelScale(up3x)).toBe(3);
    expect(countDistinctColors(up3x)).toBe(2);

    const good = checkPaletteFit(up3x, { palette: pal });
    expect(good.ok).toBe(true);
    expect(good.pixelScale).toBe(3);
    expect(good.nativeWidth).toBe(32);
    expect(good.distinctColors).toBe(2);
    expect(good.offPalettePct).toBe(0);

    // 注入色板外颜色泄漏 -> 命中 offPalettePct 告警
    const leaky = { width: native.width, height: native.height, data: new Uint8Array(native.data) };
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const p = (y * 32 + x) * 4;
        leaky.data[p] = 0x00;
        leaky.data[p + 1] = 0xff;
        leaky.data[p + 2] = 0x00;
      }
    }
    const leakRes = checkPaletteFit(leaky, { palette: pal, paletteTolerance: 2, maxOffPalettePct: 0.5 });
    expect(leakRes.ok).toBe(false);
    expect(leakRes.offPalettePct).toBeGreaterThan(5);
    expect(leakRes.maxChannelError).toBeGreaterThan(100);

    // 注入 >256 种颜色 -> 超过色板上限
    const rainbow = makeSolidImage(32, 32, [0, 0, 0]);
    for (let i = 0; i < 300; i++) {
      const p = i * 4;
      rainbow.data[p] = i & 255;
      rainbow.data[p + 1] = (i >> 8) & 255;
      rainbow.data[p + 2] = (i * 13) & 255;
    }
    const overflow = checkPaletteFit(rainbow, { maxColors: 256 });
    expect(overflow.ok).toBe(false);
    expect(overflow.distinctColors).toBeGreaterThan(256);

    // 棋盘格孤立单像素 -> 命中 isolatedPct > 2.5%
    const checker = makeSolidImage(32, 32, [0x14, 0x17, 0x26]);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        if ((x + y) % 2 === 0) {
          const p = (y * 32 + x) * 4;
          checker.data[p] = 0xff;
          checker.data[p + 1] = 0xb8;
          checker.data[p + 2] = 0x4d;
        }
      }
    }
    const speckle = checkPaletteFit(checker, { palette: pal });
    expect(speckle.ok).toBe(false);
    expect(speckle.isolatedPct).toBe(100);
  });

  it('passes rigid parallax background, catches screen-anchored light boil, attributes bloom/scene, and handles NO BACKGROUND', () => {
    const W = 64;
    const H = 32;
    const layers = [
      { name: 'bg2', z: 0.8, parallax: 0.5 },
      { name: 'surface', z: 0.42, parallax: 1.0 },
    ];
    const zBg = new Float32Array(W * H).fill(0.8);

    // 构造可配准的远景纹理（按图层坐标刚性平移 4px，对应 cam +8 × parallax 0.5）
    const makeBgFrame = (shiftX: number, screenGlow = false): RGBAImage => {
      const data = new Uint8Array(W * H * 4);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const lx = x + shiftX;
          const stripe = (Math.floor(lx / 8) + Math.floor(y / 8)) % 2 === 0;
          let r = stripe ? 40 : 72;
          let g = stripe ? 52 : 88;
          const b = stripe ? 80 : 120;
          // 若开启 screenGlow，则在固定屏幕坐标叠加光晕（相机移动后在图层坐标系中会“沸腾重算”）
          if (screenGlow && x >= 16 && x < 48 && y >= 8 && y < 24) {
            r = Math.min(255, r + 90);
            g = Math.min(255, g + 60);
          }
          const p = (y * W + x) * 4;
          data[p] = r;
          data[p + 1] = g;
          data[p + 2] = b;
          data[p + 3] = 255;
        }
      }
      return { width: W, height: H, data };
    };

    const rigidA = makeBgFrame(0, false);
    const rigidB = makeBgFrame(4, false);
    const passRes = checkBackgroundLightStability({
      frameA: rigidA,
      frameB: rigidB,
      depthA: zBg,
      depthB: zBg,
      camA: { x: 0, y: 0 },
      camB: { x: 8, y: 0 },
      layers,
    });
    expect(passRes.pass).toBe(true);
    expect(passRes.hasBackground).toBe(true);
    expect(passRes.worstLightPct).toBe(0);

    // 屏幕锚定光晕 -> 背景光照非刚性重算，必须 FAIL
    const boilA = makeBgFrame(0, true);
    const boilB = makeBgFrame(4, true);
    const failRes = checkBackgroundLightStability({
      frameA: boilA,
      frameB: boilB,
      depthA: zBg,
      depthB: zBg,
      camA: { x: 0, y: 0 },
      camB: { x: 8, y: 0 },
      layers,
    });
    expect(failRes.pass).toBe(false);
    expect(failRes.worstLightPct).toBeGreaterThan(5);

    // 若同一变化在关闭 bloom 后消失（且总变化 ≤ maxTotalPct），归因为 bloom 而非 light
    const smallBloomA = makeBgFrame(0, false);
    const smallBloomB = makeBgFrame(4, false);
    for (let y = 10; y < 14; y++) {
      for (let x = 20; x < 24; x++) {
        smallBloomB.data[(y * W + x) * 4] += 40;
      }
    }
    const bloomRes = checkBackgroundLightStability({
      frameA: smallBloomA,
      frameB: smallBloomB,
      noBloomA: rigidA,
      noBloomB: rigidB,
      depthA: zBg,
      depthB: zBg,
      camA: { x: 0, y: 0 },
      camB: { x: 8, y: 0 },
      layers,
    });
    expect(bloomRes.pass).toBe(true);
    expect(bloomRes.worstLightPct).toBe(0);
    expect(bloomRes.layers[0]!.bloomPct).toBeGreaterThan(0);

    // 纯前景（无背景层像素）-> NO BACKGROUND（pass: null）
    const zPlayOnly = new Float32Array(W * H).fill(0.42);
    const noBg = checkBackgroundLightStability({
      frameA: rigidA,
      frameB: rigidB,
      depthA: zPlayOnly,
      depthB: zPlayOnly,
      camA: { x: 0, y: 0 },
      camB: { x: 8, y: 0 },
      layers,
    });
    expect(noBg.pass).toBeNull();
    expect(noBg.hasBackground).toBe(false);
    expect(noBg.noBackgroundReason).toBeTruthy();

    // 深度图解码兼容灰度 (1 - z) 与洋红空像素 (z = 1)
    const depthImg = makeSolidImage(2, 1, [51, 51, 51]); // 1 - 51/255 = 0.8
    depthImg.data[4] = 200;
    depthImg.data[5] = 0;
    depthImg.data[6] = 200;
    const decoded = decodeDepthMap(depthImg);
    expect(decoded[0]).toBeCloseTo(0.8, 3);
    expect(decoded[1]).toBe(1);
  });
});
