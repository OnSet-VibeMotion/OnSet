// motion-kit 全库确定性、零重叠、四元数无万向节死锁与源码扫描门禁测试（供 Paper #2 E3 复用）。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as assets from '../assets';
import * as determinism from '../determinism';
import { MotionKitSkillName, motionKitLibraryFiles } from './skills';
import { tempDir } from './testsupport';

const skillDir = path.resolve(__dirname, '../../../../assets/shared/.agents/skills', MotionKitSkillName);
const outOfOrderFrames = [90, 0, 45, 90, 12, 45];

interface GameFeelModule {
  springWithVelocity: (
    frame: number,
    startFrame?: number,
    options?: Record<string, unknown>,
  ) => {
    value: number;
    velocity: number;
    settled: boolean;
  };
  spring2D: (
    frame: number,
    startFrame: number,
    from: unknown,
    to: unknown,
    options?: Record<string, unknown>,
  ) => {
    x: number;
    y: number;
    vx: number;
    vy: number;
    speed: number;
    angle: number;
    settled: boolean;
  };
  squashStretch: (
    velocity: unknown,
    options?: Record<string, unknown>,
  ) => {
    sx: number;
    sy: number;
    scaleX: number;
    scaleY: number;
    angle: number;
    area: number;
  };
  hitstopTime: (
    frame: number,
    hits?: unknown[],
  ) => {
    frame: number;
    frozen: boolean;
    hitIndex: number;
    hitProgress: number;
    totalFrozenFrames: number;
  };
  cameraShake: (
    frame: number,
    triggers?: unknown,
    options?: Record<string, unknown>,
  ) => {
    x: number;
    y: number;
    rotDeg: number;
    trauma: number;
    shake: number;
  };
  verletRope: (options?: Record<string, unknown>) => {
    atFrame: (frame: number) => Array<{ x: number; y: number }>;
    reset: () => void;
    toSVGPath: (pts: Array<{ x: number; y: number }>) => string;
  };
  followChain: (options?: Record<string, unknown>) => {
    atFrame: (frame: number) => Array<{ x: number; y: number; vx: number; vy: number }>;
    reset: () => void;
  };
}

interface VirtualCameraLike {
  position: number[];
  target: number[];
  up: number[];
  fov: number;
  zoom: number;
  roll: number;
  getQuaternion: () => number[];
  toState: () => Record<string, unknown>;
}

interface CameraRigModule {
  VirtualCamera: new (opts?: Record<string, unknown>) => VirtualCameraLike;
  quatFromLookAt: (pos: number[], target: number[], up?: number[], roll?: number) => number[];
  quatSlerp: (q0: number[], q1: number[], t: number) => number[];
  catmullRomSpline: (
    points: unknown[],
    options?: Record<string, unknown>,
  ) => {
    at: (u: number) => number[];
    tangent: (u: number) => number[];
    length: number;
  };
  dollyTrack: (options?: Record<string, unknown>) => {
    atFrame: (frame: number) => VirtualCameraLike;
    atTime: (t: number) => VirtualCameraLike;
    checkContinuity: (opts?: Record<string, unknown>) => { ok: boolean; issues: unknown[] };
  };
  blendCameras: (
    a: VirtualCameraLike,
    b: VirtualCameraLike,
    t: number,
    options?: Record<string, unknown>,
  ) => VirtualCameraLike;
  composerFrame: (
    box: Record<string, number>,
    options?: Record<string, unknown>,
  ) => {
    x: number;
    y: number;
    zoom: number;
    targetRect: Record<string, number>;
    camera: VirtualCameraLike;
  };
  applyToDOM: (
    el: { style: Record<string, string> },
    cam: VirtualCameraLike,
    options?: Record<string, unknown>,
  ) => string;
  applyToThree: (threeCam: Record<string, unknown>, cam: VirtualCameraLike, options?: Record<string, unknown>) => void;
}

