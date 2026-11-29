import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BaseSfxSampleRate, measurePcm16Metrics } from '@onset/engine/baseassets';
import { MixSampleRate } from '@onset/engine/mediaprobe';
import { describe, expect, it } from 'vitest';
import { readMixCues } from './audio_mix_cues';
import { findOp, normalizeParams, TextSink } from './ops/op';
import { hasFfmpeg, makeClip, Buffer as OutBuffer, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps, toolCategory } from './toolsmcp_policy';
import './audio_mix';
import './sfx_cmd';

const sha256File = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

describe('sfx_render_events MCP exposure and bed cue parsing', () => {
  it('registers sfx_render_events via sfx_cmd under sfx category without adding to CompactCoreOps or renderer', () => {
    const orchestratorNames = describeToolCatalog('orchestrator').all.map((t) => t.name);
    const rendererNames = describeTools('renderer').map((t) => t.name);
    expect(orchestratorNames).toContain('sfx_render_events');
    expect(rendererNames).not.toContain('sfx_render_events');
    expect(CompactCoreOps.has('sfx_render_events')).toBe(false);
    expect(toolCategory('sfx_render_events').id).toBe('sfx');
  });

  it('supports bed: true SFX cues in readMixCues without requiring event_id, phrase_id, or anchors.json', () => {
    const root = tempDir();
    const audio = path.join(root, 'production/audio');
    fs.mkdirSync(audio, { recursive: true });
    fs.writeFileSync(path.join(audio, 'foley-bed.wav'), 'dummy');
    const sheet = path.join(audio, 'cue-sheet.json');
    fs.writeFileSync(
      sheet,
      JSON.stringify({
        schema: 1,
        cues: [
          {
            id: 'foley-bed',
            kind: 'sfx',
            asset: 'production/audio/foley-bed.wav',
            bed: true,
            start_frame: 0,
            duration_frames: 90,
          },
        ],
      }),
    );

    const cues = readMixCues(root, 'production/audio/cue-sheet.json', 30, 90);
    expect(cues).toHaveLength(1);
    expect(cues[0]).toMatchObject({
      kind: 'sfx',
      start: 0,
      length: 90 * (MixSampleRate / 30),
      sourceStart: 0,
      gainDB: 0,
      fadeIn: 0,
      fadeOut: 0,
    });

    // bed: true 若省略 duration_frames，自动铺满至节目终点
    fs.writeFileSync(
      sheet,
      JSON.stringify({
        schema: 1,
        cues: [{ kind: 'sfx', asset: 'production/audio/foley-bed.wav', bed: true, gain_db: -3 }],
      }),
    );
    const fullSpan = readMixCues(root, 'production/audio/cue-sheet.json', 30, 90);
    expect(fullSpan[0]).toMatchObject({ start: 0, length: 90 * (MixSampleRate / 30), gainDB: -3 });

    // bed: true 与 event_id / anchor_frame 互斥
    fs.writeFileSync(
      sheet,
      JSON.stringify({
        schema: 1,
        cues: [
          { kind: 'sfx', asset: 'production/audio/foley-bed.wav', bed: true, anchor_frame: 0, duration_frames: 90 },
        ],
      }),
    );
    expect(() => readMixCues(root, 'production/audio/cue-sheet.json', 30, 90)).toThrow(/不能同时绑定/);
  });

  it('preserves existing cues in cue-sheet.json, supports separate ambience_output, and rejects conflicting output paths', async () => {
    const root = tempDir();
    const audio = path.join(root, 'production/audio');
    const s1Dir = path.join(root, 'scenes/scene-001');
    fs.mkdirSync(audio, { recursive: true });
    fs.mkdirSync(s1Dir, { recursive: true });
    fs.writeFileSync(path.join(root, 'frame.md'), '---\ncanvas: {width_px: 320, height_px: 240, fps: 30}\n---\n');
    fs.writeFileSync(
      path.join(s1Dir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 1,
        timing: { fps: 30, start_frame: 0, end_frame_exclusive: 30 },
      }),
    );
    fs.writeFileSync(
      path.join(s1Dir, 'sfx-events.json'),
      JSON.stringify({ schema: 1, events: [{ frame: 2, preset: 'paper-tap' }] }),
    );
    fs.writeFileSync(
      path.join(audio, 'cue-sheet.json'),
      JSON.stringify({
        schema: 1,
        cues: [{ kind: 'music', asset: 'assets/bgm.wav', start_frame: 0, duration_frames: 30, gain_db: -20 }],
      }),
    );

    const renderOp = findOp('sfx_render_events')!;
    const ctx = () => ({
      out: new TextSink(),
      err: new TextSink(),
      signal: new AbortController().signal,
      unsafe: false,
    });

    expect(() =>
      renderOp.run(normalizeParams(renderOp, { project_root: root, output: 'production/audio/sfx.wav' }), ctx()),
    ).toThrow(/保留产物/);

    expect(() =>
      renderOp.run(
        normalizeParams(renderOp, {
          project_root: root,
          output: 'production/audio/same.wav',
          report: 'production/audio/same.wav',
        }),
        ctx(),
      ),
    ).toThrow(/不能指向同一路径/);

    expect(() =>
      renderOp.run(
        normalizeParams(renderOp, {
          project_root: root,
          report: 'production/audio/cue-sheet.json',
        }),
        ctx(),
      ),
    ).toThrow(/不能指向同一路径/);

    expect(() =>
      renderOp.run(
        normalizeParams(renderOp, { project_root: root, ambience_output: 'production/audio/ambience-bed.wav' }),
        ctx(),
      ),
    ).toThrow(/未配置项目级或镜头级氛围预设/);

    const res = (
      await renderOp.run(
        normalizeParams(renderOp, {
          project_root: root,
          ambience: 'room-tone-warm',
          ambience_output: 'production/audio/ambience-bed.wav',
        }),
        ctx(),
      )
    )?.data as { ambience_bed?: string };

    expect(res.ambience_bed).toBe('production/audio/ambience-bed.wav');
    expect(fs.existsSync(path.join(audio, 'ambience-bed.wav'))).toBe(true);
    const updated = JSON.parse(fs.readFileSync(path.join(audio, 'cue-sheet.json'), 'utf8')) as {
      cues: Array<Record<string, unknown>>;
    };
    expect(updated.cues).toHaveLength(3);
    expect(updated.cues[0]).toMatchObject({ kind: 'music', asset: 'assets/bgm.wav' });
    expect(updated.cues[1]).toMatchObject({ id: 'foley-bed', bed: true, asset: 'production/audio/foley-bed.wav' });
    expect(updated.cues[2]).toMatchObject({
      id: 'ambience-bed',
      bed: true,
      asset: 'production/audio/ambience-bed.wav',
    });

    // 切换回合并氛围输出：旧的 ambience-bed cue 必须移除，无关 music cue 保留
    await renderOp.run(
      normalizeParams(renderOp, {
        project_root: root,
        ambience: 'room-tone-warm',
      }),
      ctx(),
    );
    const mergedSheet = JSON.parse(fs.readFileSync(path.join(audio, 'cue-sheet.json'), 'utf8')) as {
      cues: Array<Record<string, unknown>>;
    };
    expect(mergedSheet.cues).toHaveLength(2);
    expect(mergedSheet.cues.map((c) => c.id ?? c.kind)).toEqual(['music', 'foley-bed']);

    // 再切回独立输出后取消氛围：旧 ambience-bed cue 必须移除，music 与 foley-bed 保留
    await renderOp.run(
      normalizeParams(renderOp, {
        project_root: root,
        ambience: 'room-tone-warm',
        ambience_output: 'production/audio/ambience-bed.wav',
      }),
      ctx(),
    );
    await renderOp.run(normalizeParams(renderOp, { project_root: root }), ctx());
    const clearedSheet = JSON.parse(fs.readFileSync(path.join(audio, 'cue-sheet.json'), 'utf8')) as {
      cues: Array<Record<string, unknown>>;
    };
    expect(clearedSheet.cues).toHaveLength(2);
    expect(clearedSheet.cues.map((c) => c.id ?? c.kind)).toEqual(['music', 'foley-bed']);
  });
});

