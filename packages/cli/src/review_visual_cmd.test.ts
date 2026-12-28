import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { recordActivity } from '@onset/engine/activity';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer, run, tempDir } from './testutil';
import { describeToolCatalog } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const wave19aOps = ['review_visual_diff', 'review_keep_or_revert'];

function writeSolidPng(filePath: string, w: number, h: number, r: number, g: number, b: number): void {
  const raw = globalThis.Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i += 3) {
    raw[i] = r;
    raw[i + 1] = g;
    raw[i + 2] = b;
  }
  const res = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      `${w}x${h}`,
      '-i',
      'pipe:0',
      '-c:v',
      'png',
      filePath,
    ],
    { input: raw },
  );
  if (res.status !== 0) throw new Error(res.stderr.toString());
}

async function runJson(args: string[]) {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await run([...args, '--json'], stdout, stderr);
  return { code, body: JSON.parse(stdout.text), stderr: stderr.text };
}

describe('Wave 19A CLI registration & +0 B compact MCP core delta', () => {
  it('keeps review_visual_diff and review_keep_or_revert CLI-only and scene_encode flags cliOnly (+0 B)', () => {
    const ops = wave19aOps.map((name) => findOp(name)!);
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      for (const name of wave19aOps) removeOp(name);
      const after = JSON.stringify(describeToolCatalog('orchestrator').exposed);
      expect(globalThis.Buffer.byteLength(after) - globalThis.Buffer.byteLength(before)).toBe(0);
      expect(after).toBe(before);
    } finally {
      for (const op of ops) defineOp(op);
    }
    const catalog = describeToolCatalog('orchestrator');
    for (const op of ops) {
      expect(opScopes(op)).toEqual(['cli']);
      expect(CompactCoreOps.has(op.name)).toBe(false);
      expect(catalog.exposed.some((t) => t.name === op.name)).toBe(false);
      expect(catalog.all.some((t) => t.name === op.name)).toBe(false);
    }
    const encodeTool = catalog.all.find((t) => t.name === 'scene_encode')!;
    expect(encodeTool.inputSchema.properties).not.toHaveProperty('capture');
    expect(encodeTool.inputSchema.properties).not.toHaveProperty('keyframes');
    expect(encodeTool.inputSchema.properties).not.toHaveProperty('sheet');
    expect(findOp('media_film_scan')!.params).toHaveProperty('xt');
  });

  it('rejects invalid scene encode --capture, --keyframes, and --sheet without --keyframes', async () => {
    const dir = tempDir();
    const badCap = await runJson(['scene', 'encode', dir, '--capture', 'vulkan']);
    expect(badCap.code).toBe(1);
    expect(badCap.body.ok).toBe(false);

    const badKf = await runJson(['scene', 'encode', dir, '--keyframes', '-1,2']);
    expect(badKf.code).toBe(1);
    expect(badKf.body.error).toContain('keyframes');

    const sheetOnly = await runJson(['scene', 'encode', dir, '--sheet', path.join(dir, 's.jpg')]);
    expect(sheetOnly.code).toBe(1);
    expect(sheetOnly.body.error).toContain('keyframes');
  });

  it.skipIf(!hasFfmpeg)(
    'runs visual-diff, keep-or-revert (with dry-run and rollback), and film-scan --xt',
    async () => {
      const dir = tempDir();
      const htmlPath = path.join(dir, 'index.html');
      const beforeHtml = '<html><body>before</body></html>\n';
      const afterHtml = '<html><body>after</body></html>\n';
      fs.writeFileSync(htmlPath, afterHtml);
      const entry = recordActivity(dir, {
        actor: 'agent',
        action: 'write',
        summary: 'bad tweak',
        files: [{ path: 'index.html', status: 'modified', beforeContent: beforeHtml, afterContent: afterHtml }],
      });
      const ref = path.join(dir, 'ref.png');
      const same = path.join(dir, 'same.png');
      const dark = path.join(dir, 'dark.png');
      writeSolidPng(ref, 32, 32, 180, 180, 180);
      writeSolidPng(same, 32, 32, 180, 180, 180);
      writeSolidPng(dark, 32, 32, 20, 20, 20);

      const vdOk = await runJson(['review', 'visual-diff', ref, same, '--strict']);
      expect(vdOk.code, vdOk.stderr).toBe(0);
      expect(vdOk.body.data.same_image).toBe(true);
      expect(vdOk.body.data.passed).toBe(true);

      const vdFail = await runJson(['review', 'visual-diff', ref, dark, '--strict']);
      expect(vdFail.code).toBe(1);
      expect(vdFail.body.ok).toBe(false);

      const korDry = await runJson([
        'review',
        'keep-or-revert',
        dir,
        '--before',
        ref,
        '--after',
        dark,
        '--revert-entry',
        entry.id,
        '--dry-run',
      ]);
      expect(korDry.code, korDry.stderr).toBe(0);
      expect(korDry.body.data.verdict).toBe('revert');
      expect(korDry.body.data.rollback.executed).toBe(false);
      expect(fs.readFileSync(htmlPath, 'utf8')).toBe(afterHtml);

      const kor = await runJson([
        'review',
        'keep-or-revert',
        dir,
        '--before',
        ref,
        '--after',
        dark,
        '--revert-entry',
        entry.id,
      ]);
      expect(kor.code, kor.stderr).toBe(0);
      expect(kor.body.data.verdict).toBe('revert');
      expect(kor.body.data.rollback.executed).toBe(true);
      expect(fs.readFileSync(htmlPath, 'utf8')).toBe(beforeHtml);

      // Verify media film-scan --xt emits xt.jpg and xt_slitscan payload
      const video = path.join(dir, 'sample.mp4');
      const xtJpg = path.join(dir, 'xt.jpg');
      const gen = spawnSync('ffmpeg', [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=#334455:s=64x36:r=12:d=0.4',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        video,
      ]);
      expect(gen.status).toBe(0);
      const scan = await runJson(['media', 'film-scan', video, '--width', '32', '--height', '18', '--xt', xtJpg]);
      expect(scan.code, scan.stderr).toBe(0);
      expect(scan.body.data.xt).toBe(xtJpg);
      expect(fs.existsSync(xtJpg)).toBe(true);
    },
  );
});
