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
  catalog,
  entryStyle,
  find,
  LicenseName,
  PinnedStyleCount,
  PinnedVersion,
  SharedRuntimes,
  SourceID,
  shader3dSource,
  ThreeVersion,
} from './index';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-shader3d-'));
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

describe('shader3d-styles catalog, shared runtime pool & packaging invariants', () => {
  it('ships 2 distinct offline 3D styles with valid contracts, motion effects, and no name collisions', () => {
    const list = catalog();
    expect(list.length).toBe(PinnedStyleCount);
    expect(list.map((s) => s.slug)).toEqual(['cel-diorama-3d', 'iso-lowpoly-dither-3d']);

    for (const entry of list) {
      expect(entry.cn).not.toBe('');
      expect(entry.en).not.toBe('');
      expect(entry.summary).not.toBe('');
      expect(entry.uses.length).toBeGreaterThanOrEqual(3);
      expect(entry.taboos.length).toBeGreaterThanOrEqual(4);
      expect(entry.engine_contract).toMatchObject({ required: ['threejs'], severity: 'error' });
      const hits = verifySceneMotionEffects(entry.motion_effects, undefined, entry.slug);
      expect(hits.length).toBe(entry.motion_effects.length);
      expect(entryStyle(entry).shared_runtimes).toEqual([...SharedRuntimes]);
    }

    expect(filmstyle.sourceByID(SourceID)).toBeDefined();
    expect(filmstyle.sourceByID(SourceID)!.sharedRuntimes).toEqual(SharedRuntimes);
    expect(filmstyle.categories(SourceID)).toEqual(['着色器三维']);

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
      for (const query of [`${SourceID}/${entry.slug}`, entry.slug, entry.cn, entry.en]) {
        expect(filmstyle.styleKey(filmstyle.lookup(query)), query).toBe(`${SourceID}/${entry.slug}`);
      }
    }
  });

  it('keeps exactly ONE three.module.js across the entire assets tree with zero node_modules paths and closed addon imports', () => {
    const assetsDir = path.join(assetsBase(), 'assets');
    const allAssets = walkFiles(assetsDir).map((f) => path.relative(assetsDir, f).replace(/\\/g, '/'));
    const threeBundles = allAssets.filter((rel) => path.basename(rel) === 'three.module.js');
    expect(threeBundles).toEqual(['runtime/three/three.module.js']);
    expect(allAssets.some((rel) => rel.split('/').includes('node_modules'))).toBe(false);

    // 核验 assets/runtime/three/addons 与 assets/runtime/onset-fx 内所有 ESM 导入均闭环、零 CDN、零断链。
    const runtimeRoot = path.join(assetsDir, 'runtime');
    const jsFiles = [
      ...walkFiles(path.join(runtimeRoot, 'three', 'addons')),
      ...walkFiles(path.join(runtimeRoot, 'onset-fx')),
    ].filter((f) => f.endsWith('.js'));
    expect(jsFiles.length).toBeGreaterThanOrEqual(13);

    const importRe = /\bfrom\s+['"]([^'"]+)['"]/g;
    for (const file of jsFiles) {
      const code = fs.readFileSync(file, 'utf8');
      for (const match of code.matchAll(importRe)) {
        const spec = match[1]!;
        expect(spec, file).not.toContain('node_modules');
        expect(spec, file).not.toMatch(/^https?:\/\//);
        expect(spec, file).not.toContain('build/three');
        if (spec === 'three') continue;
        if (spec.startsWith('three/addons/')) {
          const target = path.join(runtimeRoot, 'three', 'addons', spec.slice('three/addons/'.length));
          expect(fs.existsSync(target), `${file} -> ${spec}`).toBe(true);
          continue;
        }
        if (spec.startsWith('./') || spec.startsWith('../')) {
          const target = path.resolve(path.dirname(file), spec);
          expect(fs.existsSync(target), `${file} -> ${spec}`).toBe(true);
          continue;
        }
        throw new Error(`未允许的裸模块导入：${spec}（在 ${file}）`);
      }
    }
  });

  it('passes check() offline and ships real JPEG posters for both styles', () => {
    expect(() => shader3dSource.check({})).not.toThrow();
    for (const entry of catalog()) {
      const poster = shader3dSource.poster({}, entry.slug);
      expect(fs.existsSync(poster), poster).toBe(true);
      const buf = fs.readFileSync(poster);
      expect(buf.length).toBeGreaterThan(5 * 1024);
      // 校验标准 JPEG SOI 魔数 FF D8 FF
      expect(buf[0]).toBe(0xff);
      expect(buf[1]).toBe(0xd8);
      expect(buf[2]).toBe(0xff);
    }
  });
});

