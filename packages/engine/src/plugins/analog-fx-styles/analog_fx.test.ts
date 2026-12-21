import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../../assets';
import * as determinism from '../../determinism';
import * as filmstyle from '../../filmstyle';
import '../../plugin';
import { load as loadScene, resolveAllSkills } from '../../scene';
import { verifySceneMotionEffects } from '../../scene/motion_prompt';
import { prepareResources } from '../../scene/resources';
import {
  ANALOG_FILTER_IDS,
  analogFxSource,
  catalog,
  entryStyle,
  find,
  formatAnalogFilterChain,
  getAnalogFilter,
  LicenseName,
  listAnalogFilters,
  loadAnalogFilterCatalog,
  PinnedStyleCount,
  PinnedVersion,
  parseAnalogFilterChain,
  pluginAssetsDir,
  renderSkillMD,
  SourceID,
} from './index';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-analog-fx-'));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  const visit = (cur: string) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  visit(dir);
  return out;
}

describe('analog-fx-styles catalog, filters.json schema & packaging invariants', () => {
  it('ships 4 composite styles with unique names, valid contracts/motion_effects, real JPEG posters, and single three.module.js', () => {
    const list = catalog();
    expect(list.length).toBe(PinnedStyleCount);
    expect(list.map((s) => s.slug)).toEqual([
      'retro-vhs-tape',
      'cyber-crt-terminal',
      'cinema-film-narrative',
      'glitch-wipe-opener',
    ]);

    expect(() => analogFxSource.check({})).not.toThrow();
    expect(filmstyle.sourceByID(SourceID)).toBeDefined();
    expect(filmstyle.categories(SourceID)).toEqual(['模拟胶片与故障']);

    const others = filmstyle
      .sources()
      .filter((s) => s.id() !== SourceID)
      .flatMap((s) => s.catalog());
    const otherCN = new Set(others.map((o) => o.cn));
    const otherEN = new Set(others.map((o) => o.en.toLowerCase()));
    const otherSlugs = new Set(others.map((o) => o.slug));

    for (const entry of list) {
      expect(otherCN.has(entry.cn), `中文名撞车：${entry.cn}`).toBe(false);
      expect(otherEN.has(entry.en.toLowerCase()), `英文名撞车：${entry.en}`).toBe(false);
      expect(otherSlugs.has(entry.slug), `slug 撞车：${entry.slug}`).toBe(false);
      expect(entry.engine_contract).toMatchObject({ required: ['webgl2'], severity: 'error' });
      expect(verifySceneMotionEffects(entry.motion_effects, undefined, entry.slug)).toHaveLength(
        entry.motion_effects.length,
      );
      expect(parseAnalogFilterChain(entry.filter_chain).passes.length).toBeGreaterThanOrEqual(2);
      expect(renderSkillMD(entry).split('\n').length).toBeLessThan(200);

      for (const query of [`${SourceID}/${entry.slug}`, entry.slug, entry.cn, entry.en]) {
        expect(filmstyle.styleKey(filmstyle.lookup(query)), query).toBe(`${SourceID}/${entry.slug}`);
      }

      const poster = analogFxSource.poster({}, entry.slug);
      const buf = fs.readFileSync(poster);
      expect(buf.length).toBeGreaterThan(5 * 1024);
      expect(buf[0]).toBe(0xff);
      expect(buf[1]).toBe(0xd8);
      expect(buf[2]).toBe(0xff);
    }

    // 确认单份 three.module.js 不变量，且 analog-fx-styles 不携带 Three.js 或外链。
    const assetsDir = path.join(assetsBase(), 'assets');
    const allAssets = walkFiles(assetsDir).map((f) => path.relative(assetsDir, f).replace(/\\/g, '/'));
    expect(allAssets.filter((rel) => path.basename(rel) === 'three.module.js')).toEqual([
      'runtime/three/three.module.js',
    ]);
    for (const file of walkFiles(path.join(pluginAssetsDir(), 'analog-fx'))) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, file).not.toMatch(/https?:\/\//);
      expect(content, file).not.toContain('Math.random');
    }
  });

  it('validates machine-readable filters.json schema with all 8 physical filters and 4 presets', () => {
    const doc = loadAnalogFilterCatalog();
    expect(doc.schema_version).toBe(1);
    expect(doc.license).toBe(LicenseName);
    expect(doc.filters.map((f) => f.id)).toEqual([...ANALOG_FILTER_IDS]);
    expect(listAnalogFilters().length).toBe(8);

    for (const id of ANALOG_FILTER_IDS) {
      const f = getAnalogFilter(id);
      expect(f, id).toBeDefined();
      expect(f!.cn.length).toBeGreaterThan(0);
      expect(f!.en.length).toBeGreaterThan(0);
      expect(f!.summary.length).toBeGreaterThan(0);
      const paramEntries = Object.entries(f!.params);
      expect(paramEntries.length).toBeGreaterThanOrEqual(3);
      for (const [k, spec] of paramEntries) {
        expect(spec.type, `${id}.${k}`).toBe('number');
        expect(spec.min, `${id}.${k}`).toBeLessThanOrEqual(spec.default);
        expect(spec.default, `${id}.${k}`).toBeLessThanOrEqual(spec.max);
        expect(spec.step, `${id}.${k}`).toBeGreaterThan(0);
        expect(spec.description.length, `${id}.${k}`).toBeGreaterThan(0);
      }
    }

    expect(Object.keys(doc.presets).sort()).toEqual([
      'cinema-film-narrative',
      'cyber-crt-terminal',
      'glitch-wipe-opener',
      'retro-vhs-tape',
    ]);
    for (const [presetId, chain] of Object.entries(doc.presets)) {
      expect(parseAnalogFilterChain(presetId)).toEqual(parseAnalogFilterChain(chain));
    }
  });
});