interface ProcLayoutModule {
  poissonDisc: (options?: Record<string, unknown>) => Array<{ x: number; y: number; r: number }>;
  forceRelax: <T extends Record<string, unknown>>(
    items: T[],
    options?: Record<string, unknown>,
  ) => Array<T & { x: number; y: number; width: number; height: number; r: number }>;
  createBoids: (options?: Record<string, unknown>) => {
    atFrame: (
      frame: number,
    ) => Array<{ x: number; y: number; z: number; vx: number; vy: number; vz: number; speed: number; angle: number }>;
    reset: () => void;
  };
  boidsAtFrame: (frame: number, options?: Record<string, unknown>) => Array<Record<string, number>>;
  lSystem: (options?: Record<string, unknown>) => {
    segments: Array<Record<string, number>>;
    totalSegments: number;
    toSVGPath: () => string;
  };
  curlField: (x: number, y: number, options?: Record<string, unknown>) => { vx: number; vy: number };
}

let gameFeel: GameFeelModule;
let cameraRig: CameraRigModule;
let procLayout: ProcLayoutModule;

beforeAll(async () => {
  gameFeel = (await import(pathToFileURL(path.join(skillDir, 'game-feel.js')).href)) as GameFeelModule;
  cameraRig = (await import(pathToFileURL(path.join(skillDir, 'camera-rig.js')).href)) as CameraRigModule;
  procLayout = (await import(pathToFileURL(path.join(skillDir, 'proc-layout.js')).href)) as ProcLayoutModule;
});

describe('motion-kit hygiene & determinism.scan gate', () => {
  it('passes determinism.scan with 0 findings, 0 exemptions, and stays <= 380 lines per file', () => {
    const dir = tempDir();
    const shared = assets.shared();
    for (const rel of motionKitLibraryFiles) {
      const content = shared.readText(`.agents/skills/${MotionKitSkillName}/${rel}`);
      const lineCount = content.endsWith('\n') ? content.split('\n').length - 1 : content.split('\n').length;
      expect(lineCount, `${rel} exceeds 380 lines`).toBeLessThanOrEqual(380);
      // 防止触发 HyperFrames lint 的「建了时间线却没注册」误报。
      expect(content, `${rel} must not mention gsap.timeline`).not.toContain('gsap.timeline');
      expect(content, `${rel} must not mention window.__timelines`).not.toContain('window.__timelines');
      fs.writeFileSync(path.join(dir, rel), content, 'utf8');
    }
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      [
        '<!doctype html><html><body>',
        '<div data-composition-id="main" data-start="0" data-duration="3" data-width="1920" data-height="1080"></div>',
        '<script type="module">',
        "import { spring2D, verletRope } from './game-feel.js';",
        "import { VirtualCamera, dollyTrack } from './camera-rig.js';",
        "import { poissonDisc, forceRelax, createBoids } from './proc-layout.js';",
        'void [spring2D, verletRope, VirtualCamera, dollyTrack, poissonDisc, forceRelax, createBoids];',
        '</script></body></html>',
      ].join('\n'),
      'utf8',
    );
    const report = determinism.scan(dir);
    expect(report.ok, determinism.problems(report).join('\n')).toBe(true);
    expect(report.findings).toEqual([]);
    expect(report.allowed ?? []).toEqual([]);
    for (const rel of motionKitLibraryFiles) {
      expect(report.files, `${rel} was not scanned`).toContain(rel);
      expect(report.skipped ?? [], `${rel} must not be skipped as vendored`).not.toContain(rel);
    }
  });
});

