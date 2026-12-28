import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';
import './character_cmd';

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new OutBuffer();
  const stderr = new OutBuffer();
  const code = await execute(args, stdout, stderr);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

function makePng(width: number, height: number): globalThis.Buffer {
  const buf = globalThis.Buffer.alloc(33);
  buf.writeUInt32BE(0x89504e47, 0);
  buf.writeUInt32BE(0x0d0a1a0a, 4);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 4, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

describe('character CLI commands (+0 B Compact MCP Core)', () => {
  it('keeps character_from_image and character_from_video_face CLI-only (+0 B MCP core)', () => {
    const beforeExposed = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    const beforeAll = JSON.stringify(describeToolCatalog('orchestrator').all);
    const imgOp = findOp('character_from_image')!;
    const faceOp = findOp('character_from_video_face')!;
    expect(imgOp).toBeDefined();
    expect(faceOp).toBeDefined();
    try {
      removeOp('character_from_image');
      removeOp('character_from_video_face');
      expect(JSON.stringify(describeToolCatalog('orchestrator').exposed)).toBe(beforeExposed);
      expect(JSON.stringify(describeToolCatalog('orchestrator').all)).toBe(beforeAll);
    } finally {
      defineOp(imgOp);
      defineOp(faceOp);
    }
    expect(opScopes(imgOp)).toEqual(['cli']);
    expect(opScopes(faceOp)).toEqual(['cli']);
    expect(CompactCoreOps.has('character_from_image')).toBe(false);
    expect(CompactCoreOps.has('character_from_video_face')).toBe(false);
    expect(describeTools('renderer').some((t) => t.name.startsWith('character_'))).toBe(false);
  });

  it('runs character from-image end-to-end and rejects invalid --export targets', async () => {
    const root = tempDir();
    const img = path.join(root, 'hero.png');
    const outDir = path.join(root, 'rig-out');
    fs.writeFileSync(img, makePng(640, 960));

    const res = await runCli([
      'character',
      'from-image',
      img,
      '--out',
      outDir,
      '--style',
      'anime',
      '--export',
      'glb,vrm',
      '--json',
    ]);
    expect(res.code, res.stderr).toBe(0);
    const parsed = JSON.parse(res.stdout) as { ok: boolean; data: { blueprint: any; artifacts: any } };
    expect(parsed.ok).toBe(true);
    expect(parsed.data.blueprint.style).toBe('anime');
    expect(parsed.data.blueprint.exports.map((e: any) => e.target)).toEqual(['glb', 'vrm']);
    expect(fs.existsSync(parsed.data.artifacts.blueprint_path)).toBe(true);
    expect(fs.existsSync(parsed.data.artifacts.qa_manifest_path)).toBe(true);
    expect(fs.existsSync(parsed.data.artifacts.script_path)).toBe(true);

    const bad = await runCli(['character', 'from-image', img, '--out', outDir, '--export', 'bogus']);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('--export');
  });

  it('runs character from-video-face end-to-end and rejects invalid --format values', async () => {
    const root = tempDir();
    const front = path.join(root, 'front.mp4');
    const side = path.join(root, 'side.mp4');
    const outDir = path.join(root, 'face-out');
    fs.writeFileSync(front, 'front-bytes');
    fs.writeFileSync(side, 'side-bytes');

    const res = await runCli([
      'character',
      'from-video-face',
      front,
      '--side-video',
      side,
      '--out',
      outDir,
      '--format',
      'threejs,blend',
      '--json',
    ]);
    expect(res.code, res.stderr).toBe(0);
    const parsed = JSON.parse(res.stdout) as { ok: boolean; data: { blueprint: any; artifacts: any } };
    expect(parsed.ok).toBe(true);
    expect(parsed.data.blueprint.total_shape_keys).toBe(67);
    expect(parsed.data.blueprint.guess_manifest.guessed_regions).toHaveLength(7);
    expect(fs.existsSync(parsed.data.artifacts.guess_manifest_path)).toBe(true);
    expect(fs.existsSync(parsed.data.artifacts.threejs_preview_path)).toBe(true);
    expect(fs.existsSync(parsed.data.artifacts.script_path)).toBe(true);

    const bad = await runCli(['character', 'from-video-face', front, '--out', outDir, '--format', 'bogus']);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('--format');
  });
});
