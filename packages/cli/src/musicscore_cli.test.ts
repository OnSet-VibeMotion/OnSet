import fs from 'node:fs';
import path from 'node:path';
import { BaseSfxSampleRate, encodeWavPcm16 } from '@onset/engine/baseassets';
import { newToolchain } from '@onset/engine/mediaprobe';
import { ScorePresetIds } from '@onset/engine/musicscore';
import { describe, expect, it } from 'vitest';
import { currentEnvironment } from './cli';
import { hasFfmpeg, makeClip, Buffer as OutBuffer, run, tempDir } from './testutil';
import { CompactCoreOps, describeToolCatalog, searchTools } from './toolsmcp';

async function runJson(args: string[]): Promise<{ code: number; envelope: any; stderr: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, envelope: JSON.parse(out.text), stderr: err.text };
}

function makeShortSfxWav(): Buffer {
  const sr = BaseSfxSampleRate;
  const len = Math.round(0.2 * sr);
  const l = new Float64Array(len);
  const r = new Float64Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const env = Math.exp(-t * 45) * Math.min(1, i / 36);
    const v = 0.7 * env * Math.sin(2 * Math.PI * (80 + 140 * Math.exp(-t * 30)) * t);
    l[i] = v;
    r[i] = v;
  }
  return encodeWavPcm16([l, r], sr);
}