describe('motion-kit E3 out-of-order seek bit-for-bit determinism', () => {
  it('game-feel primitives produce bit-identical results across [90, 0, 45, 90, 12, 45]', () => {
    const hits = [
      { atFrame: 20, durationFrames: 5 },
      { atFrame: 60, durationFrames: 4 },
    ];
    const triggers = [
      { atFrame: 20, trauma: 0.85, decay: 0.04 },
      { atFrame: 60, trauma: 0.7, decay: 0.05 },
    ];
    const ropeOpts = {
      points: 10,
      length: 200,
      fps: 30,
      anchor: (t: number) => [300 + Math.sin(t * 3) * 40, 100],
      wind: (t: number, idx: number) => [Math.cos(t * 2 + idx * 0.4) * 180, 0],
    };
    const chainOpts = {
      count: 6,
      spacing: 24,
      fps: 30,
      target: (t: number) => [400 + Math.cos(t * 4) * 120, 300 + Math.sin(t * 2.5) * 80],
    };

    // Baseline sequential forward evaluation 0..90
    const seqRope = gameFeel.verletRope(ropeOpts);
    const seqChain = gameFeel.followChain(chainOpts);
    const baseline = new Map<number, unknown>();
    for (let f = 0; f <= 90; f++) {
      baseline.set(f, {
        spUnder: gameFeel.springWithVelocity(f, 5, { duration: 0.6, bounce: 0.3, from: 0, to: 100, fps: 30 }),
        spCrit: gameFeel.springWithVelocity(f, 5, { duration: 0.6, bounce: 0, from: 0, to: 100, fps: 30 }),
        spOver: gameFeel.springWithVelocity(f, 5, { duration: 0.6, bounce: -0.4, from: 0, to: 100, fps: 30 }),
        sp2d: gameFeel.spring2D(f, 8, [10, 20], [500, 320], { duration: 0.5, bounce: 0.25, fps: 30 }),
        hit: gameFeel.hitstopTime(f, hits),
        shake: gameFeel.cameraShake(f, triggers, { seed: 'e3-shake' }),
        rope: seqRope.atFrame(f),
        chain: seqChain.atFrame(f),
      });
    }

    // Out-of-order seek on shared stateful instances
    const randRope = gameFeel.verletRope(ropeOpts);
    const randChain = gameFeel.followChain(chainOpts);
    for (const f of outOfOrderFrames) {
      const got = {
        spUnder: gameFeel.springWithVelocity(f, 5, { duration: 0.6, bounce: 0.3, from: 0, to: 100, fps: 30 }),
        spCrit: gameFeel.springWithVelocity(f, 5, { duration: 0.6, bounce: 0, from: 0, to: 100, fps: 30 }),
        spOver: gameFeel.springWithVelocity(f, 5, { duration: 0.6, bounce: -0.4, from: 0, to: 100, fps: 30 }),
        sp2d: gameFeel.spring2D(f, 8, [10, 20], [500, 320], { duration: 0.5, bounce: 0.25, fps: 30 }),
        hit: gameFeel.hitstopTime(f, hits),
        shake: gameFeel.cameraShake(f, triggers, { seed: 'e3-shake' }),
        rope: randRope.atFrame(f),
        chain: randChain.atFrame(f),
      };
      expect(got, `frame ${f} drifted under out-of-order seek`).toStrictEqual(baseline.get(f));
    }

    // Volume-preserving squash & stretch invariant: sx * sy === 1
    for (const vel of [0, 300, [800, -400], { vx: -1200, vy: 600 }]) {
      const s = gameFeel.squashStretch(vel);
      expect(Math.abs(s.sx * s.sy - 1)).toBeLessThan(1e-12);
    }
    const landed = gameFeel.squashStretch(0, { impact: 0.75, axis: 'y' });
    expect(landed.sy).toBeLessThan(1);
    expect(landed.sx).toBeGreaterThan(1);
    expect(Math.abs(landed.sx * landed.sy - 1)).toBeLessThan(1e-12);

    // Hitstop freezes time cleanly and resumes without skipping frames
    expect(gameFeel.hitstopTime(19, hits)).toMatchObject({ frame: 19, frozen: false });
    expect(gameFeel.hitstopTime(20, hits)).toMatchObject({ frame: 20, frozen: true });
    expect(gameFeel.hitstopTime(24, hits)).toMatchObject({ frame: 20, frozen: true });
    expect(gameFeel.hitstopTime(25, hits)).toMatchObject({ frame: 20, frozen: false, totalFrozenFrames: 5 });
    expect(gameFeel.hitstopTime(26, hits)).toMatchObject({ frame: 21, frozen: false });

    // Start frame preserves initialVelocity while pre-start remains 0
    expect(gameFeel.springWithVelocity(9, 10, { initialVelocity: 300 })).toEqual({
      value: 0,
      velocity: 0,
      settled: false,
    });
    expect(gameFeel.springWithVelocity(10, 10, { initialVelocity: 300 })).toEqual({
      value: 0,
      velocity: 300,
      settled: false,
    });
    expect(gameFeel.spring2D(10, 10, [0, 0], [100, 0], { initialVelocity: [300, -100] })).toMatchObject({
      vx: 300,
      vy: -100,
    });
  });

  it('boids, lSystem, noise2D/fbm2D/curlField, and dollyTrack are bit-identical across [90, 0, 45, 90, 12, 45]', () => {
    const boidsOpts = { count: 24, is3D: true, bounds: { min: [-6, -4, -6], max: [6, 4, 6] }, seed: 77, fps: 30 };
    const seqBoids = procLayout.createBoids(boidsOpts);
    const track = cameraRig.dollyTrack({
      points: [
        [0, 3, 12],
        [6, 4, 8],
        [4, 2.5, 2],
        [-3, 3.2, 6],
      ],
      lookAt: [0, 0.5, 0],
      duration: 3,
      fps: 30,
    });
    expect(track.checkContinuity().ok).toBe(true);

    const baseline = new Map<number, unknown>();
    for (let f = 0; f <= 90; f++) {
      const g = f / 90;
      baseline.set(f, {
        boids: seqBoids.atFrame(f),
        cam: track.atFrame(f).toState(),
        tree: procLayout.lSystem({ iterations: 3, growth: g, seed: 9 }).segments,
        curl: procLayout.curlField(f * 0.03, f * 0.02, { seed: 5, octaves: 3 }),
      });
    }

    const randBoids = procLayout.createBoids(boidsOpts);
    for (const f of outOfOrderFrames) {
      const g = f / 90;
      const got = {
        boids: randBoids.atFrame(f),
        cam: track.atFrame(f).toState(),
        tree: procLayout.lSystem({ iterations: 3, growth: g, seed: 9 }).segments,
        curl: procLayout.curlField(f * 0.03, f * 0.02, { seed: 5, octaves: 3 }),
      };
      expect(got, `frame ${f} drifted under out-of-order seek`).toStrictEqual(baseline.get(f));
    }
    expect(procLayout.boidsAtFrame(45, boidsOpts)).toStrictEqual((baseline.get(45) as { boids: unknown }).boids);
  });
});

