import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';

// biome-ignore lint/suspicious/noExplicitAny: minified browser runtime has no TypeScript declarations
type Any = any;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-klipp-lifecycle-'));
let raw: Any;
let wrapped: Any;

beforeAll(async () => {
  const runtime = path.join(assetsBase(), 'assets', 'runtime');
  const threeURL = pathToFileURL(path.join(runtime, 'three', 'three.module.js')).href;
  for (const file of ['klipp-three.module.js', 'line-of-sight.js']) {
    const source = fs
      .readFileSync(path.join(runtime, 'klipp', file), 'utf8')
      .replaceAll('"three"', JSON.stringify(threeURL))
      .replaceAll("'three'", JSON.stringify(threeURL));
    fs.writeFileSync(path.join(temp, file), source);
  }
  fs.writeFileSync(
    path.join(temp, 'test-bridge.js'),
    "export * as raw from './klipp-three.module.js';\nexport * as wrapped from './line-of-sight.js';\n",
  );
  const bridge = await import(pathToFileURL(path.join(temp, 'test-bridge.js')).href);
  raw = bridge.raw;
  wrapped = bridge.wrapped;
});

afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

const cut = () => ({ curve: raw.BlendCurves.cut, time: 0 });
const linear = () => ({ curve: raw.BlendCurves.linear, time: 1 });
function fixed(name: string, x: number) {
  return new raw.VirtualCamera(name, { initialState: { position: [x, 0, 0] } });
}
function rated(name: string, x: number, quality = { value: 1 }) {
  const camera = new raw.VirtualCamera(name, { standbyUpdate: 'always' });
  camera.setBody({
    update(out: Any) {
      out.position[0] = x;
      out.shotQuality *= quality.value;
    },
  });
  return { camera, quality };
}
function sequence(
  instructions = [
    { camera: 'a', hold: 1 },
    { camera: 'b', hold: 9 },
  ],
  name = 'sequence',
) {
  const result = new wrapped.SequencerCamera(name, { instructions, defaultBlend: cut() });
  result.children.add(fixed('a', 1));
  result.children.add(fixed('b', 2));
  return result;
}

describe('Klipp PR #237 deterministic first-camera hold', () => {
  it('shows the first camera at t=0 without charging the activation delta to its hold', () => {
    const klipp = new raw.Klipp({ defaultBlend: cut() });
    const group = sequence([
      { camera: 'a', hold: 1 },
      { camera: 'b', hold: 1 },
    ]);
    klipp.add(group);
    klipp.update(0.5);
    expect(group).toBeInstanceOf(raw.CameraManager);
    expect(group.sequence).toEqual({ index: 0, held: 0 });
    expect(group.children.activeCameraName).toBe('a');
    klipp.update(0.5);
    expect(group.sequence).toEqual({ index: 0, held: 0.5 });
    expect(group.children.activeCameraName).toBe('a');
    klipp.update(0.5);
    expect(group.children.activeCameraName).toBe('b');
  });
});

describe('Klipp PR #236 nested-group replay', () => {
  it('restarts an active nested sequence when its parent becomes active again', () => {
    const klipp = new raw.Klipp({ defaultBlend: cut() });
    const inner = sequence();
    const outer = new wrapped.MixingCamera('outer', { weights: { sequence: 1 }, standbyUpdate: 'always' });
    outer.children.add(inner);
    klipp.add(fixed('game', 9));
    klipp.add(outer);
    klipp.update(0);
    klipp.update(1);
    klipp.update(1);
    expect(inner.children.activeCameraName).toBe('b');

    outer.active = false;
    klipp.update(0);
    expect(klipp.shot.position[0]).toBe(9);
    outer.active = true;
    klipp.update(0);
    expect(inner.children.activeCameraName).toBe('a');
    expect(inner.sequence).toEqual({ index: 0, held: 0 });
    expect(klipp.shot.position[0]).toBe(1);
  });

  it('restarts a nested sequence when an outer sequence explicitly replays', () => {
    const klipp = new raw.Klipp({ defaultBlend: cut() });
    const inner = sequence();
    const outer = new wrapped.SequencerCamera('outer', {
      instructions: [{ camera: 'sequence', hold: 9 }],
      defaultBlend: cut(),
    });
    outer.children.add(inner);
    klipp.add(outer);
    klipp.update(0);
    klipp.update(1);
    expect(inner.children.activeCameraName).toBe('b');
    outer.restart();
    klipp.update(0);
    expect(inner.children.activeCameraName).toBe('a');
    expect(inner.sequence.held).toBe(0);
  });

  it('restarts every positively weighted sequence when a mix reactivates', () => {
    const klipp = new raw.Klipp({ defaultBlend: cut() });
    const first = sequence(undefined, 'first');
    const second = sequence(undefined, 'second');
    const outer = new wrapped.MixingCamera('outer', {
      weights: { first: 0.6, second: 0.4 },
      standbyUpdate: 'always',
    });
    outer.children.add(first);
    outer.children.add(second);
    klipp.add(fixed('game', 9));
    klipp.add(outer);
    klipp.update(0);
    klipp.update(1);
    klipp.update(1);
    expect(first.children.activeCameraName).toBe('b');
    expect(second.children.activeCameraName).toBe('b');

    outer.active = false;
    klipp.update(0);
    outer.active = true;
    klipp.update(0);
    expect(first.children.activeCameraName).toBe('a');
    expect(second.children.activeCameraName).toBe('a');
    expect(first.sequence).toEqual({ index: 0, held: 0 });
    expect(second.sequence).toEqual({ index: 0, held: 0 });
  });
});

