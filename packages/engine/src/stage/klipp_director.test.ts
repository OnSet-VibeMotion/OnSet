import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';
import * as determinism from '../determinism';
import * as scene from '../scene';
import { prepareResources } from '../scene/resources';
import { promoteStage, StageContractFile, StageReadmeFile } from './index';

const temps: string[] = [];
function tempDir(prefix = 'onset-klipp-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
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

async function loadKlippRuntime() {
  const tmp = tempDir('onset-klipp-mod-');
  const runtimeDir = path.join(assetsBase(), 'assets', 'runtime');
  const threeURL = pathToFileURL(path.join(runtimeDir, 'three', 'three.module.js')).href;
  const rewriteThree = (src: string) =>
    src.replaceAll('"three"', JSON.stringify(threeURL)).replaceAll("'three'", JSON.stringify(threeURL));

  fs.writeFileSync(
    path.join(tmp, 'klipp-three.module.js'),
    rewriteThree(fs.readFileSync(path.join(runtimeDir, 'klipp', 'klipp-three.module.js'), 'utf8')),
  );
  fs.writeFileSync(
    path.join(tmp, 'cutscene-director.js'),
    rewriteThree(fs.readFileSync(path.join(runtimeDir, 'klipp', 'cutscene-director.js'), 'utf8')),
  );

  // biome-ignore lint/suspicious/noExplicitAny: dynamic ESM runtime test loader
  const THREE = (await import(threeURL)) as any;
  // biome-ignore lint/suspicious/noExplicitAny: dynamic ESM runtime test loader
  const directorMod = (await import(pathToFileURL(path.join(tmp, 'cutscene-director.js')).href)) as any;
  return { THREE, ...directorMod };
}

describe('klipp runtime packaging & determinism invariants', () => {
  it('maintains the single three.module.js invariant, MIT attribution, zero React/R3F, and clean determinism.scan', () => {
    const assetsDir = path.join(assetsBase(), 'assets');
    const allAssets = walkFiles(assetsDir).map((f) => path.relative(assetsDir, f).replace(/\\/g, '/'));
    const threeBundles = allAssets.filter((rel) => path.basename(rel) === 'three.module.js');
    expect(threeBundles).toEqual(['runtime/three/three.module.js']);

    const klippDir = path.join(assetsDir, 'runtime', 'klipp');
    expect(fs.existsSync(path.join(klippDir, 'LICENSE'))).toBe(true);
    expect(fs.existsSync(path.join(klippDir, 'ATTRIBUTION.md'))).toBe(true);
    const licenseText = fs.readFileSync(path.join(klippDir, 'LICENSE'), 'utf8');
    expect(licenseText).toContain('MIT License');
    expect(licenseText).toContain('@pmndrs/klipp');

    for (const file of ['klipp-three.module.js', 'cutscene-director.js']) {
      const code = fs.readFileSync(path.join(klippDir, file), 'utf8');
      expect(code).not.toMatch(/from\s+['"](?:react|@react-three\/fiber|vue|@tresjs\/core)['"]/);
      expect(code).not.toMatch(/https?:\/\//);
    }

    // 直接放在非 vendor 目录接受 determinism.scan，确认零违规、零豁免
    const scanDir = tempDir('onset-klipp-scan-');
    fs.copyFileSync(path.join(klippDir, 'klipp-three.module.js'), path.join(scanDir, 'klipp-three.module.js'));
    fs.copyFileSync(path.join(klippDir, 'cutscene-director.js'), path.join(scanDir, 'cutscene-director.js'));
    fs.writeFileSync(
      path.join(scanDir, 'index.html'),
      '<!doctype html><script type="module">import "./cutscene-director.js";</script>',
    );
    const report = determinism.scan(scanDir);
    expect(report.ok, JSON.stringify(report.findings)).toBe(true);
    expect(report.findings).toEqual([]);
    expect(report.allowed ?? []).toEqual([]);
  });

  it('auto-mounts vendor/klipp runtime for threejs shared stage shots', () => {
    const root = fs.realpathSync(tempDir('onset-klipp-stage-'));
    fs.writeFileSync(path.join(root, 'onset.conf'), 'RENDERER=codex\n');
    const s1 = path.join(root, 'scenes', 'scene-001');
    const s2 = path.join(root, 'scenes', 'scene-002');
    for (const [dir, id, stage] of [
      [s1, 'scene-001', { stage_id: 'arena', role: 'master', camera: 'wide' }],
      [s2, 'scene-002', { stage_id: 'arena', role: 'shot', camera: 'closeup' }],
    ] as const) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'transcription.srt'), '1\n00:00:00,000 --> 00:00:02,000\nhi\n');
      fs.writeFileSync(path.join(dir, 'frame.md'), '---\ncanvas: {width_px: 1920, height_px: 1080, fps: 30}\n---\n');
      fs.writeFileSync(
        path.join(dir, 'scene.json'),
        JSON.stringify({
          id,
          duration_seconds: 2,
          output: 'out.mp4',
          transcript: 'transcription.srt',
          text: 'hi',
          stage,
        }),
      );
    }
    const exp = path.join(s1, 'export', 'stage-arena');
    fs.mkdirSync(exp, { recursive: true });
    fs.writeFileSync(
      path.join(exp, StageContractFile),
      JSON.stringify({
        schema: 1,
        id: 'arena',
        engine: 'threejs',
        entry: 'stage.mjs',
        world_seed: 1,
        actors: [{ id: 'hero' }],
        cameras: [
          { id: 'wide', position: [0, 4, 12], target: [0, 1, 0], fov: 42 },
          { id: 'closeup', position: [2, 2, 5], target: [0, 1, 0], fov: 34 },
        ],
        lighting: { preset: 'studio' },
        shared_runtimes: ['three', 'onset-fx'],
      }),
    );
    fs.writeFileSync(path.join(exp, StageReadmeFile), '# Arena\n');
    fs.writeFileSync(path.join(exp, 'stage.mjs'), 'export function createStage() { return {}; }\n');
    promoteStage(root, s1, 'arena');

    const shot = scene.load(s2);
    prepareResources(shot, {});
    expect(fs.existsSync(path.join(s2, 'vendor', 'klipp', 'klipp-three.module.js'))).toBe(true);
    expect(fs.existsSync(path.join(s2, 'vendor', 'klipp', 'cutscene-director.js'))).toBe(true);
  });
});

describe('klipp CutsceneDirector: VirtualCamera priority blending, rigs, ClearShot & out-of-order hf-seek', () => {
  it('blends smoothly between VirtualCameras by priority and supports FollowBody, GroupFraming, and Confiner', async () => {
    const { THREE, createCutsceneDirector } = await loadKlippRuntime();

    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const heroA = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    const heroB = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    heroA.position.set(-1.5, 1, 0);
    heroB.position.set(1.5, 1, 0);

    const director = createCutsceneDirector({
      camera: cam,
      fps: 30,
      simFps: 60,
      defaultBlend: { style: 'easeInOut', duration: 0.6 },
      cameras: [
        {
          id: 'follow-cam',
          priority: 10,
          body: { type: 'follow', target: heroA, offset: [0, 3, 10], damping: 0.25 },
          aim: { type: 'hardLookAt', target: heroA },
          confiner: { box: { min: [-6, 0.5, -12], max: [6, 8, 9.5] }, slowingDistance: 0.5 },
          fov: 42,
        },
        {
          id: 'group-cam',
          priority: 5,
          position: [0, 2.5, 8],
          aim: { type: 'hardLookAt', target: [0, 1, 0] },
          groupFraming: {
            members: [
              { target: heroA, radius: 1.0 },
              { target: heroB, radius: 1.0 },
            ],
            padding: 0.15,
            damping: 0.15,
          },
          fov: 36,
        },
      ],
      cues: [{ at: 1.0, camera: 'group-cam', priority: 25 }],
      onStep: (t: number) => {
        heroA.position.set(-1.5 + t * 1.2, 1, 0);
        heroB.position.set(1.5 + Math.sin(t) * 0.5, 1, 0);
      },
    });

    const f0 = director.seekFrame(0);
    expect(f0.activeCamera).toBe('follow-cam');
    // Confiner clamps Z <= 9.5 even though offset requests Z = 10
    expect(f0.pose.position[2]).toBeLessThanOrEqual(9.5001);

    const f24 = director.seekFrame(24);
    expect(f24.activeCamera).toBe('follow-cam');
    expect(f24.pose.position[0]).toBeGreaterThan(f0.pose.position[0]);

    // Mid-blend at t = 1.3s (frame 39): blending between follow-cam (fov 42) and group-cam (fov 36)
    const f39 = director.seekFrame(39);
    expect(f39.activeCamera).toBe('group-cam');
    expect(f39.isBlending).toBe(true);
    expect(f39.pose.fov).toBeGreaterThan(36);
    expect(f39.pose.fov).toBeLessThan(42);

    // Settled at frame 75 (t = 2.5s)
    const f75 = director.seekFrame(75);
    expect(f75.activeCamera).toBe('group-cam');
    expect(f75.liveCamera).toBe('group-cam');
    expect(f75.isBlending).toBe(false);
    expect(f75.pose.fov).toBeCloseTo(36, 4);
  });

  it('switches ClearShot camera away from occluded primary LOS and blends back once clear', async () => {
    const { THREE, createCutsceneDirector } = await loadKlippRuntime();

    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const hero = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    hero.name = 'hero';
    hero.position.set(0, 1, 0);

    const wall = new THREE.Mesh(new THREE.BoxGeometry(3, 4, 0.8), new THREE.MeshBasicMaterial());
    wall.name = 'occluder-wall';
    wall.position.set(0, 1, 4); // directly between front (0,1,8) and hero (0,1,0)

    const director = createCutsceneDirector({
      camera: cam,
      fps: 30,
      simFps: 60,
      defaultBlend: { style: 'easeInOut', duration: 0.4 },
      obstacles: [wall, hero], // target passed in obstacles too — must NOT self-occlude!
      clearShots: [
        {
          id: 'main-cs',
          priority: 20,
          target: hero,
          cameras: [
            { id: 'cs-primary', priority: 10, position: [0, 1, 8], aim: { type: 'hardLookAt', target: hero }, fov: 35 },
            { id: 'cs-flank', priority: 6, position: [8, 2, 0], aim: { type: 'hardLookAt', target: hero }, fov: 44 },
            { id: 'cs-high', priority: 2, position: [0, 9, 6], aim: { type: 'hardLookAt', target: hero }, fov: 50 },
          ],
        },
      ],
      onStep: (t: number) => {
        // Wall blocks primary for t < 1.5s, moves aside for t >= 1.5s
        wall.position.set(t < 1.5 ? 0 : 15, 1, 4);
      },
    });

    const atStart = director.seekFrame(0);
    expect(atStart.clearShots['main-cs'].obstructed['cs-primary']).toBe(true);
    expect(atStart.clearShots['main-cs'].obstructed['cs-flank']).toBe(false);
    expect(atStart.clearShots['main-cs'].winner).toBe('cs-flank');
    expect(atStart.activeCamera).toBe('cs-flank');
    expect(atStart.pose.fov).toBeCloseTo(44, 4);

    // After wall moves out of the way (frame 45 -> t=1.5s, settled by frame 75 -> t=2.5s)
    const atMid = director.seekFrame(51);
    expect(atMid.clearShots['main-cs'].obstructed['cs-primary']).toBe(false);
    expect(atMid.clearShots['main-cs'].winner).toBe('cs-primary');
    expect(atMid.isBlending).toBe(true);

    const atEnd = director.seekFrame(75);
    expect(atEnd.activeCamera).toBe('cs-primary');
    expect(atEnd.liveCamera).toBe('cs-primary');
    expect(atEnd.pose.fov).toBeCloseTo(35, 4);
    expect(atEnd.pose.position[2]).toBeCloseTo(8, 3);
  });

  it('produces bit-identical camera poses under out-of-order hf-seek [90, 0, 45, 90, 12, 45]', async () => {
    const { THREE, createCutsceneDirector } = await loadKlippRuntime();

    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const hero = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(2.5, 4, 1), new THREE.MeshBasicMaterial());
    pillar.name = 'moving-pillar';

    const director = createCutsceneDirector({
      camera: cam,
      fps: 30,
      simFps: 60,
      defaultBlend: { style: 'easeInOut', duration: 0.5 },
      obstacles: [pillar],
      clearShots: [
        {
          id: 'hero-cs',
          priority: 20,
          target: hero,
          cameras: [
            {
              id: 'follow-front',
              priority: 10,
              body: { type: 'follow', target: hero, offset: [0, 2, 8], damping: 0.3 },
              aim: { type: 'hardLookAt', target: hero },
              fov: 38,
            },
            {
              id: 'orbit-side',
              priority: 5,
              body: { type: 'follow', target: hero, offset: [7, 3, 2], damping: 0.2 },
              aim: { type: 'hardLookAt', target: hero },
              fov: 46,
            },
          ],
        },
      ],
      onStep: (t: number) => {
        hero.position.set(Math.sin(t * 1.3) * 2.0, 1 + Math.cos(t * 0.8) * 0.3, 0);
        // Pillar sweeps across front LOS between t=0.6s and t=2.0s
        pillar.position.set(t >= 0.6 && t <= 2.0 ? hero.position.x : 20, 1.5, 4);
      },
    });

    // Establish sequential reference snapshots
    const ref: Record<number, ReturnType<typeof director.getPose>> = {};
    for (const f of [0, 12, 45, 90]) {
      ref[f] = director.seekFrame(f).pose;
    }
    // Sanity check that the camera actually moved across frames
    expect(ref[90]).not.toEqual(ref[0]);
    expect(ref[45]).not.toEqual(ref[12]);

    // Out-of-order seek sequence required by Wave 4-C determinism invariant
    const sequence = [90, 0, 45, 90, 12, 45];
    for (const f of sequence) {
      const actual = director.seekFrame(f).pose;
      expect(actual.position, `frame ${f} position`).toEqual(ref[f]!.position);
      expect(actual.quaternion, `frame ${f} quaternion`).toEqual(ref[f]!.quaternion);
      expect(actual.fov, `frame ${f} fov`).toBe(ref[f]!.fov);
    }
  });
});
