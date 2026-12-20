import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mediaprobe from '@onset/engine/mediaprobe';
import { accumulateLinearRgb, shutterSampleTimes } from '@onset/engine/motionblur';
import { afterEach, describe, expect, it } from 'vitest';
import { Buffer as OutBuffer, run } from './testutil';
import { CompactCoreOps, describeToolCatalog, searchTools, toolCategory } from './toolsmcp';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-cli-motionblur-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function renderBoxRgb(w: number, h: number, cx: number, cy: number, bw: number, bh: number): Uint8Array {
  const rgb = new Uint8Array(w * h * 3);
  const x0 = cx - bw / 2;
  const x1 = cx + bw / 2;
  const y0 = cy - bh / 2;
  const y1 = cy + bh / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const v = x >= x0 && x < x1 && y >= y0 && y < y1 ? 245 : 16;
      rgb[i] = v;
      rgb[i + 1] = v;
      rgb[i + 2] = v;
    }
  }
  return rgb;
}

describe('Wave 10-A CLI & MCP wiring: motion blur flags + media_smear_probe (+0 B MCP budget)', () => {
  it('preserves +0 B eager compact MCP schema while exposing motion_blur flags and media_smear_probe', () => {
    expect(CompactCoreOps.has('media_smear_probe')).toBe(false);
    expect(CompactCoreOps.has('scene_encode')).toBe(false);
    expect(toolCategory('media_smear_probe').id).toBe('media');

    const catalog = describeToolCatalog('orchestrator', '');
    // scene_run & scene_run_all are in CompactCoreOps, so motion_blur / shutter_angle MUST be cliOnly
    for (const coreName of ['scene_run', 'scene_run_all']) {
      const tool = catalog.exposed.find((t) => t.name === coreName);
      expect(tool, `${coreName} should exist in exposed compact tools`).toBeDefined();
      expect(tool!.inputSchema.properties).not.toHaveProperty('motion_blur');
      expect(tool!.inputSchema.properties).not.toHaveProperty('shutter_angle');
    }

    // media_smear_probe is routed via tool_search + tool_call
    expect(catalog.routedNames.has('media_smear_probe')).toBe(true);
    const found = searchTools(catalog, { query: 'smear_probe' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('media_smear_probe');

    // scene_encode exposes motion_blur & shutter_angle via tool_search / tool_call (outside CompactCoreOps)
    const encodeTool = catalog.all.find((t) => t.name === 'scene_encode');
    expect(encodeTool?.inputSchema.properties).toHaveProperty('motion_blur');
    expect(encodeTool?.inputSchema.properties).toHaveProperty('shutter_angle');
  });

  it('rejects invalid --motion-blur mode, invalid --shutter-angle, and --preview combined with motion blur', async () => {
    const dir = tempDir();
    const runCmd = async (args: string[]) => {
      const out = new OutBuffer();
      const err = new OutBuffer();
      const code = await run(args, out, err);
      return { code, out: out.text, err: err.text };
    };

    const badMode = await runCmd(['scene', 'encode', dir, '--motion-blur', '16x', '--json']);
    expect(badMode.code).toBe(1);
    expect(JSON.parse(badMode.out).ok).toBe(false);

    const badAngle = await runCmd([
      'scene',
      'encode',
      dir,
      '--motion-blur',
      'auto',
      '--shutter-angle',
      '450',
      '--json',
    ]);
    expect(badAngle.code).toBe(1);
    expect(JSON.parse(badAngle.out).error).toContain('shutter_angle');

    for (const cmdArgs of [
      ['scene', 'encode', dir, '--motion-blur', 'auto', '--shutter-angle', '0', '--json'],
      ['scene', 'run', dir, '--motion-blur', 'auto', '--shutter-angle', '0', '--json'],
      ['scene', 'run-all', dir, '--motion-blur', 'auto', '--shutter-angle', '0', '--json'],
    ]) {
      const zeroAngle = await runCmd(cmdArgs);
      expect(zeroAngle.code).toBe(1);
      expect(JSON.parse(zeroAngle.out).error).toContain('shutter_angle');
    }

    const zeroBlurred = await runCmd(['media', 'smear-probe', dir, '--blurred-threshold', '0', '--json']);
    expect(zeroBlurred.code).toBe(1);
    expect(JSON.parse(zeroBlurred.out).error).toContain('blurred_threshold');

    const zeroStrobing = await runCmd(['media', 'smear-probe', dir, '--strobing-threshold', '0', '--json']);
    expect(zeroStrobing.code).toBe(1);
    expect(JSON.parse(zeroStrobing.out).error).toContain('strobing_threshold');

    const previewConflict = await runCmd(['scene', 'encode', dir, '--preview', '--motion-blur', 'auto', '--json']);
    expect(previewConflict.code).toBe(1);
    expect(JSON.parse(previewConflict.out).error).toContain('preview');
  });

  it.skipIf(!hasFfmpeg)('runs onset media smear-probe --json on sharp strobing vs blurred MP4s', async () => {
    const dir = tempDir();
    const toolchain = mediaprobe.newToolchain(process.env as Record<string, string>);
    const sharpMp4 = path.join(dir, 'sharp.mp4');
    const blurMp4 = path.join(dir, 'blurred.mp4');
    const w = 320;
    const h = 180;
    const fps = 30;
    const totalFrames = 14;

    const encodeSeq = async (dest: string, samples: number) => {
      await mediaprobe.encodeRawRgbVideoFromPipe(toolchain, {
        dest,
        widthPx: w,
        heightPx: h,
        fps,
        totalFrames,
        preset: 'ultrafast',
        writeFrames: async (writeRgb) => {
          for (let f = 0; f < totalFrames; f++) {
            const times = shutterSampleTimes(f, fps, totalFrames, {
              shutterAngle: 180,
              samples,
              alignment: 'centered',
            });
            const subs = times.map((t) => renderBoxRgb(w, h, 48 + t * fps * 14, 90, 56, 56));
            await writeRgb(samples > 1 ? accumulateLinearRgb(subs) : subs[0]!);
          }
        },
      });
    };

    await encodeSeq(sharpMp4, 1);
    await encodeSeq(blurMp4, 4);

    const exec = async (args: string[]) => {
      const out = new OutBuffer();
      const err = new OutBuffer();
      const code = await run(args, out, err);
      return { code, json: JSON.parse(out.text), err: err.text };
    };

    const sharpRes = await exec(['media', 'smear-probe', sharpMp4, '--json']);
    expect(sharpRes.code).toBe(0);
    expect(sharpRes.json.ok).toBe(true);
    expect(sharpRes.json.data.passed).toBe(false);
    expect(sharpRes.json.data.summary.verdict).toBe('strobing');

    const sharpStrict = await exec(['media', 'smear-probe', sharpMp4, '--strict', '--json']);
    expect(sharpStrict.code).toBe(1);
    expect(sharpStrict.json.ok).toBe(false);

    const blurRes = await exec(['media', 'smear-probe', blurMp4, '--strict', '--json']);
    expect(blurRes.code).toBe(0);
    expect(blurRes.json.ok).toBe(true);
    expect(blurRes.json.data.passed).toBe(true);
    expect(blurRes.json.data.summary.verdict).toBe('blurred');
    expect(blurRes.json.data.summary.median_smear_ratio).toBeLessThan(sharpRes.json.data.summary.median_smear_ratio);
  });
});
