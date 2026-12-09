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
  pluginAssetsDir,
  SourceID,
  STICKMAN_RUNTIME_MODULES,
  stickmanSource,
} from './index';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-stickman-'));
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

const stickmanRuntimeDir = () => path.join(pluginAssetsDir(), 'stickman');

describe('stickman-styles catalog, MIT notices, posters & packaging invariants', () => {
  it('ships 6 distinct stickman styles with valid contracts, motion effects, and zero name collisions', () => {
    const list = catalog();
    expect(list.length).toBe(PinnedStyleCount);
    expect(list.map((s) => s.slug)).toEqual([
      'minimal-handdrawn',
      'colorful-handdrawn',
      'retro-tv-crt',
      'survival-drama',
      'character-explainer',
      'live-sketch',
    ]);

    for (const entry of list) {
      expect(entry.cn).not.toBe('');
      expect(entry.en).not.toBe('');
      expect(entry.summary).not.toBe('');
      expect(entry.uses.length).toBeGreaterThanOrEqual(4);
      expect(entry.taboos.length).toBeGreaterThanOrEqual(4);
      expect(entry.tags).toContain('stickman');
      expect(entry.tags).toContain('story');
      expect(entry.tags).toContain('speech');
      expect(entry.engine_contract).toMatchObject({ required: ['canvas2d'], severity: 'warn' });
      expect(entryStyle(entry).shared_runtimes).toBeUndefined();
      const hits = verifySceneMotionEffects(entry.motion_effects, undefined, entry.slug);
      expect(hits.length).toBe(entry.motion_effects.length);
    }

    expect(filmstyle.sourceByID(SourceID)).toBeDefined();
    expect(filmstyle.categories(SourceID)).toEqual(['火柴人动画']);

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

  it('passes offline check(), ships MIT notices crediting kaomei/stickman-video-director, real JPEG posters, and single three.module.js', () => {
    expect(() => stickmanSource.check({})).not.toThrow();

    const license = fs.readFileSync(path.join(pluginAssetsDir(), 'LICENSE'), 'utf8');
    expect(license).toContain('MIT License');

    const attribution = fs.readFileSync(path.join(pluginAssetsDir(), 'ATTRIBUTION.md'), 'utf8');
    expect(attribution).toContain('kaomei/stickman-video-director');

    const notices = fs.readFileSync(path.join(pluginAssetsDir(), 'THIRD_PARTY_NOTICES.md'), 'utf8');
    expect(notices).toContain('kaomei/stickman-video-director');
    expect(notices).toContain('directing-stickman-videos');
    expect(notices).toContain('MIT License');

    for (const entry of catalog()) {
      const poster = stickmanSource.poster({}, entry.slug);
      expect(fs.existsSync(poster), poster).toBe(true);
      const buf = fs.readFileSync(poster);
      expect(buf.length).toBeGreaterThan(5 * 1024);
      expect(buf[0]).toBe(0xff);
      expect(buf[1]).toBe(0xd8);
      expect(buf[2]).toBe(0xff);
    }

    const assetsDir = path.join(assetsBase(), 'assets');
    const allAssets = walkFiles(assetsDir).map((f) => path.relative(assetsDir, f).replace(/\\/g, '/'));
    const threeBundles = allAssets.filter((rel) => path.basename(rel) === 'three.module.js');
    expect(threeBundles).toEqual(['runtime/three/three.module.js']);
    expect(allAssets.some((rel) => rel.split('/').includes('node_modules'))).toBe(false);
  });
});

describe('stickman-styles install, determinism scan & engine contracts', () => {
  function setupSceneWithStyle(slug: string, widthPx = 1920, heightPx = 1080) {
    const project = tempDir();
    fs.writeFileSync(path.join(project, 'onset.conf'), '');
    fs.writeFileSync(
      path.join(project, 'frame.md'),
      `---\ncanvas:\n  width_px: ${widthPx}\n  height_px: ${heightPx}\n  fps: 30\n---\n`,
    );
    const entry = find(slug)!;
    const res = filmstyle.install({
      projectDir: project,
      style: entryStyle(entry),
      now: new Date('2026-12-09T00:00:00Z'),
    });
    const sceneDir = path.join(project, 'scenes', 'scene-001');
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.writeFileSync(path.join(sceneDir, 'voice.srt'), '1\n00:00:00,000 --> 00:00:04,000\n火柴人离线测试\n');
    fs.writeFileSync(
      path.join(sceneDir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 4,
        output: 'out.mp4',
        transcript: 'voice.srt',
        text: '火柴人离线测试',
      }),
    );
    const s = loadScene(sceneDir);
    const resolved = resolveAllSkills('claude', sceneDir, {}, s);
    const mounted = prepareResources(s, resolved);
    return { project, sceneDir, entry, res, mounted };
  }

  it.each([
    'minimal-handdrawn',
    'colorful-handdrawn',
    'retro-tv-crt',
    'survival-drama',
    'character-explainer',
    'live-sketch',
  ] as const)('installs %s cleanly with zero 3D overhead and passes determinism + engine contract', (slug) => {
    const { project, sceneDir, entry, res } = setupSceneWithStyle(slug);
    expect(res.unchanged).toBe(false);
    expect(res.manifest).toMatchObject({ source: SourceID, slug, version: PinnedVersion });

    const styleDir = filmstyle.skillDir(project);
    expect(fs.existsSync(path.join(styleDir, 'LICENSE'))).toBe(true);
    expect(fs.existsSync(path.join(styleDir, 'ATTRIBUTION.md'))).toBe(true);
    expect(fs.existsSync(path.join(styleDir, 'THIRD_PARTY_NOTICES.md'))).toBe(true);
    expect(fs.existsSync(path.join(styleDir, 'vendor'))).toBe(false);
    expect(fs.existsSync(path.join(sceneDir, 'vendor', 'three'))).toBe(false);

    const styleJSON = JSON.parse(fs.readFileSync(path.join(styleDir, 'style.json'), 'utf8')) as Record<string, unknown>;
    expect(styleJSON.license).toBe(LicenseName);
    expect(styleJSON.shared_runtimes).toBeUndefined();

    const html = fs
      .readFileSync(path.join(sceneDir, 'stickman', entry.template), 'utf8')
      .replaceAll('__W__', '1920')
      .replaceAll('__H__', '1080')
      .replaceAll('__DUR__', '4');
    fs.writeFileSync(path.join(sceneDir, 'index.html'), html);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toContain('Math.random');

    const scan = determinism.scan(sceneDir);
    expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
    expect(scan.findings).toEqual([]);

    const contract = determinism.checkEngineContract(sceneDir, { files: scan.files });
    expect(contract.ok, JSON.stringify(contract.errors)).toBe(true);
    expect(contract.errors).toEqual([]);
    expect(contract.warnings).toEqual([]);
    expect(contract.style_key).toBe(`${SourceID}/${slug}`);

    const second = filmstyle.install({ projectDir: project, style: entryStyle(entry) });
    expect(second.unchanged).toBe(true);
  });

  it('passes direct determinism.scan on all 4 stickman runtime modules outside vendor/', () => {
    const dir = tempDir();
    const srcDir = stickmanRuntimeDir();
    const runtimeJs = STICKMAN_RUNTIME_MODULES.map((rel) => path.basename(rel));
    for (const file of runtimeJs) {
      const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
      expect(content, `${file} must not use Math.random`).not.toContain('Math.random');
      expect(content, `${file} must not reference external URLs`).not.toMatch(/https?:\/\//);
      fs.writeFileSync(path.join(dir, file), content);
    }
    const imports = runtimeJs.map((f) => `import "./${f}";`).join(' ');
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="module">${imports}</script>`);
    const scan = determinism.scan(dir);
    expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
    expect(scan.findings).toEqual([]);
    expect(scan.files).toEqual(['index.html', ...runtimeJs].sort());
  });
});

describe('onset-stickman-kit runtime determinism, 12+ actions, strokeSchedule & dual-aspect layouts', () => {
  it('quantizes hand-drawn line boil and evaluates wobbly segments & strokeSchedule boundaries deterministically', async () => {
    const kit = await import(pathToFileURL(path.join(stickmanRuntimeDir(), 'onset-stickman-kit.js')).href);

    expect(kit.quantizeBoil(0.01, 8).frameIndex).toBe(0);
    expect(kit.quantizeBoil(0.12, 8).frameIndex).toBe(0);
    expect(kit.quantizeBoil(0.126, 8).frameIndex).toBe(1);
    expect(kit.quantizeBoil(0.5, 10).frameIndex).toBe(5);

    const segA = kit.sampleWobblySegment(10, 20, 260, 140, { wobble: 2.1, seed: 42, boilFrame: 3 });
    const segB = kit.sampleWobblySegment(10, 20, 260, 140, { wobble: 2.1, seed: 42, boilFrame: 3 });
    const segNextFrame = kit.sampleWobblySegment(10, 20, 260, 140, { wobble: 2.1, seed: 42, boilFrame: 4 });
    expect(segA).toEqual(segB);
    expect(segNextFrame).not.toEqual(segA);

    const slice0 = kit.slicePolylineByProgress(segA, 0);
    const sliceHalf = kit.slicePolylineByProgress(segA, 0.5);
    const slice1 = kit.slicePolylineByProgress(segA, 1);
    expect(slice0.drawnLength).toBe(0);
    expect(slice0.tip).toBeNull();
    expect(sliceHalf.drawnLength).toBeCloseTo(slice1.totalLength * 0.5, 4);
    expect(sliceHalf.tip).not.toBeNull();
    expect(slice1.drawnLength).toBeCloseTo(slice1.totalLength, 4);
    expect(slice1.tip).toEqual(segA[segA.length - 1]);

    const sched = kit.createStrokeSchedule(
      [
        { id: 'a', weight: 1 },
        { id: 'b', weight: 1 },
      ],
      { startT: 0, endT: 2, overlap: 0 },
    );
    const ev0 = kit.evaluateStrokeSchedule(sched, 0);
    const evHalf = kit.evaluateStrokeSchedule(sched, 1.0);
    const evEnd = kit.evaluateStrokeSchedule(sched, 2.0);
    const evMidA = kit.evaluateStrokeSchedule(sched, 0.5);
    const evMidAAgain = kit.evaluateStrokeSchedule(sched, 0.5);

    expect(ev0.progressOf('a')).toBe(0);
    expect(ev0.progressOf('b')).toBe(0);
    expect(ev0.totalProgress).toBe(0);
    expect(evMidA.progressOf('a')).toBeCloseTo(0.5, 5);
    expect(evMidA.byId.a.active).toBe(true);
    expect(evMidA).toMatchObject({
      t: evMidAAgain.t,
      activeId: evMidAAgain.activeId,
      totalProgress: evMidAAgain.totalProgress,
    });
    expect(evHalf.progressOf('a')).toBe(1);
    expect(evHalf.progressOf('b')).toBe(0);
    expect(evHalf.totalProgress).toBeCloseTo(0.5, 5);
    expect(evEnd.progressOf('a')).toBe(1);
    expect(evEnd.progressOf('b')).toBe(1);
    expect(evEnd.totalProgress).toBe(1);
  });

  it('evaluates all 12 actions across both classic-stick and round-chibi body types deterministically', async () => {
    const kit = await import(pathToFileURL(path.join(stickmanRuntimeDir(), 'onset-stickman-kit.js')).href);

    expect(kit.BODY_TYPES).toEqual(['classic-stick', 'round-chibi']);
    expect(kit.STICKMAN_ACTIONS.length).toBeGreaterThanOrEqual(12);
    expect(kit.STICKMAN_ACTIONS).toEqual([
      'idle',
      'walk',
      'run',
      'point',
      'shrug',
      'facepalm',
      'shock',
      'think',
      'deskSlam',
      'cheer',
      'talk',
      'sit',
    ]);
    expect(kit.STICKMAN_EXPRESSIONS.length).toBeGreaterThanOrEqual(7);

    for (const bodyType of kit.BODY_TYPES) {
      const signatures = new Set<string>();
      for (const action of kit.STICKMAN_ACTIONS) {
        const p0 = kit.evaluateStickmanPose(action, 0, { bodyType });
        const pMid = kit.evaluateStickmanPose(action, 1.35, { bodyType });
        const p0Again = kit.evaluateStickmanPose(action, 0, { bodyType });
        const pMidAgain = kit.evaluateStickmanPose(action, 1.35, { bodyType });

        expect(p0Again, `${bodyType}/${action} seek(0)`).toEqual(p0);
        expect(pMidAgain, `${bodyType}/${action} seek(1.35)`).toEqual(pMid);

        for (const key of ['pelvis', 'neck', 'headCenter', 'handL', 'handR', 'footL', 'footR'] as const) {
          expect(Number.isFinite(pMid[key].x), `${bodyType}/${action}.${key}.x`).toBe(true);
          expect(Number.isFinite(pMid[key].y), `${bodyType}/${action}.${key}.y`).toBe(true);
        }

        signatures.add(
          [
            pMid.headCenter.x.toFixed(3),
            pMid.handL.x.toFixed(3),
            pMid.handL.y.toFixed(3),
            pMid.handR.x.toFixed(3),
            pMid.handR.y.toFixed(3),
            pMid.footL.x.toFixed(3),
            pMid.footR.y.toFixed(3),
          ].join(','),
        );
      }
      // 12 种动作在 t=1.35 时必须呈现明显可区分的骨骼姿态
      expect(signatures.size, `${bodyType} distinct poses`).toBe(kit.STICKMAN_ACTIONS.length);
    }

    // classic-stick 与 round-chibi 的头身比不同
    const stick = kit.evaluateStickmanPose('idle', 0.5, { bodyType: 'classic-stick' });
    const chibi = kit.evaluateStickmanPose('idle', 0.5, { bodyType: 'round-chibi' });
    expect(chibi.headR).toBeGreaterThan(stick.headR);
  });

  it('computes safe-area layouts for 16:9 and 9:16 and deterministic decaying camera shake', async () => {
    const kit = await import(pathToFileURL(path.join(stickmanRuntimeDir(), 'onset-stickman-kit.js')).href);

    for (const mode of kit.STAGE_LAYOUT_MODES) {
      const land = kit.computeSafeLayout(1920, 1080, mode);
      const port = kit.computeSafeLayout(1080, 1920, mode);

      expect(land.portrait).toBe(false);
      expect(port.portrait).toBe(true);
      // 严格避开底部字幕安全区
      expect(land.groundY, `${mode} 16:9 groundY`).toBeLessThanOrEqual(land.safe.bottomLimit);
      expect(port.groundY, `${mode} 9:16 groundY`).toBeLessThanOrEqual(port.safe.bottomLimit);
      // 9:16 竖屏右侧必须避让互动栏
      expect(port.safe.x + port.safe.w).toBeLessThanOrEqual(1080 * 0.9);
    }

    // split-explainer 横屏左右分栏、竖屏上下分栏
    const splitLand = kit.computeSafeLayout(1920, 1080, 'split-explainer');
    expect(splitLand.board.x).toBeGreaterThan(splitLand.host.x + splitLand.host.w);
    const splitPort = kit.computeSafeLayout(1080, 1920, 'split-explainer');
    expect(splitPort.host.y).toBeGreaterThan(splitPort.board.y + splitPort.board.h);
    expect(splitPort.host.y + splitPort.host.h).toBeLessThanOrEqual(splitPort.safe.bottomLimit);

    // 确定性微镜头抖动
    expect(kit.computeCameraShake(0.5, 1.5)).toEqual({ dx: 0, dy: 0, rot: 0 });
    const s1 = kit.computeCameraShake(1.62, 1.5, { intensity: 12 });
    const s1Again = kit.computeCameraShake(1.62, 1.5, { intensity: 12 });
    const sLate = kit.computeCameraShake(4.0, 1.5, { intensity: 12 });
    expect(s1Again).toEqual(s1);
    expect(Math.hypot(s1.dx, s1.dy)).toBeGreaterThan(1);
    expect(Math.hypot(sLate.dx, sLate.dy)).toBeLessThan(0.5);
  });
});
