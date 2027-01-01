import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectJoint } from './drift-gate';
import { runClip2Rig } from './index';
import { continuityScore, reconcilePersonIds } from './track-id';
import { type Clip2RigInput, type ClipCamera, type ClipVec2, type ClipVec3, parseClip2Rig } from './types';

const camera: ClipCamera = {
  focalPx: 100,
  principal: [50, 50],
  rotation: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  translation: [0, 0, 0],
};

function joint(
  name: string,
  pixel: ClipVec2,
  world: ClipVec3 | null,
  observation: 'observed' | 'inferred' | 'occluded' = 'observed',
) {
  return { name, pixel, world, confidence: 0.9, observation };
}

function bundle(
  first: Clip2RigInput['shots'][number]['tracks'],
  second?: Clip2RigInput['shots'][number]['tracks'],
): Clip2RigInput {
  const shots = [{ id: 'shot-a', camera, tracks: first }];
  if (second) shots.push({ id: 'shot-b', camera, tracks: second });
  return { image: { width: 640, height: 480 }, shots };
}

function passingTrack(localId: string, appearance: number[], pelvisShift = 0) {
  const world: ClipVec3 = [1, 0, 100];
  const projected = projectJoint(world, camera)!;
  return {
    localId,
    appearance,
    scale: 1,
    pelvis: [
      [100 + pelvisShift, 200],
      [110 + pelvisShift, 200],
    ] as ClipVec2[],
    frames: [
      {
        frame: 0,
        time: 0,
        joints: [
          joint('pelvis', [100 + pelvisShift, 200], world),
          joint('head', [projected[0], projected[1]], world),
          joint('wristR', [400, 40], [8, 1, 100], 'occluded'),
        ],
      },
      {
        frame: 1,
        time: 1 / 24,
        joints: [joint('pelvis', [110 + pelvisShift, 200], world), joint('head', [projected[0], projected[1]], world)],
      },
    ],
  };
}

describe('clip2rig track ids', () => {
  it('keeps a person across a cut and gives the newcomer a fresh id', () => {
    const input = bundle(
      [passingTrack('zeta', [1, 0, 0]), passingTrack('alpha', [0, 1, 0], 400)],
      [passingTrack('stranger', [0, 0, 1]), passingTrack('return', [1, 0, 0], 12)],
    );
    const first = reconcilePersonIds(parseClip2Rig(input));
    const second = reconcilePersonIds(parseClip2Rig(input));
    expect(second).toEqual(first);
    const shotA = Object.fromEntries(
      first.assignments.filter((item) => item.shotId === 'shot-a').map((item) => [item.localId, item.personId]),
    );
    const shotB = Object.fromEntries(
      first.assignments.filter((item) => item.shotId === 'shot-b').map((item) => [item.localId, item.personId]),
    );
    expect(shotA.alpha).not.toBe(shotA.zeta);
    expect(shotB.return).toBe(shotA.zeta);
    expect(shotB.stranger).not.toBe(shotA.zeta);
    expect(shotB.stranger).not.toBe(shotA.alpha);
  });

  it('does not match the same appearance when the pelvis trajectory jumps across the frame', () => {
    const near = { appearance: [1, 0], scale: 1, pelvis: [[20, 20] as ClipVec2, [30, 20] as ClipVec2] };
    const far = { appearance: [1, 0], scale: 1, pelvis: [[600, 400] as ClipVec2] };
    expect(continuityScore(near, far, { width: 640, height: 480 })).toBeLessThan(0.55);
  });
});

describe('clip2rig 1px drift gate', () => {
  it('accepts a 1px readback and rejects 1.2px without blaming occluded joints', () => {
    const world: ClipVec3 = [1, 0, 100];
    const projected = projectJoint(world, camera)!;
    const input = bundle([
      {
        localId: 'solo',
        appearance: [1, 0],
        scale: 1,
        pelvis: [[projected[0] + 1, projected[1]]],
        frames: [
          {
            frame: 0,
            time: 0,
            joints: [
              joint('pelvis', [projected[0] + 1, projected[1]], world),
              joint('wristR', [projected[0] + 40, projected[1]], world, 'occluded'),
            ],
          },
        ],
      },
    ]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-clip2rig-'));
    const passed = runClip2Rig(input, { outDir: dir, maxDriftPx: 1 });
    expect(passed.ok).toBe(true);
    expect(passed.drift.worstPx).toBeCloseTo(1, 6);
    expect(passed.drift.perShot[0]?.skipped).toBe(1);
    expect(
      JSON.parse(fs.readFileSync(passed.exportPath, 'utf8')).shots[0].people[0].keyframes[0].joints[1].debugDraw,
    ).toBe('dashed');
    const script = fs.readFileSync(passed.blenderPath, 'utf8');
    expect(script).toContain('onset_debug_draw');
    expect(script).toContain('dashed');
    expect(script).toContain('onset_occluded');
    const payload = Buffer.from(script.match(/b64decode\("([^"]+)"\)/)?.[1] ?? '', 'base64').toString('utf8');
    expect(payload).toContain('person-01');
    const python = spawnSync('python3', ['-m', 'py_compile', passed.blenderPath], { encoding: 'utf8' });
    if (python.error === undefined) expect(python.status, python.stderr).toBe(0);

    const drifted = structuredClone(input);
    drifted.shots[0]!.tracks[0]!.frames[0]!.joints[0]!.pixel = [projected[0] + 1.2, projected[1]];
    const rejected = runClip2Rig(drifted, { outDir: path.join(dir, 'bad'), maxDriftPx: 1 });
    expect(rejected.ok).toBe(false);
    expect(rejected.drift.failures.map((item) => item.joint)).toEqual(['pelvis']);
    expect(rejected.drift.perShot[0]?.shotId).toBe('shot-a');
    expect(JSON.parse(fs.readFileSync(rejected.reportPath, 'utf8')).ok).toBe(false);
  });

  it('reports a missing solved world on an observed joint', () => {
    const input = bundle([
      {
        localId: 'solo',
        appearance: [1],
        scale: 1,
        pelvis: [[50, 50]],
        frames: [{ frame: 0, time: 0, joints: [joint('pelvis', [50, 50], null)] }],
      },
    ]);
    const report = runClip2Rig(input, { outDir: fs.mkdtempSync(path.join(os.tmpdir(), 'onset-clip2rig-miss-')) });
    expect(report.ok).toBe(false);
    expect(report.drift.failures[0]?.reason).toBe('missing-world');
  });
});
