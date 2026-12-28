import { Buffer as NodeBuffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer, run, tempDir } from './testutil';
import { describeToolCatalog } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const opName = 'scene_splice';

async function runJson(args: string[]) {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await run([...args, '--json'], stdout, stderr);
  return { code, body: JSON.parse(stdout.text), stderr: stderr.text };
}

function makeClip(filePath: string, color: string, frames: number, fps: number, withAudio: boolean): void {
  const dur = (frames / fps).toFixed(6);
  const res = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=64x64:r=${fps}:d=${dur}`,
      ...(withAudio ? ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${dur}`] : []),
      '-frames:v',
      String(frames),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-bf',
      '0',
      '-pix_fmt',
      'yuv420p',
      ...(withAudio ? ['-c:a', 'aac', '-ar', '48000', '-ac', '2'] : ['-an']),
      filePath,
    ],
    { encoding: 'utf8' },
  );
  if (res.status !== 0) throw new Error(res.stderr || 'ffmpeg failed');
}

describe('scene splice CLI registration, +0 B MCP budget, and splice execution', () => {
  it('keeps scene_splice CLI-only with exact +0 B compact MCP core delta', () => {
    const op = findOp(opName)!;
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      removeOp(opName);
      const after = JSON.stringify(describeToolCatalog('orchestrator').exposed);
      expect(NodeBuffer.byteLength(after) - NodeBuffer.byteLength(before)).toBe(0);
      expect(after).toBe(before);
    } finally {
      defineOp(op);
    }
    const catalog = describeToolCatalog('orchestrator');
    expect(opScopes(op)).toEqual(['cli']);
    expect(CompactCoreOps.has(opName)).toBe(false);
    expect(catalog.exposed.some((tool) => tool.name === opName)).toBe(false);
    expect(catalog.all.some((tool) => tool.name === opName)).toBe(false);
  });

  it('renders --help with flags and real CLI example', async () => {
    const out = new Buffer();
    const err = new Buffer();
    expect(await run(['scene', 'splice', '--help'], out, err)).toBe(0);
    expect(out.text).toContain('onset scene splice');
    expect(out.text).toContain('--patch');
    expect(out.text).toContain('--range');
    expect(out.text).toContain('--out');
  });

  it('rejects invalid --range values', async () => {
    const dir = tempDir();
    const bad = await runJson([
      'scene',
      'splice',
      path.join(dir, 'base.mp4'),
      '--patch',
      path.join(dir, 'patch.mp4'),
      '--range',
      '20:10',
      '--out',
      path.join(dir, 'out.mp4'),
    ]);
    expect(bad.code).toBe(1);
    expect(bad.body.ok).toBe(false);
  });

  it.skipIf(!hasFfmpeg)(
    'splices a 10-frame patch into a 30-frame MP4 preserving frame count and A/V parity',
    async () => {
      const dir = tempDir();
      const base = path.join(dir, 'base.mp4');
      const patch = path.join(dir, 'patch.mp4');
      const out = path.join(dir, 'out.mp4');
      makeClip(base, '#ff0000', 30, 30, true);
      makeClip(patch, '#0000ff', 10, 30, false);

      const res = await runJson(['scene', 'splice', base, '--patch', patch, '--range', '10:20', '--out', out]);
      expect(res.code, res.stderr).toBe(0);
      expect(fs.existsSync(out)).toBe(true);
      expect(res.body.data.totalFrames).toBe(30);
      expect(res.body.data.hasAudio).toBe(true);
      expect(res.body.data.avDeltaSec).toBeLessThan(0.05);
    },
  );
});
