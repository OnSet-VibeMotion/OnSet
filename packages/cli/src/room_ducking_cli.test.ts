import fs from 'node:fs';
import path from 'node:path';
import { BaseSfxSampleRate, encodeWavPcm16 } from '@onset/engine/baseassets';
import {
  decodeStereoFloat32PCM,
  MixSampleRate,
  measureAudioLevels,
  newToolchain,
  rmsToDB,
} from '@onset/engine/mediaprobe';
import { describe, expect, it } from 'vitest';
import { currentEnvironment } from './cli';
import { hasFfmpeg, makeClip, Buffer as OutBuffer, run, tempDir } from './testutil';
import { CompactCoreOps, describeToolCatalog, searchTools } from './toolsmcp';

function makeShortImpactWav(durationSec = 0.15): Buffer {
  const sr = BaseSfxSampleRate;
  const len = Math.round(durationSec * sr);
  const l = new Float64Array(len);
  const r = new Float64Array(len);
  const activeLen = Math.min(len, Math.round(0.07 * sr));
  for (let i = 0; i < activeLen; i++) {
    const t = i / sr;
    const env = Math.exp(-t * 55) * Math.min(1, i / 48) * Math.min(1, (activeLen - 1 - i) / 48);
    const freq = 60 + 160 * Math.exp(-t * 35);
    const s = 0.75 * env * Math.sin(2 * Math.PI * freq * t);
    l[i] = s;
    r[i] = s;
  }
  return encodeWavPcm16([l, r], sr);
}

function makeStereoBgmWav(durationSec = 4.0): Buffer {
  const sr = BaseSfxSampleRate;
  const len = Math.round(durationSec * sr);
  const l = new Float64Array(len);
  const r = new Float64Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const fade = Math.min(1, i / 480, (len - 1 - i) / 480);
    l[i] = 0.25 * fade * (Math.sin(2 * Math.PI * 220 * t) * 0.7 + Math.sin(2 * Math.PI * 330 * t) * 0.3);
    r[i] = 0.25 * fade * (Math.sin(2 * Math.PI * 220 * t) * 0.7 + Math.sin(2 * Math.PI * 440 * t) * 0.3);
  }
  return encodeWavPcm16([l, r], sr);
}

function windowRmsDb(bus: [Float64Array, Float64Array], startSec: number, endSec: number): number {
  const s0 = Math.max(0, Math.floor(startSec * MixSampleRate));
  const s1 = Math.min(bus[0].length, Math.floor(endSec * MixSampleRate));
  let sumSq = 0;
  let count = 0;
  for (let i = s0; i < s1; i++) {
    const l = bus[0][i]!;
    const r = bus[1][i]!;
    sumSq += l * l + r * r;
    count += 2;
  }
  return count > 0 ? rmsToDB(Math.sqrt(sumSq / count)) : -120;
}

async function runJson(args: string[]): Promise<{ code: number; envelope: any; stderr: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, envelope: JSON.parse(out.text), stderr: err.text };
}

