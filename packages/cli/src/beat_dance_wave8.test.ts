import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as preset from '@onset/engine/preset';
import * as scene from '@onset/engine/scene';
import { describe, expect, it } from 'vitest';
import { hasFfmpeg, makeClip, Buffer as OutBuffer, run, tempDir, writeFrameFor } from './testutil';
import { CompactCoreOps, describeToolCatalog, searchTools, toolCategory } from './toolsmcp';

async function runJson(args: string[], cwd?: string): Promise<{ code: number; envelope: any; stderr: string }> {
  const prev = process.cwd();
  const out = new OutBuffer();
  const err = new OutBuffer();
  try {
    if (cwd) process.chdir(cwd);
    const code = await run([...args, '--json'], out, err);
    return { code, envelope: JSON.parse(out.text), stderr: err.text };
  } finally {
    process.chdir(prev);
  }
}

describe('Wave 8: Beat/Dance 3-band cues, seam triplet inspector, demo-bgm, 3:4 & 60fps', () => {
  it('adds +0 B to compact MCP eager schema while exposing beat_audio_cues, beat_demo_bgm and review_seams via tool_search', () => {
    for (const op of ['beat_audio_cues', 'beat_demo_bgm', 'review_seams']) {
      expect(CompactCoreOps.has(op), `${op} must not enter CompactCoreOps`).toBe(false);
    }
    expect(toolCategory('beat_audio_cues').id).toBe('beat');
    expect(toolCategory('beat_demo_bgm').id).toBe('beat');
    expect(toolCategory('review_seams').id).toBe('validate');

    const catalog = describeToolCatalog('orchestrator', '');
    // beat_cues is in CompactCoreOps, so its CLI audio flags MUST be cliOnly (absent from eager MCP schema)
    const beatCuesTool = catalog.exposed.find((t) => t.name === 'beat_cues');
    expect(beatCuesTool).toBeDefined();
    for (const cliFlag of ['start', 'duration', 'fps', 'out']) {
      expect(beatCuesTool!.inputSchema.properties).not.toHaveProperty(cliFlag);
    }

    for (const op of ['beat_audio_cues', 'beat_demo_bgm', 'review_seams']) {
      expect(catalog.routedNames.has(op)).toBe(true);
      const found = searchTools(catalog, { query: op });
      expect(found.isError).toBe(false);
      expect(found.text).toContain(op);
    }
  });

  it('supports 3:4 (1080x1440) and 60fps in preset lookup and onset init --fps 60', async () => {
    expect(preset.isSupportedFps(30)).toBe(true);
    expect(preset.isSupportedFps(60)).toBe(true);
    expect(preset.isSupportedFps(45)).toBe(false);
    expect(preset.byIdOrRatio('3:4')?.id).toBe('vertical-3x4');
    const p60 = preset.byCanvas(1080, 1440, 60, 'vertical');
    expect(p60?.id).toBe('vertical-3x4');
    expect(p60?.canvas.fps).toBe(60);

    const root = path.join(tempDir(), 'dance-3x4-60');
    const res = await runJson([
      'init',
      root,
      '--delivery',
      'beat',
      '--canvas',
      '3:4',
      '--fps',
      '60',
      '--skip-hyperframes',
    ]);
    expect(res.code, res.stderr).toBe(0);
    expect(res.envelope.ok).toBe(true);
    expect(res.envelope.data.canvas).toBe('vertical-3x4');
    expect(res.envelope.data.fps).toBe(60);
    expect(scene.canvasOf(root, 'frame.md')).toEqual({ widthPx: 1080, heightPx: 1440, fps: 60 });

    const badRoot = path.join(tempDir(), 'bad-fps');
    const bad = await runJson(['init', badRoot, '--canvas', 'vertical-3x4', '--fps', '45', '--skip-hyperframes']);
    expect(bad.code).toBe(1);
    expect(bad.envelope.ok).toBe(false);
    expect(bad.envelope.error).toContain('--fps');

    // Composed prompt for 60fps beat project should follow frame.md canvas.fps without hardcoding 30fps
    const promptRes = await runJson(['prompt', 'guide', 'render', '--project-root', root]);
    expect(promptRes.code, promptRes.stderr).toBe(0);
    expect(promptRes.envelope.data.text).toContain('canvas.fps');
    expect(promptRes.envelope.data.text).not.toContain('、30fps、');
  });

  it('validates explicit 0 duration/bpm, enforces replace protection on demo-bgm import, and preserves directory mode for .mp4-named dirs', async () => {
    const dir = tempDir();
    const zeroDur = await runJson(['beat', 'demo-bgm', '--out', path.join(dir, 'z1.wav'), '--duration', '0']);
    expect(zeroDur.code).toBe(1);
    expect(zeroDur.envelope.error).toContain('时长');

    const zeroBpm = await runJson(['beat', 'demo-bgm', '--out', path.join(dir, 'z2.wav'), '--bpm', '0']);
    expect(zeroBpm.code).toBe(1);
    expect(zeroBpm.envelope.error).toContain('BPM');

    // Existing directory named shots.mp4 must stay in scene mode (not audio cues mode)
    const fakeScenesDir = path.join(dir, 'shots.mp4');
    fs.mkdirSync(fakeScenesDir, { recursive: true });
    const dirRes = await runJson(['beat', 'cues', fakeScenesDir, '--project-root', dir]);
    expect(dirRes.code).toBe(1);
    expect(dirRes.envelope.error).not.toContain('需要音频文件');
  });

  it.skipIf(!hasFfmpeg)('enforces replace authorization when demo-bgm imports over an existing track', async () => {
    const root = path.join(tempDir(), 'replace-proj');
    const init = await runJson(['init', root, '--delivery', 'beat', '--canvas', 'vertical-3x4', '--skip-hyperframes']);
    expect(init.code, init.stderr).toBe(0);

    // First import succeeds
    const first = await runJson([
      'beat',
      'demo-bgm',
      '--duration',
      '4',
      '--bpm',
      '118',
      '--style',
      'funk',
      '--import-track',
      '--project-root',
      root,
    ]);
    expect(first.code, first.stderr).toBe(0);
    expect(first.envelope.data.imported).toBe(true);

    // Re-importing identical audio succeeds without --replace
    const same = await runJson([
      'beat',
      'demo-bgm',
      '--duration',
      '4',
      '--bpm',
      '118',
      '--style',
      'funk',
      '--import-track',
      '--project-root',
      root,
    ]);
    expect(same.code, same.stderr).toBe(0);

    // Different audio without --replace must be rejected
    const blocked = await runJson([
      'beat',
      'demo-bgm',
      '--duration',
      '4',
      '--bpm',
      '124',
      '--style',
      'synth',
      '--import-track',
      '--project-root',
      root,
    ]);
    expect(blocked.code).toBe(1);
    expect(blocked.envelope.error).toMatch(/replace|替换/);

    // With explicit --replace, replacement succeeds
    const replaced = await runJson([
      'beat',
      'demo-bgm',
      '--duration',
      '4',
      '--bpm',
      '124',
      '--style',
      'synth',
      '--import-track',
      '--replace',
      '--project-root',
      root,
    ]);
    expect(replaced.code, replaced.stderr).toBe(0);
    expect(replaced.envelope.data.imported).toBe(true);
  });

  it.skipIf(!hasFfmpeg)(
    'runs onset beat demo-bgm, onset beat cues --fps 60, and onset review seams (triplet + board + auto-cuts)',
    async () => {
      const dir = tempDir();
      const wav = path.join(dir, 'demo.wav');
      const cuesJson = path.join(dir, 'cues.json');

      const bgm = await runJson([
        'beat',
        'demo-bgm',
        '--out',
        wav,
        '--duration',
        '6',
        '--bpm',
        '120',
        '--style',
        'funk',
      ]);
      expect(bgm.code, bgm.stderr).toBe(0);
      expect(bgm.envelope.ok).toBe(true);
      expect(bgm.envelope.data.sampleRate).toBe(48_000);
      expect(bgm.envelope.data.channels).toBe(2);
      expect(fs.existsSync(wav)).toBe(true);

      const cues = await runJson(['beat', 'cues', wav, '--fps', '60', '--out', cuesJson]);
      expect(cues.code, cues.stderr).toBe(0);
      expect(cues.envelope.ok).toBe(true);
      expect(cues.envelope.data.fps).toBe(60);
      expect(cues.envelope.data.events.length).toBeGreaterThanOrEqual(8);
      expect(cues.envelope.data.energyEnvelope.length).toBeGreaterThanOrEqual(10);
      expect(fs.existsSync(cuesJson)).toBe(true);

      const sliced = await runJson(['beat', 'audio-cues', wav, '--start', '1', '--duration', '3', '--fps', '60']);
      expect(sliced.code, sliced.stderr).toBe(0);
      expect(sliced.envelope.data.startSec).toBe(1);
      expect(sliced.envelope.data.durationSec).toBeCloseTo(3.0, 1);

      // Build a 2-cut 90-frame MP4 (cuts at frames 30 and 60)
      const mp4 = path.join(dir, 'cuts.mp4');
      const made = spawnSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'color=c=#e03030:s=320x240:r=30:d=1',
          '-f',
          'lavfi',
          '-i',
          'color=c=#30c050:s=320x240:r=30:d=1',
          '-f',
          'lavfi',
          '-i',
          'color=c=#3050e0:s=320x240:r=30:d=1',
          '-filter_complex',
          '[0:v][1:v][2:v]concat=n=3:v=1:a=0',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          mp4,
        ],
        { encoding: 'utf8' },
      );
      expect(made.status, made.stderr).toBe(0);

      const seamPng = path.join(dir, 'seam-sheet.png');
      const seamRes = await runJson(['review', 'seams', mp4, '--frames', '30,60', '--out', seamPng]);
      expect(seamRes.code, seamRes.stderr).toBe(0);
      expect(seamRes.envelope.data.mode).toBe('seam');
      expect(seamRes.envelope.data.columns).toBe(3);
      expect(seamRes.envelope.data.seams).toHaveLength(2);
      expect(fs.existsSync(seamPng)).toBe(true);

      const boardPng = path.join(dir, 'overview-board.png');
      const boardRes = await runJson(['review', 'seams', mp4, '--board', '--out', boardPng]);
      expect(boardRes.code, boardRes.stderr).toBe(0);
      expect(boardRes.envelope.data.mode).toBe('board');
      expect(boardRes.envelope.data.columns).toBeLessThanOrEqual(4);
      expect(fs.existsSync(boardPng)).toBe(true);

      // Project auto-cut detection (omitting --frames inside a project with scenes/)
      const proj = path.join(tempDir(), 'proj');
      fs.mkdirSync(path.join(proj, 'scenes', 'scene-001'), { recursive: true });
      fs.mkdirSync(path.join(proj, 'scenes', 'scene-002'), { recursive: true });
      fs.mkdirSync(path.join(proj, 'scenes', 'scene-003'), { recursive: true });
      fs.writeFileSync(path.join(proj, 'onset.conf'), 'RENDERER=claude\n');
      fs.writeFileSync(
        path.join(proj, 'frame.md'),
        '---\ncanvas:\n  width_px: 320\n  height_px: 240\n  fps: 30\n---\n',
      );
      for (const id of ['scene-001', 'scene-002', 'scene-003']) {
        const sdir = path.join(proj, 'scenes', id);
        fs.writeFileSync(path.join(sdir, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:01,000\nx\n');
        fs.writeFileSync(
          path.join(sdir, 'scene.json'),
          JSON.stringify({ id, duration_seconds: 1, output: 'out.mp4', transcript: 'transcript.srt', text: 'x' }),
        );
        writeFrameFor(sdir, 'testsrc=size=320x240:rate=30:duration=1');
        makeClip(path.join(sdir, 'out.mp4'), 'testsrc=size=320x240:rate=30:duration=1');
      }
      const autoOut = path.join(proj, 'production', 'review', 'auto-seams.png');
      const autoRes = await runJson(['review', 'seams', mp4, '--project-root', proj, '--out', autoOut]);
      expect(autoRes.code, autoRes.stderr).toBe(0);
      expect(autoRes.envelope.data.frames).toEqual([30, 60]);
      expect(fs.existsSync(autoOut)).toBe(true);
    },
  );
});