describe('sfx_render_events -> audio_mix end-to-end integration', () => {
  it.skipIf(!hasFfmpeg)(
    'renders deterministic foley-bed.wav from two scenes (paper + ui + zzfx + paper-breeze) and passes audio_mix QC',
    async () => {
      const root = tempDir();
      const audio = path.join(root, 'production/audio');
      const s1Dir = path.join(root, 'scenes/scene-001');
      const s2Dir = path.join(root, 'scenes/scene-002');
      fs.mkdirSync(audio, { recursive: true });
      fs.mkdirSync(s1Dir, { recursive: true });
      fs.mkdirSync(s2Dir, { recursive: true });

      fs.writeFileSync(
        path.join(root, 'frame.md'),
        '---\ncanvas: {width_px: 320, height_px: 240, fps: 30}\naudio: {final_integrated_lufs: -16, final_lufs_tolerance: 3, true_peak_max_dbtp: -1}\n---\n',
      );
      fs.writeFileSync(
        path.join(root, 'production/timing-report.json'),
        JSON.stringify({ fps: 30, total_frames: 90, sample_rate: 48000, target_samples_per_channel: 144_000 }),
      );
      makeClip(path.join(audio, 'voice.wav'), 'sine=frequency=440:sample_rate=48000:duration=2.5', '-ac', '2');
      makeClip(path.join(root, 'production/silent-master.mp4'), 'testsrc2=s=320x240:r=30:d=3');

      fs.writeFileSync(
        path.join(s1Dir, 'scene.json'),
        JSON.stringify({
          id: 'scene-001',
          duration_seconds: 1.5,
          film_style: 'papercraft/popup-3d',
          timing: { fps: 30, start_frame: 0, end_frame_exclusive: 45 },
        }),
      );
      fs.writeFileSync(
        path.join(s1Dir, 'sfx-events.json'),
        JSON.stringify({
          schema: 1,
          events: [
            { id: 'fold-open', frame: 3, preset: 'paper-fold', gain_db: -2, pan: -0.25 },
            { id: 'standee-snap', frame: 20, preset: 'paper-snap', gain_db: 0, pan: 0.2 },
          ],
        }),
      );

      fs.writeFileSync(
        path.join(s2Dir, 'scene.json'),
        JSON.stringify({
          id: 'scene-002',
          duration_seconds: 1.5,
          timing: { fps: 30, start_frame: 45, end_frame_exclusive: 90 },
        }),
      );
      fs.writeFileSync(
        path.join(s2Dir, 'sfx-events.json'),
        JSON.stringify({
          schema: 1,
          events: [
            { id: 'card-pop', frame: 5, preset: 'ui-pop', gain_db: -3, pan: 0.35 },
            {
              id: 'synth-blip',
              time_s: 0.6,
              preset: 'zzfx',
              gain_db: -4,
              params: { volume: 1, frequency: 580, attack: 0.005, release: 0.14, shape: 'triangle', slide: 3.5 },
            },
          ],
        }),
      );

      const renderOp = findOp('sfx_render_events')!;
      expect(renderOp).toBeDefined();

      const runRender = async () => {
        const out = new TextSink();
        return renderOp.run(
          normalizeParams(renderOp, {
            project_root: root,
            ambience: 'paper-breeze',
            ambience_gain_db: -26,
          }),
          { out, err: new TextSink(), signal: new AbortController().signal, unsafe: false },
        );
      };

      const first = (await runRender())?.data as { sha256: string; rendered_event_count: number };
      const bedPath = path.join(audio, 'foley-bed.wav');
      const shaFirst = sha256File(bedPath);
      expect(first.rendered_event_count).toBe(4);
      expect(first.sha256).toBe(shaFirst);

      // 第二次运行 SHA-256 必须逐字节一致
      const second = (await runRender())?.data as { sha256: string };
      expect(sha256File(bedPath)).toBe(shaFirst);
      expect(second.sha256).toBe(shaFirst);

      // WAV 物理指标门禁与 foley-report.json 结构化遥测校验
      const metrics = measurePcm16Metrics(fs.readFileSync(bedPath));
      expect(metrics.sample_rate).toBe(BaseSfxSampleRate);
      expect(metrics.channels).toBe(2);
      expect(metrics.bit_depth).toBe(16);
      expect(metrics.dc_offset).toBeLessThan(0.001);
      expect(metrics.true_peak_dbtp).toBeLessThanOrEqual(-1.5);

      const report = JSON.parse(fs.readFileSync(path.join(audio, 'foley-report.json'), 'utf8')) as {
        schema: number;
        sample_rate: number;
        total_samples: number;
        event_count: number;
        synth_elapsed_ms: number;
        true_peak_dbtp: number;
        dc_offset: number;
        sha256: string;
        events: Array<{ target_sample: number; peak_sample?: number; peak_offset_ms?: number }>;
      };
      expect(report.schema).toBe(1);
      expect(report.sample_rate).toBe(BaseSfxSampleRate);
      expect(report.total_samples).toBe(144_000);
      expect(report.event_count).toBe(4);
      expect(report.synth_elapsed_ms).toBeGreaterThanOrEqual(0);
      expect(report.true_peak_dbtp).toBe(metrics.true_peak_dbtp);
      expect(report.dc_offset).toBe(metrics.dc_offset);
      expect(report.sha256).toBe(shaFirst);
      expect(
        report.events.every((ev) => typeof ev.target_sample === 'number' && typeof ev.peak_sample === 'number'),
      ).toBe(true);
      expect(report.events.every((ev) => typeof ev.peak_offset_ms === 'number' && ev.peak_offset_ms >= 0)).toBe(true);

      // cue-sheet.json 已自动写入单条 bed: true cue
      const sheet = JSON.parse(fs.readFileSync(path.join(audio, 'cue-sheet.json'), 'utf8')) as {
        schema: number;
        cues: Array<Record<string, unknown>>;
      };
      expect(sheet.schema).toBe(1);
      expect(sheet.cues).toHaveLength(1);
      expect(sheet.cues[0]).toMatchObject({
        id: 'foley-bed',
        kind: 'sfx',
        asset: 'production/audio/foley-bed.wav',
        bed: true,
        start_frame: 0,
        duration_frames: 90,
      });

      // 接入 audio_mix 验证解码采样数、真峰值与响度门禁全绿
      const mixOp = findOp('audio_mix')!;
      const mixOut = new OutBuffer();
      const mixRes = await mixOp.run(normalizeParams(mixOp, { project_root: root }), {
        out: mixOut,
        err: mixOut,
        signal: new AbortController().signal,
        unsafe: false,
      });
      expect(mixRes?.data).toMatchObject({ reused: false, total_frames: 90 });

      const qc = JSON.parse(fs.readFileSync(path.join(audio, 'machine-qc.json'), 'utf8')) as {
        ok: boolean;
        true_peak_dbtp: number;
        target_samples_per_channel: number;
        decoded_samples_per_channel: number;
      };
      expect(qc.ok).toBe(true);
      expect(qc.true_peak_dbtp).toBeLessThanOrEqual(-1.0);
      expect(qc.decoded_samples_per_channel).toBeGreaterThanOrEqual(qc.target_samples_per_channel);
      expect(qc.decoded_samples_per_channel - qc.target_samples_per_channel).toBeLessThan(1024);
    },
  );
});
