import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findOp, opScopes } from './ops/op';
import { Buffer as OutBuffer, run, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

async function runJson(args: string[]): Promise<{ code: number; body: any; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), err: err.text };
}

function refs() {
  const worlds = [
    [-2, 1, 0],
    [2, 1, 0],
    [2, 3, 0],
    [-2, 3, 0],
    [-2, 1, 2],
    [2, 1, 2],
    [2, 3, 2],
    [-2, 3, 2],
    [0, 2, 1],
  ];
  return {
    imageSize: { width: 640, height: 480 },
    room: { widthM: 6, depthM: 5, heightM: 3.2 },
    anchors: [
      {
        id: 'table',
        kind: 'table',
        dimensionM: 1.2,
        toleranceM: 0.01,
        confidence: 'measured',
        worldPos: [0, 2, 0.4],
        sizeM: [1.2, 0.8, 0.8],
      },
    ],
    lights: [{ id: 'key', type: 'area', worldPos: [1, -1, 2.8], colorHex: '#ffeeaa', energy: 450 }],
    correspondences: worlds.map((world, index) => ({
      id: `p${index}`,
      world,
      pixel: [320 + (1000 * world[0]) / world[1], 240 - (1000 * world[2]) / world[1]],
    })),
  };
}

describe('mimic stage3d CLI-only operation', () => {
  it('stays outside orchestrator, renderer, and the +0 B compact MCP core', () => {
    const op = findOp('mimic_stage')!;
    expect(op.cli).toEqual(['mimic', 'stage3d']);
    expect(opScopes(op)).toEqual(['cli']);
    expect(CompactCoreOps.has('mimic_stage')).toBe(false);
    expect(describeToolCatalog('orchestrator').all.some((tool) => tool.name === 'mimic_stage')).toBe(false);
    expect(describeTools('renderer').some((tool) => tool.name === 'mimic_stage')).toBe(false);
  });

  it('runs camera solve, drop-check, scale planning, and deterministic script emission', async () => {
    const root = tempDir();
    const refsPath = path.join(root, 'refs.json');
    const outDir = path.join(root, 'stage');
    fs.writeFileSync(refsPath, JSON.stringify(refs()));
    const result = await runJson([
      'mimic',
      'stage3d',
      'reference.mp4',
      '--refs',
      refsPath,
      '--out',
      outDir,
      '--drop-check',
    ]);
    expect(result.code, result.err).toBe(0);
    expect(result.body.ok).toBe(true);
    expect(result.body.op).toBe('mimic_stage');
    expect(result.body.data.camera.rmsPx).toBeLessThan(1e-6);
    expect(result.body.data.camera.leaveOneOut.outliers).toEqual([]);
    expect(result.body.data.blender).toEqual({ requested: false, available: null, ran: false, code: null });
    for (const file of ['stage3d-plan.json', 'lights.json', 'camera-solution.json', 'build_stage.py']) {
      expect(fs.statSync(path.join(outDir, file)).size).toBeGreaterThan(0);
    }
    expect(JSON.parse(fs.readFileSync(path.join(outDir, 'lights.json'), 'utf8')).lights[0].id).toBe('key');
  });

  it('returns a clean JSON error instead of invoking Blender for invalid metric input', async () => {
    const root = tempDir();
    const input = refs();
    input.anchors[0]!.dimensionM = 0;
    const refsPath = path.join(root, 'bad.json');
    fs.writeFileSync(refsPath, JSON.stringify(input));
    const result = await runJson([
      'mimic',
      'stage3d',
      'reference.mp4',
      '--refs',
      refsPath,
      '--out',
      path.join(root, 'unused'),
      '--run-blender',
    ]);
    expect(result.code).toBe(1);
    expect(result.body.ok).toBe(false);
    expect(result.body.error).toContain('大于零');
    expect(fs.existsSync(path.join(root, 'unused'))).toBe(false);
  });
});