describe('motion-kit proc-layout 0-overlap guarantees', () => {
  it('poissonDisc produces 0 circle overlaps and respects safeRect + exclusion boxes', () => {
    const safe = { left: 96, top: 80, right: 1824, bottom: 860, width: 1728, height: 780 };
    const titleBox = { left: 600, top: 340, right: 1320, bottom: 520 };
    const subBox = { left: 120, top: 840, right: 1800, bottom: 1020 };
    const minDist = 110;
    const pad = 20;
    const pts = procLayout.poissonDisc({
      rect: safe,
      minDist,
      padding: pad,
      maxPoints: 60,
      seed: 2026,
      exclude: [titleBox, subBox],
      excludeMargin: 30,
    });
    expect(pts.length).toBeGreaterThan(15);

    let circleOverlaps = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      expect(p.x).toBeGreaterThanOrEqual(safe.left + pad);
      expect(p.x).toBeLessThanOrEqual(safe.right - pad);
      expect(p.y).toBeGreaterThanOrEqual(safe.top + pad);
      expect(p.y).toBeLessThanOrEqual(safe.bottom - pad);
      for (const ex of [titleBox, subBox]) {
        const inside = p.x >= ex.left - 30 && p.x <= ex.right + 30 && p.y >= ex.top - 30 && p.y <= ex.bottom + 30;
        expect(inside, 'sample intruded into exclusion box').toBe(false);
      }
      for (let j = i + 1; j < pts.length; j++) {
        if (Math.hypot(p.x - pts[j].x, p.y - pts[j].y) < minDist - 1e-9) circleOverlaps++;
      }
    }
    expect(circleOverlaps).toBe(0);
  });

  it('forceRelax eliminates all AABB and circle overlaps inside bounds while avoiding exclusion boxes', () => {
    const bounds = { left: 100, top: 80, right: 1820, bottom: 840 };
    const subExclude = { left: 100, top: 840, right: 1820, bottom: 1020 };
    // Intentionally stacked AABB cards at identical/overlapping coordinates
    const rawCards = Array.from({ length: 10 }, (_, i) => ({
      id: `card-${i}`,
      x: 900 + (i % 3) * 15,
      y: 440 + Math.floor(i / 3) * 10,
      width: 220,
      height: 96,
    }));
    const relaxed = procLayout.forceRelax(rawCards, { bounds, exclude: [subExclude], gap: 12, iterations: 120 });

    let aabbOverlaps = 0;
    for (let i = 0; i < relaxed.length; i++) {
      const a = relaxed[i];
      expect(a.x - a.width / 2).toBeGreaterThanOrEqual(bounds.left - 1e-6);
      expect(a.x + a.width / 2).toBeLessThanOrEqual(bounds.right + 1e-6);
      expect(a.y - a.height / 2).toBeGreaterThanOrEqual(bounds.top - 1e-6);
      expect(a.y + a.height / 2).toBeLessThanOrEqual(bounds.bottom + 1e-6);
      for (let j = i + 1; j < relaxed.length; j++) {
        const b = relaxed[j];
        const ox = (a.width + b.width) * 0.5 - Math.abs(a.x - b.x);
        const oy = (a.height + b.height) * 0.5 - Math.abs(a.y - b.y);
        if (ox > 1e-4 && oy > 1e-4) aabbOverlaps++;
      }
    }
    expect(aabbOverlaps).toBe(0);

    // Circle mode
    const rawCircles = Array.from({ length: 12 }, (_, i) => ({ x: 960, y: 450, r: 36, id: i }));
    const relaxedCircles = procLayout.forceRelax(rawCircles, { bounds, gap: 8, iterations: 120, mode: 'circle' });
    let circleOverlaps = 0;
    for (let i = 0; i < relaxedCircles.length; i++) {
      for (let j = i + 1; j < relaxedCircles.length; j++) {
        const d = Math.hypot(relaxedCircles[i].x - relaxedCircles[j].x, relaxedCircles[i].y - relaxedCircles[j].y);
        if (d < relaxedCircles[i].r + relaxedCircles[j].r - 1e-4) circleOverlaps++;
      }
    }
    expect(circleOverlaps).toBe(0);

    // Narrow bounds axis fallback: two 100x40 cards at (50,20) inside 180x200 must separate along Y with 0 overlap
    const narrow = procLayout.forceRelax(
      [
        { id: 'a', x: 50, y: 20, width: 100, height: 40 },
        { id: 'b', x: 50, y: 20, width: 100, height: 40 },
      ],
      { bounds: { left: 0, top: 0, width: 180, height: 200 }, gap: 0, stiffness: 1, anchorPull: 0, iterations: 24 },
    );
    const nOx = (narrow[0].width + narrow[1].width) * 0.5 - Math.abs(narrow[0].x - narrow[1].x);
    const nOy = (narrow[0].height + narrow[1].height) * 0.5 - Math.abs(narrow[0].y - narrow[1].y);
    expect(nOx <= 1e-4 || nOy <= 1e-4).toBe(true);

    // Exclusion box touching right boundary: 20x20 node at (90,50) pushed left to (70,50), staying inside 100x100 bounds
    const edgeEx = procLayout.forceRelax([{ id: 'e', x: 90, y: 50, width: 20, height: 20 }], {
      bounds: { left: 0, top: 0, width: 100, height: 100 },
      exclude: [{ left: 80, top: 0, width: 20, height: 100 }],
      gap: 0,
      anchorPull: 0,
      iterations: 8,
    });
    expect(edgeEx[0].x).toBeLessThanOrEqual(70 + 1e-6);
    expect(edgeEx[0].x).toBeGreaterThanOrEqual(10 - 1e-6);

    // lSystem strictly enforces maxSymbols on both initial axiom (iterations: 0) and long rule expansions
    expect(procLayout.lSystem({ axiom: 'FFFF', iterations: 0, maxSymbols: 2 }).totalSegments).toBe(2);
    expect(procLayout.lSystem({ axiom: 'F', rules: { F: 'FFFF' }, iterations: 1, maxSymbols: 2 }).totalSegments).toBe(
      2,
    );
  });
});

