import fs from 'node:fs';
import path from 'node:path';
import { GlbJsonChunkType, GlbMagic } from '@onset/engine/blender';
import { afterEach, describe, expect, it } from 'vitest';
import './blender_cmd';
import { setImageTo3dHooksForTesting } from './blender_prod_cmd';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, setenv, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = ['blender_assemble', 'blender_image_to_glb'];

afterEach(() => {
  setImageTo3dHooksForTesting(undefined);
});

async function runJson(args: string[]): Promise<{ code: number; body: any; out: string; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), out: out.text, err: err.text };
}

function makeValidGlb(): Buffer {
  let jsonBytes = Buffer.from('{"asset":{"version":"2.0"}}', 'utf8');
  const pad = (4 - (jsonBytes.byteLength % 4)) % 4;
  if (pad > 0) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(pad, 0x20)]);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(GlbMagic, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + jsonBytes.byteLength, 8);
  header.writeUInt32LE(jsonBytes.byteLength, 12);
  header.writeUInt32LE(GlbJsonChunkType, 16);
  return Buffer.concat([header, jsonBytes]);
}

describe('Wave 22C CLI-only registration and +0 B Compact MCP budget', () => {
  it('keeps blender_assemble and blender_image_to_glb CLI-only with zero MCP delta', () => {
    const ops = opNames.map((name) => findOp(name)!);
    expect(ops.every(Boolean)).toBe(true);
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

describe('Wave 22C CLI commands and --help smoke tests', () => {
  it('prints help text for GPU preset flags, assemble, and image-to-3d', async () => {
    for (const [argv, needle] of [
      [['blender', 'render', '--help'], '--device'],
      [['blender', 'render', '--help'], '--denoise'],
      [['blender', 'run', '--help'], '--device'],
      [['blender', 'ops', '--help'], '--denoise'],
      [['blender', 'assemble', '--help'], '--no-subtitles'],
      [['blender', 'image-to-3d', '--help'], 'ONSET_IMAGE3D_URL'],
    ] as const) {
      const out = new OutBuffer();
      const err = new OutBuffer();
      const code = await run([...argv], out, err);
      expect(code, `${argv.join(' ')}: ${err.text}`).toBe(0);
      expect(out.text).toContain(needle);
    }
  });

  it('supports blender ops --dry-run with --device and --denoise flags', async () => {
    const root = tempDir();
    const opsFile = path.join(root, 'ops.json');
    fs.writeFileSync(
      opsFile,
      JSON.stringify({
        version: 1,
        ops: [{ op: 'scene.configure', engine: 'CYCLES', device: 'optix', denoise: 'auto' }],
      }),
    );
    const res = await runJson(['blender', 'ops', opsFile, '--device', 'optix', '--denoise', 'optix', '--dry-run']);
    expect(res.code, res.err).toBe(0);
    expect(res.body.data).toMatchObject({ ok: true, dry_run: true, plan: { op_count: 1, valid: true } });
  });

  it('runs blender assemble --dry-run on manifest JSON with cues.json and --no-subtitles', async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'shot-01.mp4'), 's1');
    fs.writeFileSync(path.join(root, 'cues.json'), JSON.stringify({ cues: [{ start: 0, end: 2, text: '测试字幕' }] }));
    const manifest = path.join(root, 'shots.json');
    fs.writeFileSync(
      manifest,
      JSON.stringify({ canvas: '1080x1920', fps: 30, shots: ['shot-01.mp4'], subtitles: 'cues.json' }),
    );

    const withSubs = await runJson(['blender', 'assemble', manifest, '--out', path.join(root, 'out.mp4'), '--dry-run']);
    expect(withSubs.code, withSubs.err).toBe(0);
    expect(withSubs.body.data.plan).toMatchObject({
      cue_count: 1,
      stages: ['concat', 'subtitles-ass'],
      subtitle_layout: { aspect: 'portrait' },
    });

    const noSubs = await runJson([
      'blender',
      'assemble',
      manifest,
      '--out',
      path.join(root, 'out.mp4'),
      '--no-subtitles',
      '--dry-run',
    ]);
    expect(noSubs.code, noSubs.err).toBe(0);
    expect(noSubs.body.data.plan).toMatchObject({ cue_count: 0, stages: ['concat'] });
  });

  it('returns setup guide when unconfigured, ingests endpoint GLB into blender lib, and skips lib when requested', async () => {
    const root = tempDir();
    const img = path.join(root, 'prop.png');
    fs.writeFileSync(img, 'png-bytes');
    setenv('ONSET_IMAGE3D_URL', '');
    setenv('ONSET_IMAGE3D_CMD', '');

    const unconfigured = await runJson(['blender', 'image-to-3d', img]);
    expect(unconfigured.code, unconfigured.err).toBe(0);
    expect(unconfigured.body.data).toMatchObject({ ok: false, configured: false });
    expect(unconfigured.body.data.setup_guide.hunyuan3d_hint).toContain('Hunyuan3D-2mini');

    const glb = makeValidGlb();
    setImageTo3dHooksForTesting({
      fetchFn: async () => new Response(new Uint8Array(glb), { headers: { 'content-type': 'model/gltf-binary' } }),
      execFileFn: async (_file, args) => {
        fs.writeFileSync(args[args.indexOf('--out') + 1]!, glb);
        return { stdout: '', stderr: '' };
      },
    });

    const fromHttp = await runJson([
      'blender',
      'image-to-3d',
      img,
      '--out',
      path.join(root, 'prop.glb'),
      '--endpoint',
      'http://127.0.0.1:8080/generate',
      '--lib-dir',
      root,
      '--name',
      'Generated Prop',
      '--tag',
      'hero',
    ]);
    expect(fromHttp.code, fromHttp.err).toBe(0);
    expect(fromHttp.body.data).toMatchObject({ ok: true, backend: 'endpoint', normalized: false });
    const libId = fromHttp.body.data.library_entry.id as string;
    expect(libId).toMatch(/^glb-/);

    const listed = await runJson(['blender', 'lib', 'list', '--tag', 'hero', '--dir', root]);
    expect(listed.code, listed.err).toBe(0);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].metadata.backend).toBe('endpoint');

    const fromCmd = await runJson([
      'blender',
      'image-to-3d',
      img,
      '--out',
      path.join(root, 'prop-cmd.glb'),
      '--cmd',
      'mock-h3d --in {input} --out {output}',
      '--save-to-lib=false',
    ]);
    expect(fromCmd.code, fromCmd.err).toBe(0);
    expect(fromCmd.body.data.ok).toBe(true);
    expect(fromCmd.body.data.library_entry).toBeUndefined();
  });
});
