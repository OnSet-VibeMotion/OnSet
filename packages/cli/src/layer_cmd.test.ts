import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodePngRgba } from '@onset/engine/mediaprobe';
import { afterEach, describe, expect, it } from 'vitest';
import { execute } from './cli';
import { Buffer as OutBuffer } from './testutil';
import { CompactCoreOps, describeToolCatalog, searchTools, toolCategory } from './toolsmcp';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-cli-layer-'));
  temps.push(dir);
  return dir;
}

function makeSolidPng(width: number, height: number, r: number, g: number, b: number, a = 255): Buffer {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
    rgba[i + 3] = a;
  }
  return encodePngRgba({ width, height, rgba });
}

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new OutBuffer();
  const stderr = new OutBuffer();
  const code = await execute(args, stdout, stderr);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('onset layer CLI group & +0 B compact MCP schema budget', () => {
  it('keeps eager compact MCP budget at +0 B while exposing layer_* via tool_search / tool_call', () => {
    const ops = ['layer_prepare', 'layer_generate', 'layer_align', 'layer_render'];
    const catalog = describeToolCatalog('orchestrator', '');
    for (const op of ops) {
      expect(CompactCoreOps.has(op)).toBe(false);
      expect(catalog.exposed.some((t) => t.name === op)).toBe(false);
      expect(catalog.routedNames.has(op)).toBe(true);
      expect(toolCategory(op).id).toBe('media');
    }
    const found = searchTools(catalog, { query: 'layer_render' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('layer_render');
  });

  it('prints clean help and rejects invalid flags cleanly', async () => {
    const help = await runCli(['layer', '--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('prepare');
    expect(help.stdout).toContain('generate');
    expect(help.stdout).toContain('align');
    expect(help.stdout).toContain('render');

    const badRatio = await runCli(['layer', 'prepare', 'x.png', '--out', '/tmp/o', '--ratio', '21:9', '--json']);
    expect(badRatio.code).toBe(1);
    const errJson = JSON.parse(badRatio.stdout);
    expect(errJson.ok).toBe(false);

    const badMode = await runCli(['layer', 'render', '/tmp/o', '--mode', 'boomerang', '--json']);
    expect(badMode.code).toBe(1);
    expect(JSON.parse(badMode.stdout).ok).toBe(false);

    // Empty --only list must fail instead of falling back to full generation
    const emptyOnly = await runCli(['layer', 'generate', '/tmp/o', '--only', ',', '--dry-run', '--json']);
    expect(emptyOnly.code).toBe(1);
    expect(JSON.parse(emptyOnly.stdout).error).toContain('--only');

    // Explicit invalid --duration 0 or --fps 0 must fail parameter check
    const zeroDur = await runCli(['layer', 'render', '/tmp/o', '--duration', '0', '--json']);
    expect(zeroDur.code).toBe(1);
    expect(JSON.parse(zeroDur.stdout).error).toContain('duration');

    // Omitting --duration and --fps must NOT fail parameter validation (proceeds to load scene-25d.json)
    const missingScene = await runCli(['layer', 'render', path.join(tempDir(), 'no-scene'), '--json']);
    expect(missingScene.code).toBe(1);
    expect(JSON.parse(missingScene.stdout).error).toContain('scene-25d.json');
  });

  it.skipIf(!hasFfmpeg)('runs onset layer prepare -> generate --dry-run -> align via --json end-to-end', async () => {
    const dir = tempDir();
    const imgPath = path.join(dir, 'hero.png');
    const workDir = path.join(dir, 'work-25d');
    fs.writeFileSync(imgPath, makeSolidPng(320, 180, 40, 70, 120));

    const prep = await runCli(['layer', 'prepare', imgPath, '--out', workDir, '--ratio', '16:9', '--json']);
    expect(prep.code, prep.stderr || prep.stdout).toBe(0);
    const prepJson = JSON.parse(prep.stdout);
    expect(prepJson.ok).toBe(true);
    expect(prepJson.data.meta.ratio).toBe('16:9');
    expect(prepJson.data.planCreated).toBe(true);

    const dry = await runCli(['layer', 'generate', workDir, '--dry-run', '--json']);
    expect(dry.code, dry.stderr || dry.stdout).toBe(0);
    const dryJson = JSON.parse(dry.stdout);
    expect(dryJson.ok).toBe(true);
    expect(dryJson.data.dryRun).toBe(true);
    expect(dryJson.data.jobs).toHaveLength(4); // bg_extend, mid_plate, fg_subject, depth

    // Seed synthetic raw layers and test onset layer align --json
    const rawDir = path.join(workDir, 'layers', 'raw');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.writeFileSync(path.join(rawDir, 'bg_extend.png'), makeSolidPng(360, 180, 40, 70, 120));
    fs.writeFileSync(path.join(rawDir, 'mid_plate.png'), makeSolidPng(320, 180, 40, 70, 120));
    fs.writeFileSync(path.join(rawDir, 'fg_subject.png'), makeSolidPng(320, 180, 40, 70, 120, 0));
    fs.writeFileSync(path.join(rawDir, 'depth.png'), makeSolidPng(320, 180, 128, 128, 128));

    const aligned = await runCli(['layer', 'align', workDir, '--json']);
    expect(aligned.code, aligned.stderr || aligned.stdout).toBe(0);
    const alignJson = JSON.parse(aligned.stdout);
    expect(alignJson.ok).toBe(true);
    expect(alignJson.data.recompositionMad).toBe(0);
    expect(fs.existsSync(alignJson.data.qaCompositePath)).toBe(true);
    expect(fs.existsSync(alignJson.data.qaSheetPath)).toBe(true);
    expect(fs.existsSync(alignJson.data.qaDepthPath)).toBe(true);
    expect(fs.existsSync(alignJson.data.sceneConfigPath)).toBe(true);
  });
});