describe('motion-kit camera-rig quaternion slerp, constant-speed spline & safe-area composer', () => {
  it('blendCameras takes shortest quaternion arc and avoids gimbal lock at zenith/nadir', () => {
    // Antipodal sign flip q vs -q must stay stationary rather than spinning 360 deg
    const q = cameraRig.quatFromLookAt([0, 2, 10], [0, 0, 0]);
    const negQ = [-q[0], -q[1], -q[2], -q[3]];
    const midSame = cameraRig.quatSlerp(q, negQ, 0.5);
    const dotSame = Math.abs(q[0] * midSame[0] + q[1] * midSame[1] + q[2] * midSame[2] + q[3] * midSame[3]);
    expect(dotSame).toBeGreaterThan(0.999999);

    // Shortest arc across +-180 deg yaw boundary (-170 deg to +170 deg -> passes through 180 deg, NOT 0 deg)
    const camLeft = new cameraRig.VirtualCamera({
      position: [0, 0, 0],
      target: [Math.sin((-170 * Math.PI) / 180), 0, -Math.cos((-170 * Math.PI) / 180)],
    });
    const camRight = new cameraRig.VirtualCamera({
      position: [0, 0, 0],
      target: [Math.sin((170 * Math.PI) / 180), 0, -Math.cos((170 * Math.PI) / 180)],
    });
    const midCam = cameraRig.blendCameras(camLeft, camRight, 0.5);
    // Forward direction at midpoint should point toward +Z (180 deg yaw), NOT -Z (0 deg yaw)
    expect(midCam.target[2]).toBeGreaterThan(0.95);

    // Zenith straight-down camera: zero NaN, smooth blend with horizon camera (no gimbal lock)
    const zenith = new cameraRig.VirtualCamera({ position: [0, 12, 0], target: [0, 0, 0], up: [0, 1, 0] });
    const horizon = new cameraRig.VirtualCamera({ position: [0, 2, 12], target: [0, 0, 0], up: [0, 1, 0] });
    for (let i = 0; i <= 10; i++) {
      const b = cameraRig.blendCameras(zenith, horizon, i / 10);
      const bq = b.getQuaternion();
      expect(bq.every(Number.isFinite)).toBe(true);
      expect(Math.hypot(bq[0], bq[1], bq[2], bq[3])).toBeCloseTo(1, 6);
    }

    // applyToThree sets quaternion directly and updates matrices
    let projUpdated = false;
    let worldUpdated = false;
    const fakeThreeCam = {
      position: {
        x: 0,
        y: 0,
        z: 0,
        set(x: number, y: number, z: number) {
          this.x = x;
          this.y = y;
          this.z = z;
        },
      },
      quaternion: {
        x: 0,
        y: 0,
        z: 0,
        w: 1,
        set(x: number, y: number, z: number, w: number) {
          this.x = x;
          this.y = y;
          this.z = z;
          this.w = w;
        },
      },
      fov: 45,
      zoom: 1,
      near: 0.1,
      far: 1000,
      updateProjectionMatrix() {
        projUpdated = true;
      },
      updateMatrixWorld() {
        worldUpdated = true;
      },
    };
    cameraRig.applyToThree(fakeThreeCam, zenith);
    expect(projUpdated).toBe(true);
    expect(worldUpdated).toBe(true);
    expect(Number.isFinite(fakeThreeCam.quaternion.w)).toBe(true);
  });

  it('catmullRomSpline maintains near-constant arc-length speed and composerFrame aligns to main_content', () => {
    const spline = cameraRig.catmullRomSpline([
      [0, 0, 0],
      [1, 0, 0],
      [11, 0, 0],
      [12, 4, 0],
    ]);
    const steps = 20;
    const segLens: number[] = [];
    for (let i = 0; i < steps; i++) {
      const a = spline.at(i / steps);
      const b = spline.at((i + 1) / steps);
      segLens.push(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
    }
    const mean = segLens.reduce((s, v) => s + v, 0) / segLens.length;
    for (const d of segLens) expect(Math.abs(d - mean) / mean).toBeLessThan(0.06);

    // composerFrame & poissonDisc natively read official ONSET_SCENE schema (width_px/height_px + *_px insets)
    const prevScene = (globalThis as Record<string, unknown>).ONSET_SCENE;
    try {
      (globalThis as Record<string, unknown>).ONSET_SCENE = {
        schema: 1,
        width_px: 1920,
        height_px: 1080,
        safe_area: {
          main_content: { left_px: 100, top_px: 80, right_px: 100, bottom_px: 240 },
          subtitles: { left_px: 120, top_px: 860, right_px: 120, bottom_px: 60 },
        },
      };
      const framed = cameraRig.composerFrame({ x: 0, y: 0, width: 800, height: 400 }, { padding: 40 });
      expect(framed.targetRect).toEqual({ left: 100, top: 80, right: 1820, bottom: 840, width: 1720, height: 760 });
      // Subject center (400, 200) should map to main_content vertical center (460), NOT canvas center (540)
      const screenY = 1080 * 0.5 + (200 - framed.y) * framed.zoom;
      expect(screenY).toBeCloseTo(460, 4);
      expect(screenY + (400 * framed.zoom) / 2).toBeLessThanOrEqual(840 - 40 + 1e-4);

      const sampled = procLayout.poissonDisc({ minDist: 160, maxPoints: 12, seed: 5, avoidSubtitles: true });
      expect(sampled.length).toBeGreaterThan(4);
      for (const p of sampled) {
        expect(p.x).toBeGreaterThanOrEqual(100);
        expect(p.x).toBeLessThanOrEqual(1820);
        expect(p.y).toBeGreaterThanOrEqual(80);
        expect(p.y).toBeLessThanOrEqual(840);
      }
    } finally {
      if (prevScene === undefined) delete (globalThis as Record<string, unknown>).ONSET_SCENE;
      else (globalThis as Record<string, unknown>).ONSET_SCENE = prevScene;
    }

    // composerFrame with off-center biasX stays strictly inside safeRect and stays continuous at endpoints 0 and 1
    const box1000 = { left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 };
    const frameAtBias = (biasX: number) =>
      cameraRig.composerFrame(
        { x: 0, y: 0, width: 500, height: 500 },
        { canvasWidth: 1000, canvasHeight: 1000, safeRect: box1000, padding: 0, biasX },
      );
    const biased = frameAtBias(0.75);
    expect(biased.zoom).toBeCloseTo(1, 6);
    const biasedCenterX = 500 + (250 - biased.x) * biased.zoom;
    expect(biasedCenterX + 250 * biased.zoom).toBeLessThanOrEqual(1000 + 1e-4);
    expect(biasedCenterX - 250 * biased.zoom).toBeGreaterThanOrEqual(-1e-4);
    const at0 = frameAtBias(0);
    const near0 = frameAtBias(0.001);
    const near1 = frameAtBias(0.999);
    const at1 = frameAtBias(1);
    expect(at0.zoom).toBeCloseTo(near0.zoom, 6);
    expect(at1.zoom).toBeCloseTo(near1.zoom, 6);
    expect(500 + (250 - at0.x) * at0.zoom).toBeCloseTo(500 + (250 - near0.x) * near0.zoom, 4);
    expect(500 + (250 - at1.x) * at1.zoom).toBeCloseTo(500 + (250 - near1.x) * near1.zoom, 4);

    // applyToDOM rotates around camera center (matching applyToCanvas2D)
    const domEl = { style: {} as Record<string, string> };
    const rotCam = new cameraRig.VirtualCamera({
      position: [960, 540, 1],
      target: [960, 540, 0],
      zoom: 1,
      roll: Math.PI / 2,
    });
    const transform = cameraRig.applyToDOM(domEl, rotCam, { canvasWidth: 1920, canvasHeight: 1080 });
    expect(transform).toBe(
      'translate3d(960.000px, 540.000px, 0) rotate(90.0000deg) scale(1.00000) translate3d(-960.000px, -540.000px, 0)',
    );
  });
});
