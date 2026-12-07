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
  is3DMode,
  LicenseName,
  PinnedStyleCount,
  PinnedVersion,
  pluginAssetsDir,
  SharedRuntimes3D,
  SourceID,
  storyTheaterSource,
  ThreeVersion,
} from './index';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-story-theater-'));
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

const threeModuleURL = () =>
  pathToFileURL(path.join(assetsBase(), 'assets', 'runtime', 'three', 'three.module.js')).href;
const storyTheaterRuntimeDir = () => path.join(pluginAssetsDir(), 'story-theater');

describe('story-theater-styles catalog, notices, posters & packaging invariants', () => {
  it('ships 4 distinct story styles with valid contracts, motion effects, and zero name collisions', () => {
    const list = catalog();
    expect(list.length).toBe(PinnedStyleCount);
    expect(list.map((s) => s.slug)).toEqual([
      'voxel-theater-3d',
      'clay-stopmotion-3d',
      'noir-comic-2d',
      'watercolor-storybook-2d',
    ]);

    for (const entry of list) {
      expect(entry.cn).not.toBe('');
      expect(entry.en).not.toBe('');
      expect(entry.summary).not.toBe('');
      expect(entry.uses.length).toBeGreaterThanOrEqual(4);
      expect(entry.taboos.length).toBeGreaterThanOrEqual(4);
      expect(entry.tags).toContain('story');
      const hits = verifySceneMotionEffects(entry.motion_effects, undefined, entry.slug);
      expect(hits.length).toBe(entry.motion_effects.length);
      if (is3DMode(entry.mode)) {
        expect(entry.engine_contract).toMatchObject({ required: ['threejs'], severity: 'error' });
        expect(entryStyle(entry).shared_runtimes).toEqual([...SharedRuntimes3D]);
      } else {
        expect(entry.engine_contract).toMatchObject({ required: ['canvas2d'], severity: 'warn' });
        expect(entryStyle(entry).shared_runtimes).toBeUndefined();
      }
    }

    expect(filmstyle.sourceByID(SourceID)).toBeDefined();
    expect(filmstyle.categories(SourceID)).toEqual(['故事剧场']);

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

  it('passes offline check(), includes MIT THIRD_PARTY_NOTICES.md, real JPEG posters, and single three.module.js', () => {
    expect(() => storyTheaterSource.check({})).not.toThrow();

    const notices = fs.readFileSync(path.join(pluginAssetsDir(), 'THIRD_PARTY_NOTICES.md'), 'utf8');
    expect(notices).toContain('bs-community/skinview3d');
    expect(notices).toContain('bridge-mind/voxelcraft');
    expect(notices).toContain('mattatz/THREE.Watercolor');
    expect(notices).toContain('MIT License');

    for (const entry of catalog()) {
      const poster = storyTheaterSource.poster({}, entry.slug);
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

describe('story-theater-styles install, runtime mounting, determinism scan & engine contracts', () => {
  function setupSceneWithStyle(slug: string) {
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
    fs.writeFileSync(path.join(sceneDir, 'voice.srt'), '1\n00:00:00,000 --> 00:00:04,000\n故事剧场离线测试\n');
    fs.writeFileSync(
      path.join(sceneDir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 4,
        output: 'out.mp4',
        transcript: 'voice.srt',
        text: '故事剧场离线测试',
      }),
    );
    const s = loadScene(sceneDir);
    const resolved = resolveAllSkills('claude', sceneDir, {}, s);
    const mounted = prepareResources(s, resolved);
    return { project, sceneDir, entry, res, mounted };
  }

  it.each(['voxel-theater-3d', 'clay-stopmotion-3d', 'noir-comic-2d', 'watercolor-storybook-2d'] as const)(
    'installs %s cleanly, mounts exact runtimes, and passes static determinism + engine contract',
    (slug) => {
      const { project, sceneDir, entry, res, mounted } = setupSceneWithStyle(slug);
      expect(res.unchanged).toBe(false);
      expect(res.manifest).toMatchObject({ source: SourceID, slug, version: PinnedVersion });

      const styleDir = filmstyle.skillDir(project);
      expect(fs.existsSync(path.join(styleDir, 'THIRD_PARTY_NOTICES.md'))).toBe(true);
      expect(fs.existsSync(path.join(styleDir, 'vendor'))).toBe(false);

      const styleJSON = JSON.parse(fs.readFileSync(path.join(styleDir, 'style.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(styleJSON.license).toBe(LicenseName);

      if (is3DMode(entry.mode)) {
        expect(styleJSON.three_version).toBe(ThreeVersion);
        expect(styleJSON.shared_runtimes).toEqual(['three', 'onset-fx', 'klipp']);
        expect(fs.existsSync(path.join(sceneDir, 'vendor', 'three', 'three.module.js'))).toBe(true);
        expect(fs.existsSync(path.join(sceneDir, 'vendor', 'onset-fx', 'stage-host.js'))).toBe(true);
        expect(fs.existsSync(path.join(sceneDir, 'vendor', 'klipp', 'cutscene-director.js'))).toBe(true);
        expect(mounted['asset:vendor/three/three.module.js']).toMatch(/^[a-f0-9]{64}$/);
      } else {
        expect(styleJSON.shared_runtimes).toBeUndefined();
        expect(fs.existsSync(path.join(sceneDir, 'vendor', 'three'))).toBe(false);
      }

      const html = fs
        .readFileSync(path.join(sceneDir, 'story-theater', entry.template), 'utf8')
        .replaceAll('__W__', '1920')
        .replaceAll('__H__', '1080')
        .replaceAll('__DUR__', '4');
      fs.writeFileSync(path.join(sceneDir, 'index.html'), html);
      expect(html).not.toMatch(/https?:\/\//);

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
    },
  );

  it('passes direct determinism.scan on all 7 story-theater runtime modules outside vendor/', () => {
    const dir = tempDir();
    const srcDir = storyTheaterRuntimeDir();
    const runtimeJs = [
      'voxel-textures.js',
      'voxel-character.js',
      'voxel-world.js',
      'onset-voxel-kit.js',
      'onset-clay-kit.js',
      'onset-noir-comic.js',
      'onset-watercolor-kit.js',
    ];
    for (const file of runtimeJs) {
      fs.copyFileSync(path.join(srcDir, file), path.join(dir, file));
    }
    const imports = runtimeJs.map((f) => `import "./${f}";`).join(' ');
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="module">${imports}</script>`);
    const scan = determinism.scan(dir);
    expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
    expect(scan.findings).toEqual([]);
    expect(scan.files).toEqual(['index.html', ...runtimeJs].sort());
  });
});

describe('voxel-theater-3d procedural atlas, 6-joint character rig, AO culling & atmospheres', () => {
  it('generates >= 18 deterministic 16x16 NearestFilter block textures with time-driven water', async () => {
    const THREE = await import(threeModuleURL());
    const voxelTex = await import(pathToFileURL(path.join(storyTheaterRuntimeDir(), 'voxel-textures.js')).href);

    expect(voxelTex.BLOCK_IDS.length).toBeGreaterThanOrEqual(18);
    const atlasA = voxelTex.createVoxelAtlas(THREE, { seed: 1337 });
    const atlasB = voxelTex.createVoxelAtlas(THREE, { seed: 1337 });

    expect(atlasA.texture.magFilter).toBe(THREE.NearestFilter);
    expect(atlasA.texture.minFilter).toBe(THREE.NearestFilter);
    expect(atlasA.texture.generateMipmaps).toBe(false);
    expect(Buffer.compare(Buffer.from(atlasA.pixels), Buffer.from(atlasB.pixels))).toBe(0);

    // 验证长名称贴图（如 bookshelf_side）在不同 seed 下产生不同像素，同 seed 逐字节一致
    const bs1a = voxelTex.generateBlockTilePixels('bookshelf_side', 1);
    const bs1b = voxelTex.generateBlockTilePixels('bookshelf_side', 1);
    const bs2 = voxelTex.generateBlockTilePixels('bookshelf_side', 2);
    expect(Buffer.compare(Buffer.from(bs1a), Buffer.from(bs1b))).toBe(0);
    expect(Buffer.compare(Buffer.from(bs1a), Buffer.from(bs2))).not.toBe(0);

    // 水面贴图随 t 确定性波动，乱序回跳 t=0 逐字节还原
    const w0 = Uint8Array.from(atlasA.updateWater(0));
    const w1 = Uint8Array.from(atlasA.updateWater(1.25));
    expect(Buffer.compare(Buffer.from(w0), Buffer.from(w1))).not.toBe(0);
    const w0Again = Uint8Array.from(atlasA.updateWater(0));
    expect(Buffer.compare(Buffer.from(w0), Buffer.from(w0Again))).toBe(0);
  });

  it('builds deterministic 6-joint Classic/Slim characters and evaluates all 10 poses with zero drift', async () => {
    const THREE = await import(threeModuleURL());
    const voxelChar = await import(pathToFileURL(path.join(storyTheaterRuntimeDir(), 'voxel-character.js')).href);

    expect(voxelChar.CHARACTER_ACTIONS).toEqual([
      'idle',
      'walk',
      'run',
      'talk',
      'wave',
      'nod',
      'shakeHead',
      'shock',
      'sit',
      'holdItem',
    ]);

    const spec = {
      name: 'hero-a',
      seed: 555,
      skinTone: '#f1c29b',
      hairColor: '#3a241b',
      shirtColor: '#2c6aa0',
      hat: 'beanie',
      glasses: true,
      capeColor: '#b8323c',
      heldItem: 'lantern',
    };
    const charA1 = voxelChar.createVoxelCharacter(THREE, spec);
    const charA2 = voxelChar.createVoxelCharacter(THREE, spec);
    const charSlim = voxelChar.createVoxelCharacter(THREE, { ...spec, slim: true, seed: 777, heldItem: 'book' });

    // 同参数跨镜皮肤逐字节一致；不同参数产生不同皮肤
    expect(Buffer.compare(Buffer.from(charA1.skinPixels), Buffer.from(charA2.skinPixels))).toBe(0);
    expect(Buffer.compare(Buffer.from(charA1.skinPixels), Buffer.from(charSlim.skinPixels))).not.toBe(0);
    expect(charA1.joints.cape).not.toBeNull();
    expect(charA1.heldItem).not.toBeNull();

    const snapshot = (c: typeof charA1) => {
      const { bodyGroup, head, leftArm, rightArm, leftLeg, rightLeg, cape } = c.joints;
      return [
        bodyGroup.position.y,
        bodyGroup.rotation.x,
        head.rotation.x,
        head.rotation.y,
        head.rotation.z,
        leftArm.rotation.x,
        leftArm.rotation.z,
        rightArm.rotation.x,
        rightArm.rotation.z,
        leftLeg.rotation.x,
        rightLeg.rotation.x,
        cape ? cape.rotation.x : 0,
      ];
    };

    for (const action of voxelChar.CHARACTER_ACTIONS) {
      voxelChar.poseCharacter(charA1, action, 0, 0);
      const p0 = snapshot(charA1);
      voxelChar.poseCharacter(charA1, action, 1.35, 0);
      const pMid = snapshot(charA1);
      voxelChar.poseCharacter(charA1, action, 0, 0);
      expect(snapshot(charA1), `${action} seek(0) must be bit-identical`).toEqual(p0);
      voxelChar.poseCharacter(charA1, action, 1.35, 0);
      expect(snapshot(charA1), `${action} seek(1.35) must be bit-identical`).toEqual(pMid);
    }
  });

  it('performs face culling, corner Voxel AO shading, and deterministic 4-atmosphere updates', async () => {
    const THREE = await import(threeModuleURL());
    const voxelTex = await import(pathToFileURL(path.join(storyTheaterRuntimeDir(), 'voxel-textures.js')).href);
    const voxelWorld = await import(pathToFileURL(path.join(storyTheaterRuntimeDir(), 'voxel-world.js')).href);

    const atlas = voxelTex.createVoxelAtlas(THREE, { seed: 42 });

    // 验证邻接面剔除与内凹角落 AO 变暗
    const w = voxelWorld.createVoxelWorld({ seed: 7 });
    w.fillBox(0, 0, 0, 2, 0, 2, 'grass'); // 3x3 地基（9 块）
    w.set(1, 1, 1, 'oak_plank'); // 中心立起 1 块形成内凹角落
    const geomData = voxelWorld.buildVoxelGeometryData(w, atlas);
    // 10 个独立方块未剔除共 60 面；邻接剔除后必然大幅减少且产生 AO 暗角顶点
    expect(geomData.stats.culledFaces).toBeGreaterThanOrEqual(26);
    expect(geomData.stats.opaqueFaces).toBeLessThan(60);
    expect(geomData.stats.aoDarkenedVertices).toBeGreaterThan(0);

    // 验证被覆盖/删除的火把不残留旧灯位
    const lw = voxelWorld.createVoxelWorld({ seed: 11 });
    for (let i = 0; i < 6; i++) lw.set(0, 1, 0, 'torch_glow');
    lw.set(0, 1, 0, 'stone');
    lw.set(3, 1, 0, 'torch_glow');
    expect(lw.lightPoints).toEqual([{ x: 3.5, y: 1.7, z: 0.5, kind: 'torch_glow' }]);
    lw.remove(3, 1, 0);
    expect(lw.lightPoints).toEqual([]);

    // 验证高低水柱保留 y=0.86..1.0 露出侧面，而等高水格仍剔除共享内部面
    const wwFlat = voxelWorld.createVoxelWorld({ seed: 12 });
    wwFlat.set(0, 0, 0, 'water').set(1, 0, 0, 'water');
    const flatWater = voxelWorld.buildVoxelGeometryData(wwFlat, atlas);
    expect(flatWater.water.faceCount).toBe(10); // 2*6 - 2 个共享内部面

    const wwStep = voxelWorld.createVoxelWorld({ seed: 12 });
    wwStep.set(0, 0, 0, 'water').set(0, 1, 0, 'water').set(1, 0, 0, 'water');
    const stepWater = voxelWorld.buildVoxelGeometryData(wwStep, atlas);
    // (0,0,0) 与 (0,1,0) 共享顶底 2 面被剔除，(1,0,0) 的 -X 被全高水遮挡被剔除，
    // 但 (0,0,0) 的 +X 保留 0.86..1.0 露出窄面 → 3*6 - 3 = 15 面
    expect(stepWater.water.faceCount).toBe(15);

    // 验证 9:16 竖屏特写机位让两位角色脸部中心均落在水平安全范围内，且提供 ClearShot 组
    const voxelKit = await import(pathToFileURL(path.join(storyTheaterRuntimeDir(), 'onset-voxel-kit.js')).href);
    const portraitRig = voxelKit.buildTheaterCameraRig({
      center: [0, 1.8, -0.5],
      heroA: [-1.3, 2.4, 2.3],
      heroB: [1.5, 2.3, 2.1],
      portrait: true,
    });
    expect(portraitRig.clearShots.map((g: { id: string }) => g.id)).toEqual(['shot-establishing', 'shot-closeup']);
    const closeupSpec = portraitRig.cameras.find((c: { id: string }) => c.id === 'closeup-hero');
    const testCam = new THREE.PerspectiveCamera(closeupSpec.fov, 9 / 16, 0.1, 100);
    testCam.position.set(...closeupSpec.position);
    testCam.lookAt(...closeupSpec.target);
    testCam.updateMatrixWorld(true);
    testCam.updateProjectionMatrix();
    for (const facePt of [new THREE.Vector3(-1.3, 2.4, 2.3), new THREE.Vector3(1.5, 2.3, 2.1)]) {
      const ndc = facePt.clone().project(testCam);
      expect(Math.abs(ndc.x)).toBeLessThan(0.85);
      expect(Math.abs(ndc.y)).toBeLessThan(0.85);
    }

    // 验证 7 套舞台预设均可无报错构建
    for (const preset of voxelWorld.STAGE_PRESETS) {
      const stageWorld = voxelWorld.buildStagePreset(preset, { seed: 42 });
      const built = voxelWorld.buildVoxelMesh(THREE, stageWorld, atlas);
      expect(built.stats.totalBlocks, preset).toBeGreaterThan(20);
      expect(built.stats.culledFaces, preset).toBeGreaterThan(0);
    }

    // 验证 4 套剧场时段光影（day/sunset/night/rain）确定性求值
    expect(voxelWorld.THEATER_ATMOSPHERES).toEqual(['day', 'sunset', 'night', 'rain']);
    for (const atmoPreset of voxelWorld.THEATER_ATMOSPHERES) {
      const scene = new THREE.Scene();
      const atmo = voxelWorld.applyAtmosphere(THREE, scene, atmoPreset, {
        lightPoints: [{ x: 0.5, y: 1.7, z: 0.5, kind: 'torch_glow' }],
        seed: 909,
      });
      atmo.update(0);
      const torch0 = atmo.torches[0].light.intensity;
      const cloud0 = atmo.clouds[0]?.mesh.position.x ?? null;
      const rain0 = atmo.rain ? Array.from(atmo.rain.mesh.instanceMatrix.array.slice(0, 16)) : null;

      atmo.update(2.3);
      atmo.update(0);
      expect(atmo.torches[0].light.intensity, atmoPreset).toBe(torch0);
      if (cloud0 !== null) expect(atmo.clouds[0].mesh.position.x, atmoPreset).toBe(cloud0);
      if (rain0 !== null)
        expect(Array.from(atmo.rain.mesh.instanceMatrix.array.slice(0, 16)), atmoPreset).toEqual(rain0);
    }
  });
});

describe('clay-stopmotion-3d, noir-comic-2d & watercolor-storybook-2d determinism', () => {
  it('quantizes clay stop-motion character animation at 12fps deterministically', async () => {
    const THREE = await import(threeModuleURL());
    const clay = await import(pathToFileURL(path.join(storyTheaterRuntimeDir(), 'onset-clay-kit.js')).href);

    expect(clay.quantizeStopMotion(0.01, 12).snappedT).toBe(0);
    expect(clay.quantizeStopMotion(0.08, 12).snappedT).toBe(0);
    expect(clay.quantizeStopMotion(1 / 12 + 0.001, 12).stepIndex).toBe(1);

    const bumpA = clay.generateClayBumpPixels(32, 707);
    const bumpB = clay.generateClayBumpPixels(32, 707);
    expect(Buffer.compare(Buffer.from(bumpA), Buffer.from(bumpB))).toBe(0);

    const char = clay.createClayCharacter(THREE, { name: 'pip', seed: 301 });
    clay.poseClayCharacter(char, 'walk', 0.02, { fps: 12 });
    const poseA = [char.joints.bodyGroup.position.y, char.joints.leftLeg.rotation.x, char.joints.rightArm.rotation.x];
    clay.poseClayCharacter(char, 'walk', 0.07, { fps: 12 });
    const poseSameBucket = [
      char.joints.bodyGroup.position.y,
      char.joints.leftLeg.rotation.x,
      char.joints.rightArm.rotation.x,
    ];
    expect(poseSameBucket).toEqual(poseA);

    clay.poseClayCharacter(char, 'walk', 0.5, { fps: 12 });
    const poseLater = [
      char.joints.bodyGroup.position.y,
      char.joints.leftLeg.rotation.x,
      char.joints.rightArm.rotation.x,
    ];
    expect(poseLater).not.toEqual(poseA);

    clay.poseClayCharacter(char, 'walk', 0.02, { fps: 12 });
    expect([char.joints.bodyGroup.position.y, char.joints.leftLeg.rotation.x, char.joints.rightArm.rotation.x]).toEqual(
      poseA,
    );
  });

  it('computes noir-comic-2d panel layouts, halftone dots, and rain deterministically', async () => {
    const noir = await import(pathToFileURL(path.join(storyTheaterRuntimeDir(), 'onset-noir-comic.js')).href);

    for (const layout of noir.NOIR_PANEL_LAYOUTS) {
      const land = noir.layoutPanels(1920, 1080, layout);
      const port = noir.layoutPanels(1080, 1920, layout);
      expect(land.length, layout).toBeGreaterThanOrEqual(2);
      expect(port.length, layout).toBeGreaterThanOrEqual(2);
      // 所有分镜格必须留出底部字幕安全区
      for (const p of land) expect(p.bounds.y + p.bounds.h).toBeLessThanOrEqual(1080 * 0.9);
    }

    const dotsA = noir.computeHalftoneDots({ x: 0, y: 0, w: 200, h: 120, spacing: 14 });
    const dotsB = noir.computeHalftoneDots({ x: 0, y: 0, w: 200, h: 120, spacing: 14 });
    expect(dotsA.length).toBeGreaterThan(40);
    expect(dotsA).toEqual(dotsB);

    const rain0 = noir.computeRainStreaks({ x: 0, y: 0, w: 640, h: 360, count: 30, t: 0, seed: 88 });
    const rain1 = noir.computeRainStreaks({ x: 0, y: 0, w: 640, h: 360, count: 30, t: 1.5, seed: 88 });
    const rain0Again = noir.computeRainStreaks({ x: 0, y: 0, w: 640, h: 360, count: 30, t: 0, seed: 88 });
    expect(rain1).not.toEqual(rain0);
    expect(rain0Again).toEqual(rain0);
  });

  it('computes watercolor-storybook-2d cold-press paper, parallax layers, and fireflies deterministically', async () => {
    const wc = await import(pathToFileURL(path.join(storyTheaterRuntimeDir(), 'onset-watercolor-kit.js')).href);

    const paperA = wc.generateColdPressPaperPixels(64, 1984);
    const paperB = wc.generateColdPressPaperPixels(64, 1984);
    expect(Buffer.compare(Buffer.from(paperA), Buffer.from(paperB))).toBe(0);

    const cam0 = wc.evaluateParallaxCamera(0, 6);
    const camMid = wc.evaluateParallaxCamera(3.6, 6);
    const cam0Again = wc.evaluateParallaxCamera(0, 6);
    expect(camMid.zoom).toBeGreaterThan(cam0.zoom);
    expect(camMid.layerTransform(1.0).tx).not.toBe(camMid.layerTransform(0.2).tx);
    expect(cam0Again.layerTransform(0.62)).toEqual(cam0.layerTransform(0.62));

    const ff0 = wc.computeFireflies({ width: 1280, height: 720, count: 20, t: 0, seed: 409 });
    const ff2 = wc.computeFireflies({ width: 1280, height: 720, count: 20, t: 2.2, seed: 409 });
    const ff0Again = wc.computeFireflies({ width: 1280, height: 720, count: 20, t: 0, seed: 409 });
    expect(ff2).not.toEqual(ff0);
    expect(ff0Again).toEqual(ff0);
  });
});
