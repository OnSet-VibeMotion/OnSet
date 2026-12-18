import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PinnedVersion } from '@onset/engine/hyperframes';
import * as mediaprobe from '@onset/engine/mediaprobe';
import { previewOutputPath } from '@onset/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { Buffer as OutBuffer, run, setenv } from './testutil';
import { CompactCoreOps, describeToolCatalog, searchTools, toolCategory } from './toolsmcp';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-cli-preview-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('Wave 5-B CLI ops: media_blink_map, scene --preview, and +0 B MCP budget', () => {
  it('adds +0 B to eager compact MCP schemas while exposing media_blink_map and scene_encode --preview', () => {
    expect(CompactCoreOps.has('media_blink_map')).toBe(false);
    expect(CompactCoreOps.has('scene_encode')).toBe(false);
    expect(toolCategory('media_blink_map').id).toBe('media');

    const catalog = describeToolCatalog('orchestrator', '');
    // scene_run is in CompactCoreOps, so its preview flag MUST be cliOnly (not present in eager MCP schema)
    const sceneRunTool = catalog.exposed.find((t) => t.name === 'scene_run');
    expect(sceneRunTool).toBeDefined();
    expect(sceneRunTool!.inputSchema.properties).not.toHaveProperty('preview');

    // media_blink_map is discoverable via tool_search and executable via tool_call
    expect(catalog.routedNames.has('media_blink_map')).toBe(true);
    const blinkSearch = searchTools(catalog, { query: 'blink_map' });
    expect(blinkSearch.isError).toBe(false);
    expect(blinkSearch.text).toContain('media_blink_map');

    // scene_encode exposes preview param via tool_search / tool_call (outside CompactCoreOps)
    const encodeTool = catalog.all.find((t) => t.name === 'scene_encode');
    expect(encodeTool?.inputSchema.properties).toHaveProperty('preview');
  });

  it.skipIf(!hasFfmpeg)('runs onset media blink-map --json on smooth and flashing videos', async () => {
    const dir = tempDir();
    const smoothMp4 = path.join(dir, 'smooth.mp4');
    const flashMp4 = path.join(dir, 'flash.mp4');
    expect(
      spawnSync('ffmpeg', [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=#203040:s=320x180:r=30:d=0.6',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        smoothMp4,
      ]).status,
    ).toBe(0);
    expect(
      spawnSync('ffmpeg', [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        "color=c=black:s=320x180:r=30:d=0.6,geq=lum='if(eq(N,7),248,32)':cb=128:cr=128",
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        flashMp4,
      ]).status,
    ).toBe(0);

    const execJson = async (cwd: string, args: string[]) => {
      const old = process.cwd();
      process.chdir(cwd);
      try {
        const out = new OutBuffer();
        const err = new OutBuffer();
        const code = await run(args, out, err);
        expect(code, err.text || out.text).toBe(0);
        const envelope = JSON.parse(out.text);
        expect(envelope.ok).toBe(true);
        return envelope.data;
      } finally {
        process.chdir(old);
      }
    };

    const smoothJson = await execJson(dir, ['media', 'blink-map', smoothMp4, '--json']);
    expect(smoothJson.passed).toBe(true);
    expect(smoothJson.flickerFrames).toEqual([]);

    const flashJson = await execJson(dir, ['media', 'blink-map', flashMp4, '--json']);
    expect(flashJson.passed).toBe(false);
    expect(flashJson.flickerFrames).toContain(7);
    expect(flashJson.flickerScore).toBeGreaterThan(15);
  });

  it.skipIf(!hasFfmpeg)(
    'renders half-res ultrafast preview to isolated path without touching production out.mp4 or cache',
    async () => {
      const dir = tempDir();
      const sceneDir = path.join(dir, 'scenes', 'scene-001');
      fs.mkdirSync(sceneDir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'onset.conf'), 'RENDERER=claude\n');
      fs.writeFileSync(
        path.join(dir, 'frame.md'),
        '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n',
      );
      fs.writeFileSync(path.join(sceneDir, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:01,000\nhello\n');
      fs.writeFileSync(
        path.join(sceneDir, 'scene.json'),
        JSON.stringify({
          id: 'scene-001',
          duration_seconds: 1,
          output: 'out.mp4',
          transcript: 'transcript.srt',
          text: 'hello',
        }),
      );
      fs.writeFileSync(path.join(sceneDir, 'index.html'), '<!doctype html><html><body>hi</body></html>');
      // Seed sentinel production output & render cache to guarantee --preview NEVER overwrites them
      const prodMp4 = path.join(sceneDir, 'out.mp4');
      const prodCache = path.join(sceneDir, '.onset-render.json');
      fs.writeFileSync(prodMp4, 'PROD-HD-SENTINEL');
      fs.writeFileSync(prodCache, '{"sentinel":true}\n');

      // Fake HyperFrames CLI that emits a real 1920x1080 draft MP4 via ffmpeg when invoked with --quality draft
      const fakeCliDir = path.join(dir, 'fake-hf-cli');
      const binDir = path.join(fakeCliDir, 'node_modules', '.bin');
      fs.mkdirSync(binDir, { recursive: true });
      fs.writeFileSync(path.join(fakeCliDir, '.onset-cli'), PinnedVersion);
      const fakeScript = path.join(binDir, 'hyperframes');
      fs.writeFileSync(
        fakeScript,
        `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--output');
const outFile = outIdx >= 0 ? args[outIdx + 1] : 'out.mp4';
fs.mkdirSync(path.dirname(outFile), { recursive: true });
const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=#1e293b:s=1920x1080:r=30:d=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', outFile]);
process.exit(r.status ?? 1);
`,
        { mode: 0o755 },
      );

      // Fake browser stub (triggers QAProbeUnavailableError -> clean fallback to hyperframes draft + half-res ultrafast transcode)
      const fakeBrowser = path.join(dir, 'fake-browser');
      fs.writeFileSync(fakeBrowser, '#!/bin/sh\necho "fake browser"\n', { mode: 0o755 });

      setenv('ONSET_HYPERFRAMES_CLI_DIR', fakeCliDir);
      setenv('ONSET_BROWSER', fakeBrowser);
      setenv('HYPERFRAMES_BROWSER_PATH', fakeBrowser);

      const oldCwd = process.cwd();
      process.chdir(dir);
      let data: Record<string, unknown>;
      try {
        const out = new OutBuffer();
        const err = new OutBuffer();
        const code = await run(['scene', 'encode', sceneDir, '--preview', '--json'], out, err);
        expect(code, err.text || out.text).toBe(0);
        const envelope = JSON.parse(out.text);
        expect(envelope.ok).toBe(true);
        data = envelope.data;
      } finally {
        process.chdir(oldCwd);
      }
      expect(data.preview).toBe(true);
      expect(data.width_px).toBe(960);
      expect(data.height_px).toBe(540);
      expect(data.preset).toBe('ultrafast');
      const previewPath = String(data.output);
      expect(previewPath).toBe(previewOutputPath({ directory: sceneDir, output: 'out.mp4' }));
      expect(fs.existsSync(previewPath)).toBe(true);

      const probed = mediaprobe.newToolchain(process.env as Record<string, string>).probe(previewPath);
      expect(probed.video?.width_px).toBe(960);
      expect(probed.video?.height_px).toBe(540);
      expect(probed.audio).toBeNull();

      // Production output & render cache must remain 100% untouched!
      expect(fs.readFileSync(prodMp4, 'utf8')).toBe('PROD-HD-SENTINEL');
      expect(fs.readFileSync(prodCache, 'utf8')).toBe('{"sentinel":true}\n');
    },
  );
});
