import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, setenv, tempDir, writeExecutable } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = ['cad_quick3d_check', 'cad_quick3d_build', 'cad_bvh_lint'];

async function runJson(args: string[]): Promise<{ code: number; body: any; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), err: err.text };
}

function fakeQuick3d(root: string, mode: 'stable' | 'drift' = 'stable'): string {
  const executable = path.join(root, 'fake-quick3d.cjs');
  writeExecutable(
    executable,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('quick3d 0.4.0'); process.exit(0); }
if (args[0] === 'check') { console.log('check ok'); process.exit(0); }
const drift = ${JSON.stringify(mode)} === 'drift' && args.some((arg) => String(arg).includes('.quick3d-verify-'));
const write = (flag, bytes) => {
  const index = args.indexOf(flag);
  if (index >= 0) fs.writeFileSync(args[index + 1], bytes);
};
write('--out-glb', drift ? 'glb-drift' : 'glb-stable');
write('--out-obj', 'obj-stable');
write('--out-exr', 'exr-stable');
process.exit(0);
`,
  );
  return executable;
}

describe('quick3d and bvh-lint stay outside Compact MCP', () => {
  it('keeps every new cad op at exact +0 B compact schema delta', () => {
    const ops = opNames.map((name) => findOp(name)!);
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      for (const name of opNames) removeOp(name);
      const after = JSON.stringify(describeToolCatalog('orchestrator').exposed);
      expect(Buffer.byteLength(after) - Buffer.byteLength(before)).toBe(0);
      expect(after).toBe(before);
    } finally {
      for (const op of ops) defineOp(op);
    }
    for (const op of ops) {
      expect(opScopes(op)).toEqual(['cli']);
      expect(CompactCoreOps.has(op.name)).toBe(false);
      expect(describeToolCatalog('orchestrator').all.some((tool) => tool.name === op.name)).toBe(false);
      expect(describeTools('renderer').some((tool) => tool.name === op.name)).toBe(false);
    }
  });
});

describe('onset cad quick3d and bvh-lint', () => {
  it('quick3d check returns setup guidance when the binary is missing', async () => {
    setenv('ONSET_QUICK3D_BIN', '');
    setenv('PATH', '');
    const res = await runJson(['cad', 'quick3d', 'check']);
    expect(res.code, res.err).toBe(0);
    expect(res.body.ok).toBe(true);
    expect(res.body.data.installed).toBe(false);
    expect(res.body.data.setup.selectors).toHaveLength(13);
    expect(res.body.data.setup.selectors).toContain('sharp_edges');
    expect(res.body.data.installHint).toContain('quickagent-lab/quick3d');
  });

  it('quick3d build runs a mocked binary and fails closed on hash drift', async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'mesh.obj'), 'v 0 0 0\n');
    setenv('ONSET_QUICK3D_BIN', fakeQuick3d(root));
    const res = await runJson([
      'cad',
      'quick3d',
      'build',
      'mesh.obj',
      '--workdir',
      root,
      '--out-glb',
      'dist/mesh.glb',
      '--out-obj',
      'dist/mesh.obj',
      '--out-exr',
      'dist/mesh.exr',
      '--selectors',
      'top,front',
      '--verify-determinism',
    ]);
    expect(res.code, res.err).toBe(0);
    expect(res.body.data.selectors).toEqual(['top', 'front']);
    expect(res.body.data.sha256).toBe(crypto.createHash('sha256').update('glb-stable').digest('hex'));
    expect(fs.existsSync(path.join(root, 'dist', 'mesh.exr'))).toBe(true);

    setenv('ONSET_QUICK3D_BIN', fakeQuick3d(root, 'drift'));
    const drift = await runJson([
      'cad',
      'quick3d',
      'build',
      'mesh.obj',
      '--workdir',
      root,
      '--out-glb',
      'dist/drift.glb',
      '--verify-determinism',
    ]);
    expect(drift.code).toBe(1);
    expect(drift.body.ok).toBe(false);
    expect(drift.body.error).toContain('确定性校验失败');
  });

  it('bvh-lint writes a contact graph and honors scene tolerances unless a flag overrides them', async () => {
    const root = tempDir();
    const scene = path.join(root, 'scene.json');
    const out = path.join(root, 'graph.json');
    fs.writeFileSync(
      scene,
      JSON.stringify({
        float_tolerance: 0.5,
        objects: [
          { id: 'table', support: true, aabb: { min: [0, 0, 0], max: [2, 1, 2] } },
          { id: 'hero', aabb: { min: [0.2, 1.2, 0.2], max: [1, 2, 1] } },
        ],
      }),
    );
    const loose = await runJson(['cad', 'bvh-lint', scene, '--out', out]);
    expect(loose.code, loose.err).toBe(0);
    expect(loose.body.data.clean).toBe(true);
    expect(fs.existsSync(out)).toBe(true);

    const strict = await runJson(['cad', 'bvh-lint', scene, '--float-tolerance', '0.02', '--strict']);
    expect(strict.code).toBe(1);
    expect(strict.body.ok).toBe(false);
    expect(strict.body.error).toContain('接触图发现');
  });
});