describe('Wave 11-B: musicscore CLI, +0 B MCP budget & PR #63 audio_mix integration', () => {
  it('keeps +0 B compact MCP eager schema growth across flows and SKILL.md < 200 lines', () => {
    expect(CompactCoreOps.has('beat_score')).toBe(false);

    const catalog = describeToolCatalog('orchestrator', '');
    expect(catalog.exposed.some((t) => t.name === 'beat_score')).toBe(false);
    expect(catalog.all.some((t) => t.name === 'beat_score')).toBe(true);

    const searchByName = searchTools(catalog, { query: 'beat_score' });
    expect(searchByName.isError).toBe(false);
    expect(searchByName.text).toContain('preset');

    const searchByZh = searchTools(catalog, { query: '编曲' });
    expect(searchByZh.isError).toBe(false);
    expect(searchByZh.text).toContain('beat_score');

    // 在 speech / story / launch / beat 流程项目中均保持非 eager (+0 B) 且可按需检索
    const tmp = tempDir();
    for (const flowId of ['speech', 'story', 'launch', 'beat']) {
      fs.writeFileSync(
        path.join(tmp, 'onset.flow.json'),
        JSON.stringify({ version: 1, production: { id: flowId, canvas: 'vertical-9x16' } }),
      );
      const flowCatalog = describeToolCatalog('orchestrator', tmp);
      expect(
        flowCatalog.exposed.some((t) => t.name === 'beat_score'),
        flowId,
      ).toBe(false);
      expect(
        flowCatalog.all.some((t) => t.name === 'beat_score'),
        flowId,
      ).toBe(true);
    }

    const skillPath = path.resolve(import.meta.dirname, '../../../skills/onset-cli/SKILL.md');
    const lines = fs.readFileSync(skillPath, 'utf8').trimEnd().split('\n').length;
    expect(lines).toBeLessThan(200);
  });

  it('supports --compile-only, custom --score JSON, and fail-fast error reporting', async () => {
    const dir = tempDir();
    const compiledOut = path.join(dir, 'compiled.json');
    const compRes = await runJson([
      'beat',
      'score',
      '--preset',
      'tech-launch',
      '--bars',
      '4',
      '--compile-only',
      '--out',
      compiledOut,
    ]);
    expect(compRes.code, compRes.stderr).toBe(0);
    expect(compRes.envelope.data.compile_only).toBe(true);
    expect(fs.existsSync(compiledOut)).toBe(true);
    const compiledDoc = JSON.parse(fs.readFileSync(compiledOut, 'utf8'));
    expect(compiledDoc.schema).toBe(1);
    expect(compiledDoc.bars).toBe(4);
    expect(compiledDoc.events.length).toBeGreaterThan(20);

    // 自定义 JSON 乐谱渲染 + 确定性校验
    const customScorePath = path.join(dir, 'custom-score.json');
    fs.writeFileSync(
      customScorePath,
      JSON.stringify({
        name: 'agent-custom',
        bpm: 120,
        bars: 4,
        seed: 777,
        key: 'Cm',
        room: 'studio',
        intensity_curve: [
          { bar: 0, value: 0.2 },
          { bar: 4, value: 0.9 },
        ],
        tracks: [
          { name: 'drums', instrument: 'kick', pattern: 'bd*2 [~ sd]' },
          { name: 'hats', instrument: 'hihat', pattern: 'x(3,8)', min_intensity: 0.25 },
          { name: 'chords', instrument: 'epiano', pattern: '<Cm7 Abmaj7 Fm7 G7>', min_intensity: 0.4, room: 0.5 },
        ],
      }),
    );
    const wav1 = path.join(dir, 'custom-1.wav');
    const wav2 = path.join(dir, 'custom-2.wav');
    const r1 = await runJson(['beat', 'score', '--score', customScorePath, '--out', wav1]);
    const r2 = await runJson(['beat', 'score', '--score', customScorePath, '--out', wav2]);
    expect(r1.code, r1.stderr).toBe(0);
    expect(r2.code, r2.stderr).toBe(0);
    expect(r1.envelope.data.sha256).toBe(r2.envelope.data.sha256);

    // 语法/字段错误返回带轨道与路径的精确失败
    const badScorePath = path.join(dir, 'bad-score.json');
    fs.writeFileSync(
      badScorePath,
      JSON.stringify({
        bpm: 120,
        bars: 4,
        tracks: [{ name: 'bad-pad', instrument: 'pad', pattern: 'Cm7', during: '0-9' }],
      }),
    );
    const badRes = await runJson(['beat', 'score', '--score', badScorePath, '--compile-only']);
    expect(badRes.code).toBe(1);
    expect(badRes.envelope.ok).toBe(false);
    expect(badRes.envelope.error).toContain('bad-pad');
    expect(badRes.envelope.error).toContain('during');
  });

  it.skipIf(!hasFfmpeg)(
    'exports all 4 presets at 8 bars verified by FFmpeg ebur128 and chains cleanly into PR #63 audio mix',
    async () => {
      const root = tempDir();
      const tc = newToolchain(currentEnvironment());

      for (const presetId of ScorePresetIds) {
        const outWav = path.join(root, `${presetId}.wav`);
        const res = await runJson(['beat', 'score', '--preset', presetId, '--bars', '8', '--out', outWav]);
        expect(res.code, `${presetId}: ${res.stderr}`).toBe(0);
        expect(fs.existsSync(outWav)).toBe(true);

        const ebu = tc.measureProgramLoudness(outWav);
        expect(ebu.integrated_lufs, `${presetId} ebur128 LUFS`).toBeGreaterThanOrEqual(-17.8);
        expect(ebu.integrated_lufs, `${presetId} ebur128 LUFS`).toBeLessThanOrEqual(-14.2);
        expect(ebu.true_peak_dbtp, `${presetId} ebur128 true peak`).toBeLessThanOrEqual(-1.0);
      }

      // 串联 PR #63：导出 kinetic-beat BGM + 自动提取底鼓 duck-events，再喂入 onset audio mix --room studio --duck-events
      const audioDir = path.join(root, 'production/audio');
      const assetsDir = path.join(root, 'assets');
      fs.mkdirSync(audioDir, { recursive: true });
      fs.mkdirSync(assetsDir, { recursive: true });
      fs.writeFileSync(
        path.join(root, 'frame.md'),
        '---\ncanvas: {width_px: 320, height_px: 240, fps: 30}\naudio: {final_integrated_lufs: -14, final_lufs_tolerance: 2, true_peak_max_dbtp: -1}\n---\n',
      );
      makeClip(path.join(root, 'production/silent-master.mp4'), 'testsrc2=s=320x240:r=30:d=4');
      fs.writeFileSync(path.join(assetsDir, 'hit.wav'), makeShortSfxWav());

      const bgmPath = path.join(assetsDir, 'score-bgm.wav');
      const duckPath = path.join(audioDir, 'score-duck.json');
      const genRes = await runJson([
        'beat',
        'score',
        '--preset',
        'kinetic-beat',
        '--bars',
        '2',
        '--bpm',
        '120',
        '--out',
        bgmPath,
        '--export-duck-events',
        duckPath,
      ]);
      expect(genRes.code, genRes.stderr).toBe(0);
      expect(fs.existsSync(duckPath)).toBe(true);

      fs.writeFileSync(
        path.join(audioDir, 'cue-sheet.json'),
        JSON.stringify({
          schema: 1,
          cues: [{ kind: 'sfx', asset: 'assets/hit.wav', anchor_frame: 30, duration_frames: 4, gain_db: -4 }],
        }),
      );

      const mixRes = await runJson([
        'audio',
        'mix',
        '--project-root',
        root,
        '--primary-music',
        'assets/score-bgm.wav',
        '--expect-frames',
        '120',
        '--room',
        'studio',
        '--duck-events',
        'production/audio/score-duck.json',
      ]);
      expect(mixRes.code, JSON.stringify(mixRes.envelope)).toBe(0);
      expect(mixRes.envelope.data.room_preset).toBe('studio');
      expect(mixRes.envelope.data.duck_event_count).toBeGreaterThan(0);

      const finalEbu = tc.measureProgramLoudness(path.join(audioDir, 'candidate.mp4'));
      expect(finalEbu.true_peak_dbtp).toBeLessThanOrEqual(-1.0);
    },
    60_000,
  );
});
