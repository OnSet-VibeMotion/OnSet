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

    // 越界与语法错误校验
    expect(() => parseAnalogFilterChain('')).toThrow('不能为空');
    expect(() => parseAnalogFilterChain('unknown-fx')).toThrow('未知模拟滤镜');
    expect(() => parseAnalogFilterChain('vhs-tape+vhs-tape')).toThrow('重复声明');
    expect(() => parseAnalogFilterChain('vhs-tape?crt-tube.scanline=0.5')).toThrow('未在滤镜链中');
    expect(() => parseAnalogFilterChain('vhs-tape?vhs-tape.nope=0.5')).toThrow('不支持参数');
    expect(() => parseAnalogFilterChain('vhs-tape?vhs-tape.track=abc')).toThrow('有效数字');
    expect(() => parseAnalogFilterChain('vhs-tape?vhs-tape.track=1.5')).toThrow('超出范围');

    // 非严格模式支持安全钳制
    const clamped = parseAnalogFilterChain('vhs-tape?vhs-tape.track=1.8', { strict: false, clamp: true });
    expect(clamped.passes[0]!.params.track).toBe(1.0);

    // 浏览器侧 analog-fx/dsl.js 与引擎侧 TS 解析结果逐字段一致
    const browserDslUrl = pathToFileURL(path.join(pluginAssetsDir(), 'analog-fx', 'dsl.js')).href;
    const browserDsl = (await import(browserDslUrl)) as {
      parseFilterChain: (s: string, opts?: Record<string, unknown>) => { passes: unknown[] };
      formatFilterChain: (passes: unknown[]) => string;
      ANALOG_FILTER_IDS: string[];
    };
    expect(browserDsl.ANALOG_FILTER_IDS).toEqual([...ANALOG_FILTER_IDS]);
    expect(browserDsl.parseFilterChain(sample).passes).toEqual(parsed.passes);
    expect(browserDsl.formatFilterChain(parsed.passes)).toBe(roundTrip);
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

  it('runs deterministic headless smoke on both 16:9 and 9:16 frames with bit-identical out-of-order seek across all 8 filters', async () => {
    const engineUrl = pathToFileURL(path.join(pluginAssetsDir(), 'analog-fx', 'engine.js')).href;
    const { createAnalogPipeline, computeAnalogLayout } = (await import(engineUrl)) as {
      computeAnalogLayout: (
        w: number,
        h: number,
      ) => { portrait: boolean; safe: { x: number; y: number; w: number; h: number } };
      createAnalogPipeline: (
        canvas: { width: number; height: number },
        opts: { chain: string; seed: number; forceFallback: boolean },
      ) => {
        backend: string;
        render: (t: number, opts: { rgbaInput: Uint8ClampedArray }) => { backend: string; rgba: Uint8ClampedArray };
      };
    };

    const landLayout = computeAnalogLayout(1920, 1080);
    const portLayout = computeAnalogLayout(1080, 1920);
    expect(landLayout.portrait).toBe(false);
    expect(portLayout.portrait).toBe(true);
    expect(landLayout.safe.w).toBeGreaterThan(landLayout.safe.h);
    expect(portLayout.safe.h).toBeGreaterThan(portLayout.safe.w);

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
      ['16:9', 64, 36],
      ['9:16', 36, 64],
    ] as const) {
      const input = makeGradient(w, h);
      const pipe = createAnalogPipeline(
        { width: w, height: h },
        { chain: allEightChain, seed: 4242, forceFallback: true },
      );
      expect(pipe.backend).toBe('canvas2d');

      const f0 = pipe.render(0, { rgbaInput: input }).rgba;
      const fMid = pipe.render(1.35, { rgbaInput: input }).rgba;
      const f0Again = pipe.render(0, { rgbaInput: input }).rgba;
      const fMidAgain = pipe.render(1.35, { rgbaInput: input }).rgba;

      expect(f0Again, `${label} seek(0) bit-identical`).toEqual(f0);
      expect(fMidAgain, `${label} seek(1.35) bit-identical`).toEqual(fMid);
      expect(fMid, `${label} time progression changes output`).not.toEqual(f0);

      // 不同 seed 产出可复现差异
      const otherSeedPipe = createAnalogPipeline(
        { width: w, height: h },
        { chain: allEightChain, seed: 9999, forceFallback: true },
      );
      expect(otherSeedPipe.render(1.35, { rgbaInput: input }).rgba).not.toEqual(fMid);
    }
  });
});
