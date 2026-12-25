import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { hasFfmpeg, Buffer as OutBuffer, run, setenv, tempDir, writeExecutable } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = [
  'blender_check',
  'blender_run',
  'blender_export_glb',
  'blender_render',
  'blender_rig_audit',
  'media_film_scan',
];

async function runJson(args: string[]): Promise<{ code: number; body: any; out: string; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const separator = args.indexOf('--');
  const full = separator >= 0 ? [...args.slice(0, separator), '--json', ...args.slice(separator)] : [...args, '--json'];
  const code = await run(full, out, err);
  return { code, body: JSON.parse(out.text), out: out.text, err: err.text };
}

function fakeBlender(root: string): string {
  const executable = path.join(root, 'fake-blender.cjs');
  writeExecutable(
    executable,
    `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('Blender 5.3.0'); process.exit(0); }
if (process.env.FAKE_BLENDER_CAPTURE) fs.writeFileSync(process.env.FAKE_BLENDER_CAPTURE, JSON.stringify(args));
if (process.env.FAKE_BLENDER_CODE) process.exit(Number(process.env.FAKE_BLENDER_CODE));
const separator = args.indexOf('--');
const toolArgs = separator >= 0 ? args.slice(separator + 1) : [];
const toolIndex = toolArgs.indexOf('--tool');
const tool = toolIndex >= 0 ? toolArgs[toolIndex + 1] : 'script';
const pythonIndex = args.indexOf('--python');
if (pythonIndex >= 0 && fs.readFileSync(args[pythonIndex + 1], 'utf8').includes('rig_audit.py')) {
  console.log('ONSET_BLENDER_JSON:' + JSON.stringify({ok:true,kind:'rig_audit',read_only:true,armatures:[{name:'HeroRig',issues:['non_finite_probe_matrix:Hand'],restored:true,deformation:[{mesh:'Body',missing_bones:['CTRL'],unweighted_vertices:2}]}]}));
  process.exit(0);
}
const value = (flag) => { const i = toolArgs.indexOf(flag); return i >= 0 ? toolArgs[i + 1] : ''; };
if (tool === 'export_glb_qa') fs.writeFileSync(value('--out'), 'glb');
if (tool === 'render_batch') {
  const out = value('--out');
  const frame = path.join(out, 'frame-000001.png');
  fs.copyFileSync(process.env.FAKE_FRAME_SOURCE, frame);
  console.log('ONSET_BLENDER_JSON:' + JSON.stringify({ok:true,tool,outputs:[{frame:1,path:frame,sec_per_image:0.01}]}));
  process.exit(0);
}
const pass = process.env.FAKE_QA_PASS === 'false' ? false : (tool === 'export_glb_qa' || process.env.FAKE_QA_PASS === 'true' ? true : undefined);
console.log('ONSET_BLENDER_JSON:' + JSON.stringify({ok:true,tool,pass,triangle_count:12,has_uvs:true,has_materials:true,bounds:{min:[0,0,-1],max:[1,1,1]},missing_textures:[]}));
`,
  );
  return executable;
}