describe('shader3d-styles install, shared runtime mounting, determinism & VFX out-of-order seek', () => {
  function setupSceneWithStyle(slug: 'cel-diorama-3d' | 'iso-lowpoly-dither-3d') {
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
      now: new Date('2026-11-30T00:00:00Z'),
    });
    const sceneDir = path.join(project, 'scenes', 'scene-001');
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.writeFileSync(path.join(sceneDir, 'voice.srt'), '1\n00:00:00,000 --> 00:00:03,000\n离线着色器三维测试\n');
    fs.writeFileSync(
      path.join(sceneDir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 3,
        output: 'out.mp4',
        transcript: 'voice.srt',
        text: '离线着色器三维测试',
      }),
    );
    const s = loadScene(sceneDir);
    const resolved = resolveAllSkills('claude', sceneDir, {}, s);
    const mounted = prepareResources(s, resolved);
    return { project, sceneDir, entry, res, mounted };
  }

  it.each(['cel-diorama-3d', 'iso-lowpoly-dither-3d'] as const)(
    'installs %s without duplicating three.js in style dir, mounts shared runtimes, and passes scan + threejs contract',
    (slug) => {
      const { project, sceneDir, entry, res, mounted } = setupSceneWithStyle(slug);
      expect(res.unchanged).toBe(false);
      expect(res.manifest).toMatchObject({ source: SourceID, slug, version: PinnedVersion });

      const styleDir = filmstyle.skillDir(project);
      const styleJSON = JSON.parse(fs.readFileSync(path.join(styleDir, 'style.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(styleJSON.license).toBe(LicenseName);
      expect(styleJSON.three_version).toBe(ThreeVersion);
      expect(styleJSON.shared_runtimes).toEqual(['three', 'onset-fx']);
      // 风格目录本身不拷贝重型 three.module.js，全部经公共池软链挂载。
      expect(fs.existsSync(path.join(styleDir, 'vendor'))).toBe(false);

      expect(fs.existsSync(path.join(sceneDir, 'vendor', 'three', 'three.module.js'))).toBe(true);
      expect(
        fs.existsSync(path.join(sceneDir, 'vendor', 'three', 'addons', 'postprocessing', 'EffectComposer.js')),
      ).toBe(true);
      expect(fs.existsSync(path.join(sceneDir, 'vendor', 'onset-fx', 'materials.js'))).toBe(true);
      expect(fs.existsSync(path.join(sceneDir, 'vendor', 'onset-fx', 'post.js'))).toBe(true);
      expect(fs.existsSync(path.join(sceneDir, 'vendor', 'onset-fx', 'vfx.js'))).toBe(true);
      expect(fs.existsSync(path.join(sceneDir, 'vendor', 'onset-fx', 'stage-host.js'))).toBe(true);
      expect(mounted['asset:vendor/three/three.module.js']).toMatch(/^[a-f0-9]{64}$/);
      expect(mounted['asset:vendor/onset-fx/stage-host.js']).toMatch(/^[a-f0-9]{64}$/);

      const html = fs
        .readFileSync(path.join(sceneDir, 'shader3d', entry.template), 'utf8')
        .replaceAll('__W__', '1920')
        .replaceAll('__H__', '1080')
        .replaceAll('__DUR__', '3');
      fs.writeFileSync(path.join(sceneDir, 'index.html'), html);
      expect(html).not.toMatch(/https?:\/\//);

      const scan = determinism.scan(sceneDir);
      expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
      expect(scan.findings).toEqual([]);
      expect(scan.skipped ?? []).toContain('vendor/three/three.module.js');

      const contract = determinism.checkEngineContract(sceneDir, { files: scan.files });
      expect(contract.ok, JSON.stringify(contract.errors)).toBe(true);
      expect(contract.errors).toEqual([]);
      expect(contract.style_key).toBe(`${SourceID}/${slug}`);

      // 幂等性校验
      const second = filmstyle.install({ projectDir: project, style: entryStyle(entry) });
      expect(second.unchanged).toBe(true);
    },
  );

  it('keeps all 4 onset-fx runtime modules 100% deterministic under direct determinism.scan (outside vendor/)', () => {
    const dir = tempDir();
    const fxSrc = path.join(assetsBase(), 'assets', 'runtime', 'onset-fx');
    for (const file of ['materials.js', 'post.js', 'vfx.js', 'stage-host.js']) {
      fs.copyFileSync(path.join(fxSrc, file), path.join(dir, file));
    }
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><script type="module">' +
        'import "./materials.js"; import "./post.js"; import "./vfx.js"; import "./stage-host.js";' +
        '</script>',
    );
    const scan = determinism.scan(dir);
    expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
    expect(scan.findings).toEqual([]);
    expect(scan.files).toEqual(['index.html', 'materials.js', 'post.js', 'stage-host.js', 'vfx.js']);
  });

  it('evaluates all 6 onset-fx VFX presets deterministically with zero residual state on out-of-order seek(0)', async () => {
    const tmp = tempDir();
    const threeURL = pathToFileURL(path.join(assetsBase(), 'assets', 'runtime', 'three', 'three.module.js')).href;
    const vfxSrc = fs
      .readFileSync(path.join(assetsBase(), 'assets', 'runtime', 'onset-fx', 'vfx.js'), 'utf8')
      .replace("from 'three'", `from ${JSON.stringify(threeURL)}`);
    const vfxPath = path.join(tmp, 'vfx.mjs');
    fs.writeFileSync(vfxPath, vfxSrc);

    const { createParticleEmitter, VFX_PRESETS } = (await import(pathToFileURL(vfxPath).href)) as {
      VFX_PRESETS: string[];
      createParticleEmitter: (opts: Record<string, unknown>) => {
        mesh: {
          instanceMatrix?: { array: Float32Array };
          geometry?: { getAttribute: (name: string) => { array: Float32Array } };
        };
        seek: (t: number) => void;
        reset: () => void;
      };
    };

    expect(VFX_PRESETS).toEqual(['sparkles', 'sakura', 'speedlines', 'data-cubes', 'embers', 'dust-motes']);

    for (const preset of VFX_PRESETS) {
      const emitter = createParticleEmitter({ preset, count: 16, seed: 99 });
      const snapshot = () =>
        emitter.mesh.instanceMatrix
          ? Array.from(emitter.mesh.instanceMatrix.array)
          : Array.from(emitter.mesh.geometry!.getAttribute('position').array);

      emitter.seek(0);
      const frame0 = snapshot();
      emitter.seek(2.4);
      const frameMid = snapshot();
      expect(frameMid, `${preset} should animate`).not.toEqual(frame0);

      // 乱序回跳 t=0 与再次跳回 t=2.4，结果必须逐浮点位一致。
      emitter.seek(0);
      expect(snapshot(), `${preset} seek(0) must be bit-identical`).toEqual(frame0);
      emitter.seek(2.4);
      expect(snapshot(), `${preset} seek(2.4) must be bit-identical`).toEqual(frameMid);
      emitter.reset();
      expect(snapshot(), `${preset} reset() must match seek(0)`).toEqual(frame0);
    }
  });
});
