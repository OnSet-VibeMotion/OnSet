import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { execute } from './cli';
import { setShotPreviewRenderFnForTest } from './shot_cmd_parse';
import { CompactCoreOps, toolCategory } from './toolsmcp_policy';

const dirs: string[] = [];
afterEach(() => {
  setShotPreviewRenderFnForTest(undefined);
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function makeProject(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onset-shot-cli-')));
  dirs.push(root);
  fs.mkdirSync(path.join(root, 'production'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scenes', 'scene-001'), { recursive: true });
  fs.writeFileSync(path.join(root, 'frame.md'), '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n');
  fs.writeFileSync(
    path.join(root, 'production', 'scene-plan.json'),
    JSON.stringify({
      schema: 1,
      scenes: [{ id: 'scene-001', dir: 'scenes/scene-001', summary: 'AI 智能体工具调用循环演示' }],
    }),
  );
  fs.writeFileSync(
    path.join(root, 'scenes', 'scene-001', 'scene.json'),
    JSON.stringify({ id: 'scene-001', text: '智能体先调用工具，再根据返回结果迭代修正' }),
  );
  return root;
}

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await execute(args, { write: (s) => (stdout += s) }, { write: (s) => (stderr += s) });
  return { code, stdout, stderr };
}

describe('onset shot CLI commands', () => {
  it('keeps all shot_* ops outside CompactCoreOps (+0 B eager MCP budget) under motion_effect category', () => {
    for (const op of ['shot_recommend', 'shot_brainstorm', 'shot_design', 'shot_show', 'shot_clear', 'shot_preview']) {
      expect(CompactCoreOps.has(op), op).toBe(false);
      expect(toolCategory(op).id).toBe('motion_effect');
    }
  });

  it('runs recommend, brainstorm --apply, design, show, preview, and clear end-to-end', async () => {
    const root = makeProject();

    const rec = await runCli(['shot', 'recommend', 'scene-001', '--project-root', root, '--top', '3']);
    expect(rec.code, rec.stderr).toBe(0);
    expect(rec.stdout).toContain('┌');
    expect(rec.stdout).toContain('onset shot design scene-001');

    const recJson = await runCli(['shot', 'recommend', 'scene-001', '--project-root', root, '--json']);
    expect(recJson.code, recJson.stderr).toBe(0);
    const parsedRec = JSON.parse(recJson.stdout);
    expect(parsedRec.ok).toBe(true);
    expect(parsedRec.data.recommendations.length).toBeGreaterThanOrEqual(3);

    const bs = await runCli(['shot', 'brainstorm', 'scene-001', '--apply', '2', '--project-root', root, '--json']);
    expect(bs.code, bs.stderr).toBe(0);
    const parsedBs = JSON.parse(bs.stdout);
    expect(parsedBs.data.options).toHaveLength(3);
    expect(parsedBs.data.applied.sceneId).toBe('scene-001');

    const designed = await runCli([
      'shot',
      'design',
      'scene-001',
      '--fx',
      'fisheye-focus',
      '--subject',
      'ui-focus',
      '--camera',
      'focus-zoom',
      '--mood',
      'hypercut',
      '--density',
      'minimal',
      '--transition',
      'match-cut',
      '--block',
      'hero:left:产品界面',
      '--block',
      'callout:0.55,0.2,0.35,0.4:核心亮点',
      '--focus-start',
      '0.08,0.1,0.84,0.8',
      '--focus-end',
      '0.15,0.2,0.4,0.4',
      '--ref',
      'assets/screen.png',
      '--note',
      '突出点击动画',
      '--project-root',
      root,
      '--json',
    ]);
    expect(designed.code, designed.stderr).toBe(0);
    const dData = JSON.parse(designed.stdout).data;
    expect(dData.design.fxComponent).toBe('fisheye-focus');
    expect(dData.design.layoutBlocks).toHaveLength(2);
    expect(dData.design.referenceAssets).toEqual(['assets/screen.png']);
    expect(dData.prompt_section).toContain('fisheye-focus');

    const shown = await runCli(['shot', 'show', 'scene-001', '--project-root', root, '--json']);
    expect(shown.code, shown.stderr).toBe(0);
    expect(JSON.parse(shown.stdout).data.design.notes).toBe('突出点击动画');

    const previewOut = path.join(root, 'production', 'custom-preview.html');
    const prev = await runCli(['shot', 'preview', 'scene-001', '--out', previewOut, '--project-root', root, '--json']);
    expect(prev.code, prev.stderr).toBe(0);
    expect(fs.existsSync(previewOut)).toBe(true);
    expect(fs.readFileSync(previewOut, 'utf8')).toContain('fisheye-focus');

    const cleared = await runCli(['shot', 'clear', 'scene-001', '--project-root', root, '--json']);
    expect(cleared.code, cleared.stderr).toBe(0);
    expect(JSON.parse(cleared.stdout).data.removed).toBe(true);
  });

  it('provides fuzzy enum suggestions on typos and rejects path traversal refs', async () => {
    const root = makeProject();

    const typoCamera = await runCli(['shot', 'design', 'scene-001', '--camera', 'pushin', '--project-root', root]);
    expect(typoCamera.code).toBe(1);
    expect(typoCamera.stderr).toContain('Did you mean "push-in"');

    const evilRef = await runCli(['shot', 'design', 'scene-001', '--ref', '../secret.png', '--project-root', root]);
    expect(evilRef.code).toBe(1);
    expect(evilRef.stderr).toContain('禁止越界');
  });

  it('reproduces brainstorm Option 1 layoutBlocks and focus boxes identically via generated cliCommand', async () => {
    const root = makeProject();
    // Seed an existing stale note/fx first to verify --replace cleans it out
    await runCli(['shot', 'design', 'scene-001', '--fx', 'vinyl-player', '--note', 'old', '--project-root', root]);

    const bs = await runCli(['shot', 'brainstorm', 'scene-001', '--project-root', root, '--json']);
    expect(bs.code, bs.stderr).toBe(0);
    const opt1 = JSON.parse(bs.stdout).data.options[0];
    expect(opt1.cliCommand).toContain('--replace');
    expect(opt1.cliCommand).toContain('--focus-start');
    expect(opt1.cliCommand).toContain('--focus-end');
    expect(opt1.cliCommand).toContain('--block');

    // Tokenize single-quoted shell tokens from generated cliCommand (dropping leading "onset")
    const tokens: string[] = [];
    for (const m of opt1.cliCommand.matchAll(/'((?:[^']|'\\'')*)'|(\S+)/g)) {
      tokens.push(m[1] !== undefined ? m[1].replaceAll("'\\''", "'") : m[2]!);
    }
    expect(tokens[0]).toBe('onset');
    const applied = await runCli([...tokens.slice(1), '--project-root', root, '--json']);
    expect(applied.code, applied.stderr).toBe(0);
    const saved = JSON.parse(applied.stdout).data.design;
    expect(saved.fxComponent).toBeUndefined();
    expect(saved.notes).toBeUndefined();
    expect(saved.focusStart).toEqual(opt1.design.focusStart);
    expect(saved.focusEnd).toEqual(opt1.design.focusEnd);
    expect(saved.layoutBlocks).toHaveLength(opt1.design.layoutBlocks.length);
  });

  it('supports onset shot design --sketch (with PNG/traversal validation) and onset shot preview --render', async () => {
    const root = makeProject();
    const validPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'assets', 'rough-sketch.png'), validPng);
    fs.writeFileSync(path.join(root, 'assets', 'not-png.png'), 'plain-text-not-png');

    // Valid --sketch copies into production/shot-sketches/scene-001.png
    const okSketch = await runCli([
      'shot',
      'design',
      'scene-001',
      '--sketch',
      'assets/rough-sketch.png',
      '--project-root',
      root,
      '--json',
    ]);
    expect(okSketch.code, okSketch.stderr).toBe(0);
    const sketchData = JSON.parse(okSketch.stdout).data;
    expect(sketchData.design.sketchPath).toBe('production/shot-sketches/scene-001.png');
    expect(fs.existsSync(path.join(root, 'production', 'shot-sketches', 'scene-001.png'))).toBe(true);
    expect(sketchData.prompt_section).toContain('production/shot-sketches/scene-001.png');

    // Validation failure on another flag must NOT overwrite existing sketch PNG
    const validPngAlt = Buffer.concat([validPng, Buffer.from([0x12, 0x34])]);
    fs.writeFileSync(path.join(root, 'assets', 'alt-sketch.png'), validPngAlt);
    const failedDesignWithSketch = await runCli([
      'shot',
      'design',
      'scene-001',
      '--sketch',
      'assets/alt-sketch.png',
      '--camera',
      'invalid-cam',
      '--project-root',
      root,
    ]);
    expect(failedDesignWithSketch.code).toBe(1);
    expect(fs.readFileSync(path.join(root, 'production', 'shot-sketches', 'scene-001.png')).equals(validPng)).toBe(
      true,
    );

    // Reject path traversal and non-PNG magic bytes
    const evilSketch = await runCli([
      'shot',
      'design',
      'scene-001',
      '--sketch',
      '../secret.png',
      '--project-root',
      root,
    ]);
    expect(evilSketch.code).toBe(1);
    const badPng = await runCli([
      'shot',
      'design',
      'scene-001',
      '--sketch',
      'assets/not-png.png',
      '--project-root',
      root,
    ]);
    expect(badPng.code).toBe(1);

    // onset shot preview --render fails clearly when index.html is missing
    const missingRender = await runCli(['shot', 'preview', 'scene-001', '--render', '--project-root', root]);
    expect(missingRender.code).toBe(1);
    expect(missingRender.stderr).toContain('index.html');

    // Create full scene.json + index.html and mock isolated half-res preview render
    const sceneDir = path.join(root, 'scenes', 'scene-001');
    fs.writeFileSync(
      path.join(sceneDir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 3,
        output: 'scene-001.mp4',
        transcript: 'transcription.srt',
        text: '测试半清试渲',
      }),
    );
    fs.writeFileSync(path.join(sceneDir, 'transcription.srt'), '1\n00:00:00,000 --> 00:00:03,000\n测试半清试渲\n');
    fs.writeFileSync(path.join(sceneDir, 'index.html'), '<!doctype html><html><body>ok</body></html>');

    setShotPreviewRenderFnForTest(async (s) => ({
      scene: s.id,
      output: path.join(s.directory, '.onset', 'preview', 'scene-001.preview.mp4'),
      preview: true,
      width_px: 960,
      height_px: 540,
      fps: 30,
      frames: 90,
      preset: 'ultrafast',
      method: 'cdp-half-res',
    }));

    const rendered = await runCli(['shot', 'preview', 'scene-001', '--render', '--project-root', root, '--json']);
    expect(rendered.code, rendered.stderr).toBe(0);
    const parsed = JSON.parse(rendered.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.mode).toBe('render-preview');
    expect(parsed.data.preview).toBe(true);
    expect(parsed.data.width_px).toBe(960);
  });
});