describe('analog-fx declarative filter-chain DSL & GLSL static checks', () => {
  it('parses, validates boundaries, formats round-trip, and stays bit-identical with browser dsl.js', async () => {
    const sample = 'vhs-tape+crt-tube?vhs-tape.track=0.6&crt-tube.scanline=0.4';
    const parsed = parseAnalogFilterChain(sample);
    expect(parsed.passes.map((p) => p.id)).toEqual(['vhs-tape', 'crt-tube']);
    expect(parsed.passes[0]!.params).toMatchObject({ track: 0.6, chroma: 0.45, jitter: 0.25, wear: 0.3 });
    expect(parsed.passes[1]!.params).toMatchObject({ scanline: 0.4, curvature: 0.22, mask: 0.32, vignette: 0.35 });

    const roundTrip = formatAnalogFilterChain(parsed.passes);
    expect(parseAnalogFilterChain(roundTrip).passes).toEqual(parsed.passes);

    // 唯一参数简写可自动归属，重名参数（tint 同时属于 scan-synth 与 anamorphic-bloom）必须报错提示歧义
    expect(parseAnalogFilterChain('vhs-tape+crt-tube?track=0.75').passes[0]!.params.track).toBe(0.75);
    expect(() => parseAnalogFilterChain('scan-synth+anamorphic-bloom?tint=0.2')).toThrow('歧义');

    // 越界、原型链属性与语法错误校验
    expect(() => parseAnalogFilterChain('')).toThrow('不能为空');
    expect(() => parseAnalogFilterChain('unknown-fx')).toThrow('未知模拟滤镜');
    expect(() => parseAnalogFilterChain('constructor')).toThrow('未知模拟滤镜');
    expect(() => parseAnalogFilterChain('vhs-tape+vhs-tape')).toThrow('重复声明');
    expect(() => parseAnalogFilterChain('vhs-tape?crt-tube.scanline=0.5')).toThrow('未在滤镜链中');
    expect(() => parseAnalogFilterChain('vhs-tape?vhs-tape.nope=0.5')).toThrow('不支持参数');
    expect(() => parseAnalogFilterChain('vhs-tape?vhs-tape.constructor=1')).toThrow('不支持参数');
    expect(() => parseAnalogFilterChain('vhs-tape?vhs-tape.toString=1')).toThrow('不支持参数');
    expect(() => parseAnalogFilterChain('vhs-tape?vhs-tape.track=abc')).toThrow('有效数字');
    expect(() => parseAnalogFilterChain('vhs-tape?vhs-tape.track=1.5')).toThrow('超出范围');

    // 接近默认值的高精度覆盖值必须完整往返，重复格式化幂等
    const fineDsl = 'vhs-tape?vhs-tape.wear=0.30004';
    const fineParsed = parseAnalogFilterChain(fineDsl);
    expect(fineParsed.passes[0]!.params.wear).toBe(0.30004);
    const fineFormatted = formatAnalogFilterChain(fineParsed.passes);
    expect(fineFormatted).toBe(fineDsl);
    expect(formatAnalogFilterChain(parseAnalogFilterChain(fineFormatted).passes)).toBe(fineFormatted);

    // 非严格模式支持安全钳制
    const clamped = parseAnalogFilterChain('vhs-tape?vhs-tape.track=1.8', { strict: false, clamp: true });
    expect(clamped.passes[0]!.params.track).toBe(1.0);

    // 浏览器侧 analog-fx/dsl.js 与引擎侧 TS 解析结果逐字段一致
    const browserDslUrl = pathToFileURL(path.join(pluginAssetsDir(), 'analog-fx', 'dsl.js')).href;
    const browserDsl = (await import(browserDslUrl)) as {
      parseFilterChain: (
        s: string,
        opts?: Record<string, unknown>,
      ) => { passes: Array<{ id: string; params: Record<string, number> }> };
      formatFilterChain: (passes: unknown[]) => string;
      ANALOG_FILTER_IDS: string[];
    };
    expect(browserDsl.ANALOG_FILTER_IDS).toEqual([...ANALOG_FILTER_IDS]);
    expect(browserDsl.parseFilterChain(sample).passes).toEqual(parsed.passes);
    expect(browserDsl.formatFilterChain(parsed.passes)).toBe(roundTrip);
    expect(() => browserDsl.parseFilterChain('vhs-tape?vhs-tape.constructor=1')).toThrow('不支持参数');
    expect(() => browserDsl.parseFilterChain('vhs-tape?vhs-tape.toString=1')).toThrow('不支持参数');
    expect(() => browserDsl.parseFilterChain('vhs-tape?vhs-tape.nope=0.5')).toThrow('不支持参数');
    expect(browserDsl.formatFilterChain(browserDsl.parseFilterChain(fineDsl).passes)).toBe(fineDsl);
  });

  it('passes static GLSL checker with 0 errors across all 8 WebGL2 analog shaders + vertex/passthrough', () => {
    const fxDir = path.join(pluginAssetsDir(), 'analog-fx');
    const report = determinism.checkSceneGlsl(fxDir, {
      files: ['shaders.js', 'engine.js', 'dsl.js', 'fallback2d.js'],
    });
    expect(report.ok, JSON.stringify(report.errors)).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.shaders_checked).toBeGreaterThanOrEqual(10);
  });
});

