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

  for (const file of [
    'klipp-three.module.js',
    'line-of-sight.js',
    'los-telemetry.js',
    'camera-builders.js',
    'cutscene-director.js',
  ]) {
    fs.writeFileSync(path.join(tmp, file), rewriteThree(fs.readFileSync(path.join(runtimeDir, 'klipp', file), 'utf8')));
  }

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
    expect(licenseText).toContain('v0.20.1');
    const attributionText = fs.readFileSync(path.join(klippDir, 'ATTRIBUTION.md'), 'utf8');
    expect(attributionText).toContain('@pmndrs/klipp@0.20.1');

    const klippJsFiles = [
      'klipp-three.module.js',
      'line-of-sight.js',
      'los-telemetry.js',
      'camera-builders.js',
      'cutscene-director.js',
    ];
    for (const file of klippJsFiles) {
      const code = fs.readFileSync(path.join(klippDir, file), 'utf8');
      expect(code).not.toMatch(/from\s+['"](?:react|@react-three\/fiber|vue|@tresjs\/core)['"]/);
      expect(code).not.toMatch(/https?:\/\//);
    }

    // 直接放在非 vendor 目录接受 determinism.scan，确认零违规、零豁免
    const scanDir = tempDir('onset-klipp-scan-');
    for (const file of klippJsFiles) {
      fs.copyFileSync(path.join(klippDir, file), path.join(scanDir, file));
    }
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

describe('klipp v0.20.1 Line-of-Sight: Deoccluder, Decollider, ClearShot telemetry, velocity continuity & ImpulseClock', () => {
  it('pulls camera in front of occluder with DeoccluderExtension, recovers when clear, and records telemetry', async () => {
    const { THREE, createCutsceneDirector } = await loadKlippRuntime();

    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const hero = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    hero.position.set(0, 1, 0);

    const wall = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 0.6), new THREE.MeshBasicMaterial());
    wall.name = 'fg-pillar';
    wall.position.set(0, 1, 4); // blocks hero (0,1,0) <-> camera (0,1,10)

    const director = createCutsceneDirector({
      camera: cam,
      fps: 30,
      simFps: 60,
      lineOfSight: {
        enabled: true,
        occluders: [wall],
        deocclude: {
          cameraRadius: 0.25,
          minimumDistanceFromTarget: 0.4,
          dampingWhenOccluded: 0.05,
          damping: 0.08,
        },
      },
      cameras: [
        {
          id: 'hero-cam',
          priority: 10,
          position: [0, 1, 10],
          aim: { type: 'hardLookAt', target: hero },
          fov: 40,
        },
      ],
      onStep: (t: number) => {
        // Wall blocks camera for t in [0.5, 1.8), then moves aside
        wall.position.set(t >= 0.5 && t < 1.8 ? 0 : 20, 1, 4);
      },
    });

    expect(director.klippVersion).toBe('0.20.1');

    // Before wall enters: camera stays at z = 10
    const before = director.seek(0.2);
    expect(before.pose.position[2]).toBeCloseTo(10, 3);
    expect(before.lineOfSight.deoccluders['hero-cam'].occluded).toBe(false);

    // While wall blocks LOS at z = 4 (front face at z = 3.7): camera pulls in front of wall (z < 3.7)
    const occluded = director.seek(1.2);
    expect(occluded.lineOfSight.deoccluders['hero-cam'].occluded).toBe(true);
    expect(occluded.lineOfSight.deoccluders['hero-cam'].pullInDistance).toBeGreaterThan(5);
    expect(occluded.pose.position[2]).toBeLessThan(3.7);
    expect(occluded.pose.position[2]).toBeGreaterThan(0.5);

    // After wall clears at t = 1.8: camera smoothly recovers back toward z = 10
    const recovered = director.seek(3.0);
    expect(recovered.lineOfSight.deoccluders['hero-cam'].occluded).toBe(false);
    expect(recovered.pose.position[2]).toBeGreaterThan(9.8);

    const tel = director.getLineOfSightTelemetry();
    expect(tel.klippVersion).toBe('0.20.1');
    expect(tel.summary.deoccludeActivations).toBeGreaterThanOrEqual(1);
    expect(tel.summary.maxPullInDistance).toBeGreaterThan(5);
    expect(
      tel.events.some(
        (e: { kind: string; strategy: string }) => e.kind === 'deocclude_enter' && e.strategy === 'deoccluder',
      ),
    ).toBe(true);
    expect(
      tel.events.some(
        (e: { kind: string; strategy: string }) => e.kind === 'deocclude_exit' && e.strategy === 'deoccluder',
      ),
    ).toBe(true);
  });

  it('ignores hidden occluder meshes by default and records ClearShot before/after quality telemetry deterministically', async () => {
    const { THREE, createCutsceneDirector } = await loadKlippRuntime();

    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const hero = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    hero.position.set(0, 1, 0);

    const wall = new THREE.Mesh(new THREE.BoxGeometry(3, 4, 0.8), new THREE.MeshBasicMaterial());
    wall.position.set(0, 1, 4);

    const director = createCutsceneDirector({
      camera: cam,
      fps: 30,
      simFps: 60,
      defaultBlend: { style: 'easeInOut', duration: 0.35 },
      lineOfSight: {
        enabled: true,
        occluders: [wall],
        shotQuality: { optimalDistance: 8, nearLimit: 2, farLimit: 20, maxQualityBoost: 0.25 },
      },
      clearShots: [
        {
          id: 'cs-main',
          priority: 20,
          target: hero,
          cameras: [
            { id: 'front', priority: 10, position: [0, 1, 8], target: hero, fov: 36 },
            { id: 'side', priority: 5, position: [8, 1.5, 0], target: hero, fov: 44 },
          ],
        },
      ],
      onStep: (t: number) => {
        // Hidden at t < 0.5 -> visible and blocking for t >= 0.5
        wall.visible = t >= 0.5;
      },
    });

    const f0 = director.seek(0.2);
    expect(f0.activeCamera).toBe('front');
    expect(f0.clearShots['cs-main'].obstructed.front).toBe(false);

    const fBlocked = director.seek(1.2);
    expect(fBlocked.activeCamera).toBe('side');
    expect(fBlocked.clearShots['cs-main'].obstructed.front).toBe(true);
    expect(fBlocked.clearShots['cs-main'].qualities.front).toBeLessThan(fBlocked.clearShots['cs-main'].qualities.side);

    const telA = director.getLineOfSightTelemetry();
    expect(telA.summary.clearShotSwitches).toBeGreaterThanOrEqual(1);
    const sw = telA.events.find((e: { kind: string }) => e.kind === 'clearshot_switch');
    expect(sw).toBeDefined();
    expect(sw.strategy).toBe('clearShot');
    expect(sw.fromCamera).toBe('front');
    expect(sw.toCamera).toBe('side');
    expect(sw.qualityBefore).toBeLessThan(sw.qualityAfter);

    // Out-of-order seek back and forward yields identical telemetry
    director.seek(0.1);
    director.seek(1.2);
    expect(director.getLineOfSightTelemetry()).toEqual(telA);
  });

  it('keeps camera position & velocity continuous when interrupting a blend between moving cameras (v0.20.1)', async () => {
    const { THREE, createCutsceneDirector } = await loadKlippRuntime();

    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const moverA = new THREE.Object3D();
    const moverB = new THREE.Object3D();
    const moverC = new THREE.Object3D();

    const director = createCutsceneDirector({
      camera: cam,
      fps: 30,
      simFps: 60,
      defaultBlend: { style: 'easeInOut', duration: 0.8 },
      cameras: [
        {
          id: 'cam-a',
          priority: 10,
          body: { type: 'follow', target: moverA, offset: [0, 2, 8], damping: 0.05 },
          aim: { type: 'hardLookAt', target: moverA },
        },
        {
          id: 'cam-b',
          priority: 5,
          body: { type: 'follow', target: moverB, offset: [4, 2.5, 6], damping: 0.05 },
          aim: { type: 'hardLookAt', target: moverB },
        },
        {
          id: 'cam-c',
          priority: 2,
          body: { type: 'follow', target: moverC, offset: [-5, 3, 7], damping: 0.05 },
          aim: { type: 'hardLookAt', target: moverC },
        },
      ],
      cues: [
        // Start blending cam-a -> cam-b at t = 0.5s, interrupt mid-blend at t = 0.85s -> cam-c
        { at: 0.5, camera: 'cam-b', priority: 20 },
        { at: 0.85, camera: 'cam-c', priority: 30 },
      ],
      onStep: (t: number) => {
        moverA.position.set(t * 2.0, 1, 0);
        moverB.position.set(2 + Math.cos(t * 1.5) * 1.5, 1, Math.sin(t * 1.5) * 1.5);
        moverC.position.set(-2 + t * 1.2, 1.2, -1);
      },
    });

    // Sample every sim step around the mid-blend interruption (t = 0.70s .. 1.05s)
    const positions: number[][] = [];
    for (let step = 42; step <= 63; step++) {
      positions.push(director.seek(step / 60).pose.position);
    }

    const velocities: [number, number, number][] = [];
    for (let i = 1; i < positions.length; i++) {
      const a = positions[i - 1]!;
      const b = positions[i]!;
      velocities.push([(b[0]! - a[0]!) * 60, (b[1]! - a[1]!) * 60, (b[2]! - a[2]!) * 60]);
    }

    // No teleport jump across the interruption boundary (step 51 = 0.85s -> index 9)
    const maxStepJump = Math.max(...velocities.map((v) => Math.hypot(v[0], v[1], v[2]) / 60));
    expect(maxStepJump).toBeLessThan(0.35);

    // 3D velocity vector change at interruption boundary stays bounded (catches sudden direction reversals too)
    const idxAtCut = 51 - 42;
    const vBefore = velocities[idxAtCut - 1]!;
    const vAt = velocities[idxAtCut]!;
    const dvNorm = Math.hypot(vAt[0] - vBefore[0], vAt[1] - vBefore[1], vAt[2] - vBefore[2]);
    expect(dvNorm).toBeLessThan(2.5);
  });

  it('drives ImpulseField from explicit deterministic simTime clock with zero wall-clock drift', async () => {
    const { THREE, createCutsceneDirector } = await loadKlippRuntime();

    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const hero = new THREE.Object3D();
    hero.position.set(0, 1, 0);

    const director = createCutsceneDirector({
      camera: cam,
      fps: 30,
      simFps: 60,
      cameras: [
        {
          id: 'main',
          priority: 10,
          position: [0, 2, 8],
          aim: { type: 'hardLookAt', target: hero },
          impulseListener: { gain: 1.0 },
        },
      ],
      cues: [
        {
          at: 0.5,
          impulse: { position: [0, 2, 8], direction: [0, 1.2, 0], shape: 'bump', duration: 0.4 },
        },
      ],
    });

    const before = director.seek(0.25).pose;
    const peak = director.seek(0.62).pose;
    const after = director.seek(1.2).pose;

    expect(peak.position[1]).toBeGreaterThan(before.position[1] + 0.3);
    expect(after.position[1]).toBeCloseTo(before.position[1], 4);

    // Out-of-order replay matches bit-for-bit
    expect(director.seek(0.62).pose).toEqual(peak);
    expect(director.seek(0.25).pose).toEqual(before);
  });

  it('keeps camera above terrain mesh using DecolliderExtension and records decollider telemetry', async () => {
    const { THREE, createCutsceneDirector } = await loadKlippRuntime();

    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const hero = new THREE.Object3D();
    hero.position.set(0, 2, 0);

    // Flat floor slab at y = 0 (top surface at y = 0.5)
    const ground = new THREE.Mesh(new THREE.BoxGeometry(30, 1, 30), new THREE.MeshBasicMaterial());
    ground.position.set(0, 0, 0);

    const director = createCutsceneDirector({
      camera: cam,
      fps: 30,
      simFps: 60,
      lineOfSight: {
        enabled: true,
        terrain: [ground],
        decollide: { cameraRadius: 0.4 },
      },
      cameras: [
        {
          id: 'low-cam',
          priority: 10,
          body: { type: 'follow', target: hero, offset: [0, -2.5, 6], damping: 0 },
          aim: { type: 'hardLookAt', target: hero },
        },
      ],
    });

    // Target is at y = 2 with offset y = -2.5 (raw camera y = -0.5, below top of floor y = 0.5).
    // Decollider lifts camera above terrain surface (y >= 0.5 + cameraRadius = 0.9).
    const state = director.seek(0.2);
    expect(state.pose.position[1]).toBeGreaterThanOrEqual(0.85);
    expect(state.lineOfSight.decolliders['low-cam'].lift).toBeGreaterThan(1.0);
    expect(director.getLineOfSightTelemetry().summary.decollideActivations).toBeGreaterThanOrEqual(1);
  });

  it('scopes auto-ignore per subject, respects ancestor visibility, preserves holdSeconds occlusion bypass, rotationComposer local offset & actual deoccluder quality telemetry', async () => {
    const { THREE, createCutsceneDirector } = await loadKlippRuntime();

    // 1. Two ClearShot groups watching A and B where B physically blocks A's primary camera:
    // B must NOT be globally ignored for group A!
    const cam1 = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const actorA = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    actorA.position.set(0, 1, 0);
    const actorB = new THREE.Mesh(new THREE.BoxGeometry(3, 3, 1), new THREE.MeshBasicMaterial());
    actorB.position.set(0, 1, 4); // right between A's front cam (0,1,8) and actorA (0,1,0)

    const dirMulti = createCutsceneDirector({
      camera: cam1,
      obstacles: [actorA, actorB],
      clearShots: [
        {
          id: 'grp-a',
          priority: 20,
          target: actorA,
          cameras: [
            { id: 'a-front', priority: 10, position: [0, 1, 8], target: actorA },
            { id: 'a-side', priority: 5, position: [8, 1, 0], target: actorA },
          ],
        },
        {
          id: 'grp-b',
          priority: 5,
          active: false,
          target: actorB,
          cameras: [{ id: 'b-front', priority: 10, position: [0, 1, 12], target: actorB }],
        },
      ],
    });
    const resMulti = dirMulti.seek(0);
    expect(resMulti.clearShots['grp-a'].obstructed['a-front']).toBe(true);
    expect(resMulti.clearShots['grp-a'].winner).toBe('a-side');

    // 2. Ancestor visibility: parentGroup.visible = false hides wall even when wall.visible === true
    const cam2 = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const parentGroup = new THREE.Group();
    parentGroup.visible = false;
    const hiddenChildWall = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 1), new THREE.MeshBasicMaterial());
    hiddenChildWall.visible = true;
    hiddenChildWall.position.set(0, 1, 4);
    parentGroup.add(hiddenChildWall);

    const dirAncestor = createCutsceneDirector({
      camera: cam2,
      obstacles: [hiddenChildWall],
      clearShots: [
        {
          id: 'grp-anc',
          priority: 20,
          target: actorA,
          cameras: [
            { id: 'anc-front', priority: 10, position: [0, 1, 8], target: actorA },
            { id: 'anc-side', priority: 5, position: [8, 1, 0], target: actorA },
          ],
        },
      ],
    });
    expect(dirAncestor.seek(0).clearShots['grp-anc'].obstructed['anc-front']).toBe(false);
    expect(dirAncestor.seek(0).clearShots['grp-anc'].winner).toBe('anc-front');

    // 3. Legacy holdSeconds: allows immediate switch when current winner becomes occluded at t=0.5s (< holdSeconds=3)
    const cam3 = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const movingWall = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 1), new THREE.MeshBasicMaterial());
    const dirHold = createCutsceneDirector({
      camera: cam3,
      obstacles: [movingWall],
      clearShots: [
        {
          id: 'grp-hold',
          priority: 20,
          holdSeconds: 3,
          target: actorA,
          cameras: [
            { id: 'h-front', priority: 10, position: [0, 1, 8], target: actorA },
            { id: 'h-side', priority: 5, position: [8, 1, 0], target: actorA },
          ],
        },
      ],
      onStep: (t: number) => {
        movingWall.position.set(t >= 0.5 ? 0 : 20, 1, 4);
      },
    });
    expect(dirHold.seek(0.2).activeCamera).toBe('h-front');
    expect(dirHold.seek(0.6).activeCamera).toBe('h-side');

    // 4. rotationComposer preserves target-local targetOffset rotation
    const cam4 = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const rotatedTarget = new THREE.Object3D();
    rotatedTarget.position.set(0, 0, 0);
    rotatedTarget.rotation.set(0, Math.PI / 2, 0); // local +X maps to world -Z
    rotatedTarget.updateMatrixWorld(true);
    const dirRot = createCutsceneDirector({
      camera: cam4,
      cameras: [
        {
          id: 'rc',
          priority: 10,
          position: [0, 0, 10],
          aim: { type: 'rotationComposer', target: rotatedTarget, targetOffset: [2, 0, 0], damping: 0 },
        },
      ],
    });
    const dirRotZero = createCutsceneDirector({
      camera: new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200),
      cameras: [
        {
          id: 'rc0',
          priority: 10,
          position: [0, 0, 10],
          aim: { type: 'rotationComposer', target: rotatedTarget, targetOffset: [0, 0, 0], damping: 0 },
        },
      ],
    });
    // Local +X rotated 90 deg around Y points along world -Z, collinear with camera at (0,0,10) -> same look dir!
    // (World-axis addition would aim at (+2, 0, 0), producing a non-zero Y yaw.)
    const qRot = dirRot.seek(0.1).pose.quaternion;
    const qZero = dirRotZero.seek(0.1).pose.quaternion;
    expect(qRot[1]).toBeCloseTo(qZero[1]!, 3);

    // 5. Deoccluder telemetry uses actual observed qualityBefore/qualityAfter (no hardcoded 1 when minimumOcclusionTime delays pull-in)
    const cam5 = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const delayWall = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 1), new THREE.MeshBasicMaterial());
    const dirDelay = createCutsceneDirector({
      camera: cam5,
      lineOfSight: {
        enabled: true,
        occluders: [delayWall],
        deocclude: { minimumOcclusionTime: 1.0, dampingWhenOccluded: 0.05 },
      },
      cameras: [{ id: 'd-cam', priority: 10, position: [0, 1, 10], aim: { type: 'hardLookAt', target: actorA } }],
      onStep: (t: number) => {
        delayWall.position.set(t >= 0.2 ? 0 : 20, 1, 4);
      },
    });
    dirDelay.seek(0.3);
    const enterEvt = dirDelay
      .getLineOfSightTelemetry()
      .events.find((e: { kind: string }) => e.kind === 'deocclude_enter');
    expect(enterEvt).toBeDefined();
    expect(enterEvt.qualityBefore).toBeCloseTo(1, 4);
    expect(enterEvt.qualityAfter).toBeCloseTo(0.8, 4);
  });
});
