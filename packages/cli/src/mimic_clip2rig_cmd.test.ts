import fs from 'node:fs';
import path from 'node:path';
import { projectJoint } from '@onset/engine/mimic';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

async function runJson(args: string[]): Promise<{ code: number; body: any; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), err: err.text };
}

const camera = {
  focalPx: 100,
  principal: [50, 50],
  rotation: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  translation: [0, 0, 0],
};

function bundle(pixelOffset: number) {
  const world = [1, 0, 100] as [number, number, number];
  const projected = projectJoint(world, {
    focalPx: 100,
    principal: [50, 50],
    rotation: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    translation: [0, 0, 0],
  })!;
  return {
    image: { width: 640, height: 480 },
    shots: [
      {
        id: 'shot-a',
        camera,
        tracks: [
          {
            localId: 'solo',
            appearance: [1, 0],
            scale: 1,
            frames: [
              {
                frame: 0,
                time: 0,
                joints: [
                  {
                    name: 'pelvis',
                    pixel: [projected[0] + pixelOffset, projected[1]],
                    world,
                    confidence: 0.95,
                    observation: 'observed',
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

describe('mimic clip2rig CLI-only operation', () => {
  it('stays outside orchestrator, renderer, and the +0 B compact MCP core', () => {
    const op = findOp('mimic_clip_rig')!;
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      removeOp(op.name);
      const after = JSON.stringify(describeToolCatalog('orchestrator').exposed);
      expect(Buffer.byteLength(after) - Buffer.byteLength(before)).toBe(0);
    } finally {
      defineOp(op);
    }
    expect(op.cli).toEqual(['mimic', 'clip2rig']);
    expect(opScopes(op)).toEqual(['cli']);
    expect(CompactCoreOps.has('mimic_clip_rig')).toBe(false);
    expect(describeToolCatalog('orchestrator').all.some((tool) => tool.name === 'mimic_clip_rig')).toBe(false);
    expect(describeTools('renderer').some((tool) => tool.name === 'mimic_clip_rig')).toBe(false);
  });

  it('accepts a 1px export and rejects a drifted one with diagnostics', async () => {
    const root = tempDir();
    const good = path.join(root, 'good.json');
    const bad = path.join(root, 'bad.json');
    fs.writeFileSync(good, JSON.stringify(bundle(1)));
    fs.writeFileSync(bad, JSON.stringify(bundle(1.4)));
    const passed = await runJson(['mimic', 'clip2rig', good, '--out', path.join(root, 'ok'), '--max-drift-px', '1']);
    expect(passed.code, passed.err).toBe(0);
    expect(passed.body.ok).toBe(true);
    expect(passed.body.op).toBe('mimic_clip_rig');
    expect(passed.body.data.people).toEqual(['person-01']);
    expect(passed.body.data.drift.worstPx).toBeCloseTo(1, 5);
    expect(fs.readFileSync(path.join(root, 'ok', 'build_rig.py'), 'utf8')).toContain('dashed');
    const rejected = await runJson([
      'mimic',
      'clip2rig',
      bad,
      '--out',
      path.join(root, 'bad-out'),
      '--max-drift-px',
      '1',
    ]);
    expect(rejected.code).toBe(1);
    expect(rejected.body.ok).toBe(false);
    expect(rejected.body.error).toContain('重投影');
    expect(rejected.body.error).toContain('pelvis');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'bad-out', 'drift-report.json'), 'utf8')).ok).toBe(false);
  });
});