describe('Wave 10-D: shared-room reverb bus & event-driven BGM ducking CLI/MCP', () => {
  it('keeps +0 B compact MCP eager schema growth and SKILL.md < 200 lines', () => {
    expect(CompactCoreOps.has('sfx_render_events')).toBe(false);

    const catalog = describeToolCatalog('orchestrator', '');
    const audioMixTool = catalog.exposed.find((t) => t.name === 'audio_mix');
    expect(audioMixTool).toBeDefined();
    // audio_mix is in CompactCoreOps, so new CLI DSP flags MUST be cliOnly (absent from eager MCP schema)
    for (const cliFlag of ['room', 'duck_events', 'duck_db']) {
      expect(audioMixTool!.inputSchema.properties).not.toHaveProperty(cliFlag);
    }

    const found = searchTools(catalog, { query: 'sfx_render_events' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain('room');

    const skillPath = path.resolve(import.meta.dirname, '../../../skills/onset-cli/SKILL.md');
    const lines = fs.readFileSync(skillPath, 'utf8').trimEnd().split('\n').length;
    expect(lines).toBeLessThan(200);
  });

  it('supports --room on onset sfx render-events while preserving dry default', async () => {
    const root = tempDir();
    const s1 = path.join(root, 'scenes/scene-001');
    fs.mkdirSync(s1, { recursive: true });
    fs.writeFileSync(path.join(root, 'frame.md'), '---\ncanvas: {width_px: 320, height_px: 240, fps: 30}\n---\n');
    fs.writeFileSync(
      path.join(s1, 'scene.json'),
      JSON.stringify({ id: 'scene-001', timing: { fps: 30, start_frame: 0, end_frame_exclusive: 90 } }),
    );
    fs.writeFileSync(
      path.join(s1, 'sfx-events.json'),
      JSON.stringify({ schema: 1, events: [{ frame: 15, preset: 'impact', gain_db: -3 }] }),
    );

    const dry = await runJson(['sfx', 'render-events', '--project-root', root, '--update-cue-sheet=false']);
    expect(dry.code, dry.stderr).toBe(0);
    expect(dry.envelope.data.room_preset).toBeUndefined();

    const studio = await runJson([
      'sfx',
      'render-events',
      '--project-root',
      root,
      '--room',
      'studio',
      '--update-cue-sheet=false',
    ]);
    expect(studio.code, studio.stderr).toBe(0);
    expect(studio.envelope.data.room_preset).toBe('studio');
    expect(studio.envelope.data.sha256).not.toBe(dry.envelope.data.sha256);
  });

  it.skipIf(!hasFfmpeg)(
    'applies studio shared-room reverb + -10 dB event ducking end-to-end with zero clipping',
    async () => {
      const root = tempDir();
      const audioDir = path.join(root, 'production/audio');
      const assetsDir = path.join(root, 'assets');
      fs.mkdirSync(audioDir, { recursive: true });
      fs.mkdirSync(assetsDir, { recursive: true });
      fs.writeFileSync(
        path.join(root, 'frame.md'),
        '---\ncanvas: {width_px: 320, height_px: 240, fps: 30}\naudio: {final_integrated_lufs: -14, final_lufs_tolerance: 2, true_peak_max_dbtp: -1}\n---\n',
      );
      makeClip(path.join(root, 'production/silent-master.mp4'), 'testsrc2=s=320x240:r=30:d=4');
      fs.writeFileSync(path.join(assetsDir, 'bgm.wav'), makeStereoBgmWav(4.0));
      fs.writeFileSync(path.join(assetsDir, 'impact.wav'), makeShortImpactWav(0.15));

      const cueSheetPath = path.join(audioDir, 'cue-sheet.json');
      fs.writeFileSync(
        cueSheetPath,
        JSON.stringify({
          schema: 1,
          cues: [
            { kind: 'sfx', asset: 'assets/impact.wav', anchor_frame: 30, duration_frames: 4, gain_db: -3 },
            { kind: 'sfx', asset: 'assets/impact.wav', anchor_frame: 75, duration_frames: 4, gain_db: -3 },
          ],
        }),
      );
      const duckEventsPath = path.join(audioDir, 'duck-events.json');
      fs.writeFileSync(
        duckEventsPath,
        JSON.stringify([
          { tSec: 1.0, durationSec: 0.15, kind: 'hit', duckDb: -10 },
          { tSec: 2.5, durationSec: 0.15, kind: 'hit', duckDb: -10 },
        ]),
      );

      // 1. Baseline dry mix (no --room, no --duck-events)
      const dryRes = await runJson([
        'audio',
        'mix',
        '--project-root',
        root,
        '--primary-music',
        'assets/bgm.wav',
        '--expect-frames',
        '120',
      ]);
      expect(dryRes.code, JSON.stringify(dryRes.envelope)).toBe(0);
      expect(dryRes.envelope.data.room_preset).toBeUndefined();
      expect(dryRes.envelope.data.duck_event_count).toBeUndefined();

      const tc = newToolchain(currentEnvironment());
      const samples = 4 * MixSampleRate;
      const drySfxBus = await decodeStereoFloat32PCM(tc, path.join(audioDir, 'sfx.wav'), samples);
      const dryTailDb = windowRmsDb(drySfxBus, 1.15, 1.4);
      expect(dryTailDb).toBeLessThan(-90);

      // 2. Shared-room studio reverb + -10 dB event-driven BGM ducking
      const wetRes = await runJson([
        'audio',
        'mix',
        '--project-root',
        root,
        '--primary-music',
        'assets/bgm.wav',
        '--expect-frames',
        '120',
        '--room',
        'studio',
        '--duck-events',
        'production/audio/duck-events.json',
        '--replace',
      ]);
      expect(wetRes.code, JSON.stringify(wetRes.envelope)).toBe(0);
      expect(wetRes.envelope.data.room_preset).toBe('studio');
      expect(wetRes.envelope.data.duck_event_count).toBe(2);

      // Verify (1) reverb tail energy in t=1.15..1.40s is clearly above dry silence floor
      const wetSfxBus = await decodeStereoFloat32PCM(tc, path.join(audioDir, 'sfx.wav'), samples);
      const wetTailDb = windowRmsDb(wetSfxBus, 1.15, 1.4);
      expect(wetTailDb).toBeGreaterThan(-65);
      expect(wetTailDb).toBeGreaterThan(dryTailDb + 25);

      // Verify (2) BGM RMS drops ~8..10 dB during hit windows vs undisturbed t=0.3..0.7s
      const duckedMusicBus = await decodeStereoFloat32PCM(tc, path.join(audioDir, 'music.wav'), samples);
      const undisturbedDb = windowRmsDb(duckedMusicBus, 0.3, 0.7);
      const hit1Db = windowRmsDb(duckedMusicBus, 1.0, 1.2);
      const hit2Db = windowRmsDb(duckedMusicBus, 2.5, 2.7);
      expect(undisturbedDb - hit1Db).toBeGreaterThan(8.0);
      expect(undisturbedDb - hit1Db).toBeLessThan(11.0);
      expect(undisturbedDb - hit2Db).toBeGreaterThan(8.0);
      expect(undisturbedDb - hit2Db).toBeLessThan(11.0);

      // Verify (3) zero clipping in final premaster.wav and candidate.mp4 via mediaprobe
      expect(measureAudioLevels(tc, path.join(audioDir, 'premaster.wav')).sample_peak_db).toBeLessThanOrEqual(-0.5);
      expect(measureAudioLevels(tc, path.join(audioDir, 'candidate.mp4')).sample_peak_db).toBeLessThanOrEqual(-0.5);

      // Verify (4) --duck-events auto extracts from non-bed SFX cues cleanly
      const autoRes = await runJson([
        'audio',
        'mix',
        '--project-root',
        root,
        '--primary-music',
        'assets/bgm.wav',
        '--expect-frames',
        '120',
        '--room',
        'studio',
        '--duck-events',
        'auto',
        '--duck-db',
        '-10',
        '--replace',
      ]);
      expect(autoRes.code, JSON.stringify(autoRes.envelope)).toBe(0);
      expect(autoRes.envelope.data.duck_event_count).toBe(2);

      // Verify (5) cue-sheet.json inline room & duck_events work without CLI flags (MCP path)
      fs.writeFileSync(
        cueSheetPath,
        JSON.stringify({
          schema: 1,
          room: 'intimate',
          duck_events: [{ tSec: 1.0, durationSec: 0.15, kind: 'hit', duckDb: -9 }],
          cues: [{ kind: 'sfx', asset: 'assets/impact.wav', anchor_frame: 30, duration_frames: 4, gain_db: -3 }],
        }),
      );
      const sheetRes = await runJson([
        'audio',
        'mix',
        '--project-root',
        root,
        '--primary-music',
        'assets/bgm.wav',
        '--expect-frames',
        '120',
        '--replace',
      ]);
      expect(sheetRes.code, JSON.stringify(sheetRes.envelope)).toBe(0);
      expect(sheetRes.envelope.data.room_preset).toBe('intimate');
      expect(sheetRes.envelope.data.duck_event_count).toBe(1);

      // Verify (6) when no SFX cues exist, room_preset is omitted from returned data (matches actual DSP)
      fs.writeFileSync(cueSheetPath, JSON.stringify({ schema: 1, cues: [] }));
      const noSfxRes = await runJson([
        'audio',
        'mix',
        '--project-root',
        root,
        '--primary-music',
        'assets/bgm.wav',
        '--expect-frames',
        '120',
        '--room',
        'studio',
        '--replace',
      ]);
      expect(noSfxRes.code, JSON.stringify(noSfxRes.envelope)).toBe(0);
      expect(noSfxRes.envelope.data.room_preset).toBeUndefined();
    },
    60_000,
  );
});