describe('Klipp PR #235 ClearShot blend lock', () => {
  function setup(defaultBlend: Any) {
    const klipp = new raw.Klipp({ defaultBlend: linear() });
    klipp.add(fixed('game', 0));
    const group = new wrapped.ClearShot('coverage', { priority: 10, active: false, defaultBlend });
    const a = rated('a', 1);
    const b = rated('b', 2, { value: 0.5 });
    group.children.add(a.camera);
    group.children.add(b.camera);
    klipp.add(group);
    klipp.update(0);
    return { klipp, group, a };
  }

  it('keeps a cut on the current child until the ancestor blend finishes while timers advance', () => {
    const { klipp, group, a } = setup(cut());
    group.active = true;
    klipp.update(0.25);
    a.quality.value = 0.2;
    klipp.update(0.25);
    klipp.update(0.25);
    expect(group.children.activeCameraName).toBe('a');
    expect(group.choice.activeTime).toBeGreaterThanOrEqual(0.5);
    expect(klipp.shot.position[0]).toBeCloseTo(0.75, 10);
    klipp.update(0.25);
    expect(group.children.activeCameraName).toBe('a');
    expect(klipp.shot.position[0]).toBe(1);
    klipp.update(0.25);
    expect(group.children.activeCameraName).toBe('b');
    expect(klipp.shot.position[0]).toBe(2);
  });

  it('does not lock a timed child blend or an inactive-current-camera recovery cut', () => {
    const timed = setup(linear());
    timed.group.active = true;
    timed.klipp.update(0.25);
    timed.a.quality.value = 0.2;
    timed.klipp.update(0.25);
    timed.klipp.update(0.25);
    expect(timed.group.children.activeCameraName).toBe('b');

    const recovery = setup(cut());
    recovery.group.active = true;
    recovery.klipp.update(0.25);
    recovery.a.camera.active = false;
    recovery.klipp.update(0.25);
    expect(recovery.group.children.activeCameraName).toBe('b');
  });

  it('lets legacy holdSeconds occlusion recovery bypass only the ancestor blend lock', () => {
    const klipp = new raw.Klipp({ defaultBlend: linear() });
    klipp.add(fixed('game', 0));
    let occluded = false;
    const group = new wrapped.HoldAwareClearShot('coverage', {
      priority: 10,
      active: false,
      defaultBlend: cut(),
      holdSeconds: 3,
      minDuration: 3,
      isOccluded: () => occluded,
    });
    const a = rated('a', 1);
    const b = rated('b', 2, { value: 0.5 });
    group.children.add(a.camera);
    group.children.add(b.camera);
    klipp.add(group);
    klipp.update(0);
    group.active = true;
    klipp.update(0.25);
    expect(group.children.activeCameraName).toBe('a');

    a.quality.value = 0.2;
    klipp.update(0.25);
    occluded = true;
    klipp.update(0.25);
    expect(group.isGroupBlending()).toBe(true);
    expect(group.children.activeCameraName).toBe('b');
    expect(group.minDuration).toBe(3);
  });
});