describe('blender CLI-only registration and strict compact MCP +0 B budget', () => {
  it('keeps every operation out of both MCP profiles and leaves compact schema bytes unchanged', () => {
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

describe.skipIf(process.platform === 'win32')('blender CLI with deterministic mock executable', () => {
  it('checks discovery and runs a built-in tool with bounded timeout and cleaned temporary script', async () => {
    const root = tempDir();
    setenv('BLENDER_EXE', fakeBlender(root));
    const checked = await runJson(['blender', 'check', '--project', root]);
    expect(checked.code, checked.err).toBe(0);
    expect(checked.body.data).toMatchObject({ installed: true, supported: true, version: { raw: '5.3.0' } });

    const capture = path.join(root, 'args.json');
    setenv('FAKE_BLENDER_CAPTURE', capture);
    const result = await runJson([
      'blender',
      'run',
      '--tool',
      'env_report',
      '--empty',
      '--timeout',
      '7',
      '--',
      '--limit',
      '2',
    ]);
    expect(result.code, result.err).toBe(0);
    expect(result.body.op).toBe('blender_run');
    expect(result.body.data.data.tool).toBe('env_report');
    const args = JSON.parse(fs.readFileSync(capture, 'utf8')) as string[];
    expect(args.slice(-2)).toEqual(['--limit', '2']);
    const generated = args[args.indexOf('--python') + 1]!;
    expect(fs.existsSync(generated)).toBe(false);
  });

  it('maps --require-pass to exit 3 and Blender unavailability to exit 2 in JSON envelopes', async () => {
    const root = tempDir();
    setenv('BLENDER_EXE', fakeBlender(root));
    setenv('FAKE_QA_PASS', 'false');
    const qa = await runJson(['blender', 'run', '--tool', 'env_report', '--empty', '--require-pass']);
    expect(qa.code).toBe(3);
    expect(qa.body).toMatchObject({ ok: false, code: 3 });
    expect(qa.body.error).toContain('pass=true');

    setenv('FAKE_QA_PASS', 'true');
    setenv('FAKE_BLENDER_CODE', '2');
    const missing = await runJson(['blender', 'run', '--tool', 'env_report', '--empty']);
    expect(missing.code).toBe(2);
    expect(missing.body).toMatchObject({ ok: false, code: 2 });
  });

  it('rejects output traversal without executing the mock Blender job', async () => {
    const root = tempDir();
    const capture = path.join(root, 'should-not-exist.json');
    setenv('BLENDER_EXE', fakeBlender(root));
    setenv('FAKE_BLENDER_CAPTURE', capture);
    const result = await runJson(['blender', 'run', '--tool', 'export_glb_qa', '--empty', '--', '--out', '../escape']);
    expect(result.code).toBe(1);
    expect(result.body.error).toContain('目录遍历');
    expect(fs.existsSync(capture)).toBe(false);
  });

  it('audits a rig without saving the source blend', async () => {
    const root = tempDir();
    const input = path.join(root, 'character.blend');
    fs.writeFileSync(input, 'original-blend');
    setenv('BLENDER_EXE', fakeBlender(root));
    const result = await runJson(['blender', 'rig-audit', '--blend', input]);
    expect(result.code, result.err).toBe(0);
    expect(result.body.data).toMatchObject({ ok: true, available: true, read_ledger: { blend_saves: 0 } });
    expect(fs.readFileSync(input, 'utf8')).toBe('original-blend');
  });

  it('fails a launched audit process with raw exit code 2 after version detection succeeds', async () => {
    const root = tempDir();
    const input = path.join(root, 'character.blend');
    fs.writeFileSync(input, 'original-blend');
    setenv('BLENDER_EXE', fakeBlender(root));
    setenv('FAKE_BLENDER_CODE', '2');
    const result = await runJson(['blender', 'rig-audit', '--blend', input]);
    expect(result.code).toBe(2);
    expect(result.body).toMatchObject({ ok: false, code: 2 });
    expect(result.body.error).toContain('Blender 执行失败');
    expect(result.out).not.toContain('只读检查清单');
    expect(fs.readFileSync(input, 'utf8')).toBe('original-blend');
  });

  it('prints audit issues and restoration results without --json', async () => {
    const root = tempDir();
    const input = path.join(root, 'character.blend');
    fs.writeFileSync(input, 'original-blend');
    setenv('BLENDER_EXE', fakeBlender(root));
    const out = new OutBuffer();
    const err = new OutBuffer();
    const code = await run(['blender', 'rig-audit', '--blend', input], out, err);
    expect(code, err.text).toBe(0);
    expect(out.text).toContain('HeroRig');
    expect(out.text).toContain('non_finite_probe_matrix:Hand');
    expect(out.text).toContain('Body 缺少骨骼：CTRL');
    expect(out.text).toContain('Body 未加权顶点：2');
    expect(out.text).toContain('姿态恢复：成功');
  });

  it('prints the actual fallback checklist without --json', async () => {
    const root = tempDir();
    const input = path.join(root, 'character.blend');
    fs.writeFileSync(input, 'original-blend');
    setenv('BLENDER_EXE', path.join(root, 'missing-blender'));
    setenv('PATH', '');
    const out = new OutBuffer();
    const code = await run(['blender', 'rig-audit', '--blend', input], out, out);
    expect(code, out.text).toBe(0);
    expect(out.text).toContain('Blender 不可用');
    expect(out.text).toContain('- armatures_and_bones');
    expect(out.text).toContain('- deformation_weights');
    expect(out.text).toContain('- pose_restoration');
  });

  it('exports GLB and generates the manifest and Three.js snippet through the CLI', async () => {
    const root = tempDir();
    const blend = path.join(root, 'input.blend');
    const out = path.join(root, 'asset.glb');
    fs.writeFileSync(blend, 'blend');
    setenv('BLENDER_EXE', fakeBlender(root));
    const result = await runJson([
      'blender',
      'export-glb',
      '--blend',
      blend,
      '--out',
      out,
      '--max-triangles',
      '100',
      '--require-pass',
    ]);
    expect(result.code, result.err).toBe(0);
    expect(result.body.data.manifest).toMatchObject({ triangleCount: 12, hasUVs: true, hasMaterials: true });
    expect(fs.existsSync(path.join(root, 'asset-manifest.json'))).toBe(true);
    expect(fs.readFileSync(path.join(root, 'three-stage-snippet.js'), 'utf8')).toContain('createCinemaStage');
  });
});

describe.skipIf(!hasFfmpeg)('film scan CLI with real FFmpeg', () => {
  it('scans a video and emits structured suspicious frames', async () => {
    const root = tempDir();
    const video = path.join(root, 'film.mp4');
    const made = spawnSync(
      'ffmpeg',
      ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=32x32:r=5:d=1', '-pix_fmt', 'yuv420p', video],
      { encoding: 'utf8' },
    );
    expect(made.status, made.stderr).toBe(0);
    const result = await runJson(['media', 'film-scan', video, '--width', '16', '--height', '16']);
    expect(result.code, result.err).toBe(0);
    expect(result.body.data).toMatchObject({ ok: true, frame_count: 5, input_kind: 'video', suspicious_frames: [] });
  }, 30_000);
});

describe.skipIf(process.platform === 'win32' || !hasFfmpeg)(
  'blender render CLI with mock Blender and real FFmpeg',
  () => {
    it('encodes a real MP4 and writes the HyperFrames scene wrapper', async () => {
      const root = tempDir();
      const fixture = path.join(root, 'fixture.png');
      const made = spawnSync(
        'ffmpeg',
        ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:size=64x48', '-frames:v', '1', fixture],
        { encoding: 'utf8' },
      );
      expect(made.status, made.stderr).toBe(0);
      const blend = path.join(root, 'shot.blend');
      fs.writeFileSync(blend, 'blend');
      setenv('BLENDER_EXE', fakeBlender(root));
      setenv('FAKE_FRAME_SOURCE', fixture);
      process.chdir(root);
      const result = await runJson([
        'blender',
        'render',
        '--blend',
        blend,
        '--out',
        'frames',
        '--engine',
        'BLENDER_WORKBENCH',
        '--preset',
        'preview',
        '--res',
        '64x48',
        '--fps',
        '30',
        '--frames',
        '1',
        '--safe-area',
        '0,0.2,0.05,0.1',
        '--to-scene',
        'scene',
      ]);
      expect(result.code, result.err).toBe(0);
      expect(fs.statSync(path.join(root, 'scene', 'blender.mp4')).size).toBeGreaterThan(0);
      expect(fs.existsSync(path.join(root, 'scene', 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(root, 'scene', 'scene-meta.json'))).toBe(true);
      const probed = spawnSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=width,height,r_frame_rate',
          '-of',
          'json',
          path.join(root, 'scene', 'blender.mp4'),
        ],
        { encoding: 'utf8' },
      );
      expect(probed.status, probed.stderr).toBe(0);
      expect(JSON.parse(probed.stdout).streams[0]).toMatchObject({ width: 64, height: 48, r_frame_rate: '30/1' });
    }, 30_000);
  },
);
