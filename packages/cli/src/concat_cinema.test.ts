/**
 * 电影级隐形剪辑接缝引擎（PR 3）CLI 端到端集成测试：
 * - --seam-transition / --seam-duration / --allow-stylized-transitions 与 +0 B 紧凑 MCP Schema 守卫；
 * - whip_pan / dof_push / occlusion_sweep / soft_dissolve 真 FFmpeg 帧数不变性与 review 识别；
 * - 克制提示（whip_pan > 3、soft_dissolve > 2）落盘 concat.json；
 * - audio_mix --seam-audio-bridge j-cut 在多分镜氛围音床上写入 audio_bridges 且保证 0.0ms 人声重叠。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as mediaprobe from '@onset/engine/mediaprobe';
import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { findOp, normalizeParams } from './ops/op';
import { Buffer, hasFfmpeg, makeClip, makeSceneDir, run, tempDir } from './testutil';
import { describeTools } from './toolsmcp';
import './audio_mix';

function setSceneEnter(
  sceneDir: string,
  startFrame: number,
  endFrame: number,
  enter: { peer: string; device: string; bridge?: string; style_shift?: string },
  motionEffects: string[] = [],
): void {
  const p = path.join(sceneDir, 'scene.json');
  const json = JSON.parse(fs.readFileSync(p, 'utf8'));
  json.timing = {
    fps: 30,
    start_frame: startFrame,
    end_frame_exclusive: endFrame,
    plan: 'a'.repeat(64),
    phrases: '',
    chapter: 'c',
    enter: {
      peer: enter.peer,
      device: enter.device,
      bridge: enter.bridge ?? 'bridge',
      style_shift: enter.style_shift ?? '',
    },
  };
  if (motionEffects.length > 0) json.motion_effects = motionEffects;
  fs.writeFileSync(p, JSON.stringify(json));
}

describe('PR 3 CLI flags preserve +0 B compact MCP core schema', () => {
  it('keeps new concat and audio_mix cinema flags strictly cliOnly', () => {
    const tools = describeTools('orchestrator', '', { compact: true });
    const concatTool = tools.find((t) => t.name === 'concat')!;
    expect(concatTool).toBeDefined();
    const concatProps = Object.keys(concatTool.inputSchema.properties ?? {});
    expect(concatProps).not.toContain('seam_transition');
    expect(concatProps).not.toContain('seam_duration');
    expect(concatProps).not.toContain('allow_stylized_transitions');

    const mixTool = tools.find((t) => t.name === 'audio_mix')!;
    expect(mixTool).toBeDefined();
    const mixProps = Object.keys(mixTool.inputSchema.properties ?? {});
    expect(mixProps).not.toContain('seam_audio_bridge');
  });
});

describe.skipIf(!hasFfmpeg)('cinema seam engine CLI end-to-end', () => {
  it('dispatches cinema primitives with exact frame-count invariance and distinguishes honest bridges in review', async () => {
    const root = tempDir();
    const scenes = path.join(root, 'scenes');
    makeSceneDir(scenes, 'scene-001', 1, 'testsrc=size=320x240:rate=30:duration=1');
    const s2 = makeSceneDir(scenes, 'scene-002', 1, 'color=c=#2266cc:size=320x240:rate=30:duration=1');
    const s3 = makeSceneDir(scenes, 'scene-003', 1, 'testsrc2=size=320x240:rate=30:duration=1');
    const s4 = makeSceneDir(scenes, 'scene-004', 1, 'color=c=#8833aa:size=320x240:rate=30:duration=1');
    setSceneEnter(s2, 30, 60, { peer: 'scene-001', device: 'pan' });
    setSceneEnter(s3, 60, 90, { peer: 'scene-002', device: 'push_in' });
    setSceneEnter(s4, 90, 120, { peer: 'scene-003', device: 'flood' });

    const master = path.join(root, 'production', 'silent-master.mp4');
    const out = new Buffer();
    const err = new Buffer();
    const code = await execute(
      ['concat', scenes, '--out', master, '--canvas', '320x240', '--fps', '30', '--seam-duration', '0.3', '--json'],
      out,
      err,
    );
    expect(code, err.text).toBe(0);

    const payload = JSON.parse(out.text);
    expect(payload.ok).toBe(true);
    expect(payload.data.degraded).toBe(false);
    expect(payload.data.smoothed.map((s: { transition_primitive: string }) => s.transition_primitive)).toEqual([
      'whip_pan',
      'dof_push',
      'occlusion_sweep',
    ]);
    for (const sm of payload.data.smoothed) {
      expect(sm.transition_engine).toBe('ffmpeg_moving_bridge');
      expect(sm.cinema_compliant).toBe(true);
      expect(sm.degraded).toBe(false);
    }

    const tc = mediaprobe.newToolchain(process.env as Record<string, string>);
    expect(tc.countFrames(master)).toBe(120);

    // review sees honest cinema bridges (not degraded static_crossfade), so review passes!
    const reviewDir = path.join(root, 'production', 'review');
    const revOut = new Buffer();
    const revErr = new Buffer();
    const revCode = await run(
      ['review', master, '--silent', '--scenes', scenes, '--fps', '30', '--out', reviewDir, '--thumb-width', '64'],
      revOut,
      revErr,
    );
    expect(revCode, `stdout: ${revOut.text}\nstderr: ${revErr.text}`).toBe(0);
    const revJson = JSON.parse(fs.readFileSync(path.join(reviewDir, 'review.json'), 'utf8'));
    expect(revJson.ok).toBe(true);
    expect(revJson.seam_degraded_count).toBeUndefined();
    expect(revJson.cuts[0]).toMatchObject({
      transition_engine: 'ffmpeg_moving_bridge',
      transition_primitive: 'whip_pan',
      cinema_compliant: true,
      degraded: false,
    });
  });

  it('emits restraint_warnings in concat.json when whip_pan > 3 and honors --allow-stylized-transitions', async () => {
    const root = tempDir();
    const scenes = path.join(root, 'scenes');
    const colors = ['red', 'blue', 'green', 'yellow', 'purple', 'orange'];
    for (let i = 0; i < colors.length; i++) {
      const id = `scene-00${i + 1}`;
      const dir = makeSceneDir(scenes, id, 1, `color=c=${colors[i]}:size=320x240:rate=30:duration=1`);
      if (i >= 1 && i <= 4) {
        setSceneEnter(dir, i * 30, (i + 1) * 30, { peer: `scene-00${i}`, device: 'pan' });
      } else if (i === 5) {
        setSceneEnter(dir, i * 30, (i + 1) * 30, { peer: `scene-00${i}`, device: 'settle' }, ['141']);
      }
    }

    const master = path.join(root, 'production', 'silent-master.mp4');
    const out = new Buffer();
    const err = new Buffer();
    const code = await execute(
      [
        'concat',
        scenes,
        '--out',
        master,
        '--canvas',
        '320x240',
        '--fps',
        '30',
        '--dry-run',
        '--allow-stylized-transitions',
        '--json',
      ],
      out,
      err,
    );
    expect(code, err.text).toBe(0);
    const payload = JSON.parse(out.text);
    expect(payload.data.restraint_warnings).toHaveLength(1);
    expect(payload.data.restraint_warnings[0]).toContain('whip_pan');
    expect(payload.data.smoothed[4]).toMatchObject({
      transition_primitive: 'stylized_pixelize',
      cinema_compliant: false,
      degraded: false,
    });
  });

  it('applies --seam-audio-bridge j-cut on per-scene ambient beds and records audio_bridges in machine-qc.json', async () => {
    const root = tempDir();
    const audio = path.join(root, 'production/audio');
    fs.mkdirSync(audio, { recursive: true });
    fs.writeFileSync(
      path.join(root, 'frame.md'),
      '---\ncanvas: {width_px: 320, height_px: 240, fps: 30}\naudio: {final_integrated_lufs: -16, final_lufs_tolerance: 2, true_peak_max_dbtp: -1}\n---\n',
    );
    makeClip(path.join(audio, 'voice.wav'), 'sine=frequency=440:sample_rate=48000:duration=3', '-ac', '2');
    makeClip(path.join(audio, 'amb-a.wav'), 'sine=frequency=220:sample_rate=48000:duration=3', '-ac', '2');
    makeClip(path.join(audio, 'amb-b.wav'), 'sine=frequency=330:sample_rate=48000:duration=3', '-ac', '2');
    makeClip(path.join(root, 'production/silent-master.mp4'), 'testsrc2=s=320x240:r=30:d=4');
    fs.writeFileSync(
      path.join(root, 'production/timing-report.json'),
      JSON.stringify({ fps: 30, total_frames: 120, sample_rate: 48000, target_samples_per_channel: 192_000 }),
    );
    fs.writeFileSync(
      path.join(audio, 'cue-sheet.json'),
      JSON.stringify({
        schema: 1,
        cues: [
          {
            kind: 'sfx',
            asset: 'production/audio/amb-a.wav',
            bed: true,
            start_frame: 0,
            duration_frames: 60,
            gain_db: -18,
          },
          {
            kind: 'sfx',
            asset: 'production/audio/amb-b.wav',
            bed: true,
            start_frame: 60,
            source_start_frame: 30,
            duration_frames: 60,
            gain_db: -18,
          },
        ],
      }),
    );

    const op = findOp('audio_mix')!;
    const out = new Buffer();
    const signal = new AbortController().signal;
    const res = await op.run(normalizeParams(op, { project_root: root, seam_audio_bridge: 'j-cut' }), {
      out,
      err: out,
      signal,
      unsafe: false,
    });
    expect(res?.data).toMatchObject({ reused: false, total_frames: 120 });
    const qc = JSON.parse(fs.readFileSync(path.join(audio, 'machine-qc.json'), 'utf8'));
    expect(qc.ok).toBe(true);
    expect(qc.audio_bridges).toHaveLength(1);
    expect(qc.audio_bridges[0]).toMatchObject({
      mode: 'j-cut',
      cut_seconds: 2,
      duration_seconds: 0.45,
      voiceover_overlap_ms: 0,
    });
  });
});