describe('analog-fx-styles install, engine contract & 16:9 / 9:16 headless deterministic smoke', () => {
  it.each(['retro-vhs-tape', 'cyber-crt-terminal', 'cinema-film-narrative', 'glitch-wipe-opener'] as const)(
    'installs %s, mounts runtimeAssets, and passes determinism.scan + webgl2 engine contract',
    (slug) => {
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
        now: new Date('2026-12-21T00:00:00Z'),
      });
      expect(res.unchanged).toBe(false);
      expect(res.manifest).toMatchObject({ source: SourceID, slug, version: PinnedVersion });

      const sceneDir = path.join(project, 'scenes', 'scene-001');
      fs.mkdirSync(sceneDir, { recursive: true });
      fs.writeFileSync(path.join(sceneDir, 'voice.srt'), '1\n00:00:00,000 --> 00:00:03,000\n离线模拟信号链测试\n');
      fs.writeFileSync(
        path.join(sceneDir, 'scene.json'),
        JSON.stringify({
          id: 'scene-001',
          duration_seconds: 3,
          output: 'out.mp4',
          transcript: 'voice.srt',
          text: '离线模拟信号链测试',
        }),
      );
      const s = loadScene(sceneDir);
      const resolved = resolveAllSkills('claude', sceneDir, {}, s);
      const mounted = prepareResources(s, resolved);
      expect(mounted['asset:analog-fx/engine.js']).toMatch(/^[a-f0-9]{64}$/);
      expect(mounted['asset:analog-fx/filters.json']).toMatch(/^[a-f0-9]{64}$/);
      expect(fs.existsSync(path.join(sceneDir, 'vendor', 'three'))).toBe(false);

      const html = fs
        .readFileSync(path.join(sceneDir, 'analog-fx', entry.template), 'utf8')
        .replaceAll('__W__', '1920')
        .replaceAll('__H__', '1080')
        .replaceAll('__DUR__', '3');
      fs.writeFileSync(path.join(sceneDir, 'index.html'), html);

      const scan = determinism.scan(sceneDir);
      expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
      expect(scan.findings).toEqual([]);

      const contract = determinism.checkEngineContract(sceneDir, { files: scan.files });
      expect(contract.ok, JSON.stringify(contract.errors)).toBe(true);
      expect(contract.style_key).toBe(`${SourceID}/${slug}`);

      const second = filmstyle.install({ projectDir: project, style: entryStyle(entry) });
      expect(second.unchanged).toBe(true);
    },
  );

  it('runs deterministic headless smoke on both 16:9 and 9:16 frames with exact dims, frame.md safe_area, full fallback params & WebGL2 recovery', async () => {
    const engineUrl = pathToFileURL(path.join(pluginAssetsDir(), 'analog-fx', 'engine.js')).href;
    const { createAnalogPipeline, computeAnalogLayout } = (await import(engineUrl)) as {
      computeAnalogLayout: (
        w: number,
        h: number,
        opts?: Record<string, unknown>,
      ) => { width: number; height: number; portrait: boolean; safe: { x: number; y: number; w: number; h: number } };
      createAnalogPipeline: (
        canvas: Record<string, unknown>,
        opts: { chain: string; seed: number; forceFallback?: boolean },
      ) => {
        backend: string;
        canvas: Record<string, unknown>;
        width: number;
        height: number;
        render: (
          t: number,
          opts?: { rgbaInput?: Uint8ClampedArray; dslOverride?: string },
        ) => { backend: string; width: number; height: number; rgba: Uint8ClampedArray };
      };
    };

    // frame.md 安全区（ONSET_SCENE.safe_area / SceneKit.safeRect）为唯一事实来源
    const g = globalThis as Record<string, unknown>;
    const prevScene = g.ONSET_SCENE;
    const prevKit = g.SceneKit;
    try {
      g.ONSET_SCENE = {
        safe_area: { main_content: { left_px: 300, right_px: 80, top_px: 120, bottom_px: 200 } },
      };
      delete g.SceneKit;
      const fromOnsetScene = computeAnalogLayout(1080, 1920);
      expect(fromOnsetScene.portrait).toBe(true);
      expect(fromOnsetScene.safe).toEqual({ x: 300, y: 120, w: 700, h: 1600 });

      g.SceneKit = { safeRect: () => ({ left: 160, top: 90, width: 1600, height: 820 }) };
      const fromSceneKit = computeAnalogLayout(1920, 1080);
      expect(fromSceneKit.portrait).toBe(false);
      expect(fromSceneKit.safe).toEqual({ x: 160, y: 90, w: 1600, h: 820 });
    } finally {
      if (prevScene === undefined) delete g.ONSET_SCENE;
      else g.ONSET_SCENE = prevScene;
      if (prevKit === undefined) delete g.SceneKit;
      else g.SceneKit = prevKit;
    }

    // 显式 safeRect 与无安全区时的整画幅默认行为
    expect(computeAnalogLayout(64, 36).safe).toEqual({ x: 0, y: 0, w: 64, h: 36 });
    expect(
      computeAnalogLayout(1080, 1920, { safeRect: { left: 100, top: 50, width: 880, height: 1500 } }).safe,
    ).toEqual({ x: 100, y: 50, w: 880, h: 1500 });

    const makeGradient = (w: number, h: number) => {
      const buf = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          buf[i] = Math.round((x / w) * 240);
          buf[i + 1] = Math.round((y / h) * 220);
          buf[i + 2] = 160;
          buf[i + 3] = 255;
        }
      }
      return buf;
    };

    const allEightChain = ANALOG_FILTER_IDS.join('+');
    for (const [label, w, h] of [
      ['16:9-small', 64, 36],
      ['9:16-small', 36, 64],
      ['16:9-med', 128, 72],
      ['9:16-med', 72, 128],
    ] as const) {
      const input = makeGradient(w, h);
      const pipe = createAnalogPipeline(
        { width: w, height: h },
        { chain: allEightChain, seed: 4242, forceFallback: true },
      );
      expect(pipe.backend).toBe('canvas2d');
      expect(pipe.width, `${label} width`).toBe(w);
      expect(pipe.height, `${label} height`).toBe(h);

      const res0 = pipe.render(0, { rgbaInput: input });
      expect(res0.width, `${label} res width`).toBe(w);
      expect(res0.height, `${label} res height`).toBe(h);
      expect(res0.rgba.length, `${label} rgba byte length`).toBe(w * h * 4);

      const f0 = res0.rgba;
      const fMid = pipe.render(1.35, { rgbaInput: input }).rgba;
      expect(pipe.render(0, { rgbaInput: input }).rgba, `${label} seek(0) bit-identical`).toEqual(f0);
      expect(pipe.render(1.35, { rgbaInput: input }).rgba, `${label} seek(1.35) bit-identical`).toEqual(fMid);
      expect(fMid, `${label} time progression changes output`).not.toEqual(f0);

      // 长度不匹配的 RGBA 缓冲必须立刻报错
      expect(() => pipe.render(0, { rgbaInput: new Uint8ClampedArray(16) })).toThrow('长度不匹配');
    }

    // Canvas 2D 回退必须真实响应所有公开参数（含 curvature / distortion / halation / phase）
    const patchW = 48;
    const patchH = 36;
    const brightInput = makeGradient(patchW, patchH);
    for (let y = 12; y < 24; y++) {
      for (let x = 16; x < 32; x++) {
        const i = (y * patchW + x) * 4;
        brightInput[i] = 250;
        brightInput[i + 1] = 240;
        brightInput[i + 2] = 230;
      }
    }
    const evalChain = (chain: string, t = 0.8) =>
      createAnalogPipeline({ width: patchW, height: patchH }, { chain, seed: 77, forceFallback: true }).render(t, {
        rgbaInput: brightInput,
      }).rgba;

    expect(evalChain('crt-tube?scanline=0&mask=0&vignette=0&curvature=0')).not.toEqual(
      evalChain('crt-tube?scanline=0&mask=0&vignette=0&curvature=0.9'),
    );
    expect(evalChain('chroma-lens?aberration=0&falloff=0&distortion=0')).not.toEqual(
      evalChain('chroma-lens?aberration=0&falloff=0&distortion=0.45'),
    );
    expect(evalChain('film-grain?amount=0&warmth=0&halation=0')).not.toEqual(
      evalChain('film-grain?amount=0&warmth=0&halation=1'),
    );
    expect(evalChain('scan-synth?displacement=0&tint=0&phase=0', 1.2)).not.toEqual(
      evalChain('scan-synth?displacement=0&tint=0&phase=0.9', 1.2),
    );

    // glitch-wipe-opener 模板在完成后保持 progress=1（不使用取余循环重复触发撕裂）
    const openerHtml = fs.readFileSync(
      path.join(pluginAssetsDir(), 'analog-fx', 'template-glitch-wipe-opener.html'),
      'utf8',
    );
    expect(openerHtml).not.toContain('t % Math.min');
    expect(openerHtml).toContain('t / Math.min(DUR, 1.6)');

    // WebGL2 着色器编译失败后：无父节点替换画布时明确抛错；有 DOM 父节点时替换画布并写入 2D 像素
    const brokenGl = {
      createBuffer: () => ({}),
      bindBuffer: () => {},
      bufferData: () => {},
      createTexture: () => ({}),
      bindTexture: () => {},
      texParameteri: () => {},
      texImage2D: () => {},
      createFramebuffer: () => ({}),
      bindFramebuffer: () => {},
      framebufferTexture2D: () => {},
      createShader: () => ({}),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => false,
      getShaderInfoLog: () => 'forced compile failure',
      deleteShader: () => {},
      deleteBuffer: () => {},
      deleteTexture: () => {},
      deleteFramebuffer: () => {},
      deleteProgram: () => {},
      ARRAY_BUFFER: 1,
      STATIC_DRAW: 2,
      TEXTURE_2D: 3,
      TEXTURE_MIN_FILTER: 4,
      TEXTURE_MAG_FILTER: 5,
      TEXTURE_WRAP_S: 6,
      TEXTURE_WRAP_T: 7,
      LINEAR: 8,
      CLAMP_TO_EDGE: 9,
      REPEAT: 10,
      RGBA: 11,
      UNSIGNED_BYTE: 12,
      FRAMEBUFFER: 13,
      COLOR_ATTACHMENT0: 14,
      VERTEX_SHADER: 15,
      COMPILE_STATUS: 16,
    };
    const unrecoverableCanvas = {
      width: 32,
      height: 18,
      getContext: (kind: string) => (kind === 'webgl2' ? brokenGl : null),
    };
    expect(() => createAnalogPipeline(unrecoverableCanvas, { chain: 'vhs-tape', seed: 1 })).toThrow(
      '无法替换输出画布恢复 Canvas 2D',
    );

    let putCalls = 0;
    let replacedWith: Record<string, unknown> | null = null;
    const prevDoc = g.document;
    try {
      g.document = {
        createElement: () => ({
          width: 0,
          height: 0,
          id: '',
          className: '',
          style: { cssText: '' },
          getContext: (kind: string) =>
            kind === '2d'
              ? {
                  save: () => {},
                  restore: () => {},
                  setTransform: () => {},
                  clearRect: () => {},
                  getImageData: () => ({ data: new Uint8ClampedArray(32 * 18 * 4) }),
                  createImageData: (cw: number, ch: number) => ({ data: new Uint8ClampedArray(cw * ch * 4) }),
                  putImageData: () => {
                    putCalls++;
                  },
                }
              : null,
        }),
      };
      const domCanvas = {
        width: 32,
        height: 18,
        id: 'c',
        className: 'stage',
        style: { cssText: 'width:100%' },
        parentNode: {
          replaceChild: (next: Record<string, unknown>) => {
            replacedWith = next;
          },
        },
        getContext: (kind: string) => (kind === 'webgl2' ? brokenGl : null),
      };
      const recovered = createAnalogPipeline(domCanvas, { chain: 'vhs-tape', seed: 1 });
      expect(recovered.backend).toBe('canvas2d');
      expect(replacedWith).not.toBeNull();
      expect(recovered.canvas).toBe(replacedWith);
      recovered.render(0.5);
      expect(putCalls).toBe(1);
    } finally {
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
    }
  });
});
