import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { envMap, lookPath } from '../envutil';
import { newToolchain } from '../mediaprobe';
import * as series from '../series';
import { discoverScenes } from '../studio/scenes';
import {
  analyzeSplitCandidates,
  buildDefaultSplitPlan,
  buildSplitPlanFromCuts,
  exportSplitEpisodes,
  findSymlinks,
  promoteSplitToSeries,
  remapCueSheetForEpisode,
  sliceAlignItems,
  sliceScriptMarkdown,
  suggestSplitPlan,
  validateSplitPlan,
} from './index';

let hasFfmpeg = false;
try {
  lookPath('ffmpeg', process.env.PATH ?? '');
  lookPath('ffprobe', process.env.PATH ?? '');
  hasFfmpeg = true;
} catch {
  hasFfmpeg = false;
}

const tempDirs: string[] = [];
function makeTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

/** 写入一个真实可用的 48kHz 立体声 PCM16 WAV（指定静音区间） */
function writeTestWav(file: string, durationSec: number, silenceSpans: [number, number][]): void {
  const sr = 48000;
  const ch = 2;
  const totalFrames = Math.round(durationSec * sr);
  const dataBytes = totalFrames * ch * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(ch, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * ch * 2, 28);
  buf.writeUInt16LE(ch * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < totalFrames; i++) {
    const t = i / sr;
    const isSilent = silenceSpans.some(([a, b]) => t >= a && t <= b);
    const val = isSilent ? 0 : Math.round(Math.sin(2 * Math.PI * 330 * t) * 7000);
    const off = 44 + i * 4;
    buf.writeInt16LE(val, off);
    buf.writeInt16LE(val, off + 2);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
}

const FrameMd = `---
canvas:
  width_px: 320
  height_px: 180
  fps: 30
  orientation: landscape
audio:
  final_integrated_lufs: -16
  final_lufs_tolerance: 2.0
  true_peak_max_dbtp: -1.0
---
# 画幅规格
`;

function createSyntheticProject(
  opts: { withBlockedMiddle?: boolean; withStage?: boolean; withSymlink?: boolean } = {},
): string {
  const root = makeTemp('onset-split-proj-');
  fs.writeFileSync(path.join(root, 'frame.md'), FrameMd);
  fs.writeFileSync(
    path.join(root, 'onset.flow.json'),
    JSON.stringify({ version: 1, production: { id: 'speech', canvas: 'landscape-16x9', render_prompt: 9 } }, null, 2),
  );
  fs.writeFileSync(path.join(root, 'onset.conf'), 'TTS_PROVIDER=breeze\n');
  fs.mkdirSync(path.join(root, 'production/audio'), { recursive: true });
  fs.mkdirSync(path.join(root, 'assets/audio/bgm'), { recursive: true });
  fs.mkdirSync(path.join(root, 'assets/audio/sfx'), { recursive: true });
  fs.mkdirSync(path.join(root, '.onset/resources'), { recursive: true });
  fs.writeFileSync(path.join(root, '.onset/resources/kit-hash'), 'export const ok = 1;\n');

  fs.writeFileSync(
    path.join(root, 'production/production-config.json'),
    JSON.stringify({
      title: '测试长视频精讲',
      contentBoundary: { targetDurationMinutes: '1-2' },
      voice: { ttsVoice: '测试女声' },
      filmStyle: { default: 'lemo-opuscar/paper-popup' },
    }),
  );

  fs.writeFileSync(
    path.join(root, 'production/script-final.md'),
    `# 第一章 开篇

@{p1}第一段测试话术@{/p1}。

# 第二章 核心

@{p2}第二段核心内容@{/p2}。

# 第三章 总结

@{p3}第三段总结收尾@{/p3}。
`,
  );

  // 3 scenes x 2.0s (60 frames each) = 6.0s total (180 frames)
  const alignItems = [
    { text: '第', start: 0.1, end: 0.3 },
    { text: '一', start: 0.3, end: 0.5 },
    { text: '段', start: 0.5, end: 0.7 },
    { text: '测', start: 0.7, end: 0.9 },
    { text: '试', start: 0.9, end: 1.1 },
    { text: '话', start: 1.1, end: 1.3 },
    { text: '术', start: 1.3, end: 1.6 },
    // scene-001|002 @ 2.0s: clean 400ms silence (1.6..2.05) OR blocked token spanning 1.9..2.2
    ...(opts.withBlockedMiddle ? [{ text: '第', start: 1.85, end: 2.25 }] : [{ text: '第', start: 2.05, end: 2.3 }]),
    { text: '二', start: 2.3, end: 2.6 },
    { text: '段', start: 2.6, end: 2.9 },
    { text: '核', start: 2.9, end: 3.2 },
    { text: '心', start: 3.2, end: 3.5 },
    { text: '内', start: 3.5, end: 3.7 },
    { text: '容', start: 3.7, end: 4.01 },
    // scene-002|003 @ 4.0s: tight_safe (10ms overflow, valley at 4.0s)
    { text: '第', start: 4.01, end: 4.3 },
    { text: '三', start: 4.3, end: 4.6 },
    { text: '段', start: 4.6, end: 4.9 },
    { text: '总', start: 4.9, end: 5.2 },
    { text: '结', start: 5.2, end: 5.4 },
    { text: '收', start: 5.4, end: 5.6 },
    { text: '尾', start: 5.6, end: 5.8 },
  ];
  fs.writeFileSync(path.join(root, 'production/audio/align.json'), JSON.stringify(alignItems, null, 2));

  // WAV silence at 1.65..2.04 (clean unless blocked) and tiny dip at 3.99..4.01
  const silences: [number, number][] = opts.withBlockedMiddle
    ? [
        [3.99, 4.01],
        [5.85, 6.0],
      ]
    : [
        [1.65, 2.04],
        [3.99, 4.01],
        [5.85, 6.0],
      ];
  writeTestWav(path.join(root, 'production/audio/voice.wav'), 6.0, silences);
  writeTestWav(path.join(root, 'assets/audio/bgm/bed.wav'), 8.0, []);
  writeTestWav(path.join(root, 'assets/audio/sfx/pop.wav'), 0.4, []);

  fs.writeFileSync(
    path.join(root, 'production/audio/cue-sheet.json'),
    JSON.stringify({
      schema: 1,
      cues: [
        {
          kind: 'music',
          asset: 'assets/audio/bgm/bed.wav',
          start_frame: 0,
          duration_frames: 180,
          source_start_frame: 0,
          gain_db: -24,
          fade_in_frames: 10,
          fade_out_frames: 10,
        },
        {
          kind: 'sfx',
          asset: 'assets/audio/sfx/pop.wav',
          phrase_id: 'p1',
          duration_frames: 10,
          gain_db: -14,
        },
        {
          kind: 'sfx',
          asset: 'assets/audio/sfx/pop.wav',
          phrase_id: 'p3',
          duration_frames: 10,
          gain_db: -14,
        },
      ],
    }),
  );

  const sceneDefs = [
    { id: 'scene-001', ch: '第一章 开篇', start: 0, end: 60, text: '第一段测试话术。' },
    {
      id: 'scene-002',
      ch: '第二章 核心',
      start: 60,
      end: 120,
      text: '第二段核心内容。',
      exit: { peer: 'scene-003', device: 'carry', cross_chapter: true },
    },
    {
      id: 'scene-003',
      ch: '第三章 总结',
      start: 120,
      end: 180,
      text: '第三段总结收尾。',
      enter: { peer: 'scene-002', device: 'carry', cross_chapter: true },
    },
  ];

  for (const s of sceneDefs) {
    const dir = path.join(root, 'scenes', s.id);
    fs.mkdirSync(dir, { recursive: true });
    if (opts.withSymlink) {
      try {
        fs.symlinkSync('../../.onset/resources/kit-hash', path.join(dir, 'scene-kit.js'));
      } catch {
        fs.writeFileSync(path.join(dir, 'scene-kit.js'), 'export const ok = 1;\n');
      }
    } else {
      fs.writeFileSync(path.join(dir, 'scene-kit.js'), 'export const ok = 1;\n');
    }
    fs.writeFileSync(path.join(dir, 'transcription.srt'), `1\n00:00:00,000 --> 00:00:02,000\n${s.text}\n`);
    fs.writeFileSync(path.join(dir, 'phrase-timeline.json'), JSON.stringify({ schema: 1, fps: 30, phrases: [] }));
    fs.writeFileSync(
      path.join(dir, 'scene.json'),
      JSON.stringify(
        {
          id: s.id,
          duration_seconds: 2.0,
          output: 'out.mp4',
          transcript: 'transcription.srt',
          text: s.text,
          timing: {
            fps: 30,
            start_frame: s.start,
            end_frame_exclusive: s.end,
            chapter: s.ch,
            phrases: 'phrase-timeline.json',
            look: { background: '#F3EAD8', surface: '#FAF6EE', ink: '#2E2219', accent: '#C94A2F' },
            ...(s.enter ? { enter: s.enter } : {}),
            ...(s.exit ? { exit: s.exit } : {}),
          },
        },
        null,
        2,
      ),
    );
  }

  if (opts.withStage) {
    fs.mkdirSync(path.join(root, 'production/stages/main-stage'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'production/stages/main-stage/stage.json'),
      JSON.stringify({
        schema: 1,
        id: 'main-stage',
        engine: 'canvas2d',
        entry: 'stage.js',
        world_seed: 1,
        actors: [],
        cameras: [{ id: 'cam1', position: [0, 0, 5], target: [0, 0, 0] }],
        lighting: {},
      }),
    );
    fs.writeFileSync(path.join(root, 'production/stages/main-stage/stage.js'), 'export function createStage() {}\n');
    fs.writeFileSync(path.join(root, 'production/stages/main-stage/README.md'), '# stage\n');
    fs.writeFileSync(
      path.join(root, 'production/stage-plan.json'),
      JSON.stringify({
        schema: 1,
        stages: [
          {
            id: 'main-stage',
            source_scene: 'scene-001',
            shots: [
              { scene_id: 'scene-001', role: 'master', camera: 'cam1' },
              { scene_id: 'scene-002', role: 'shot', camera: 'cam1', enter_state_from: 'scene-001' },
            ],
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(root, 'scenes/scene-001/state-exit.json'),
      JSON.stringify({ schema: 1, stage_id: 'main-stage', frame: 59, actors: [] }),
    );
  }

  return root;
}

async function renderSyntheticSceneMp4s(root: string): Promise<void> {
  const tc = newToolchain(envMap());
  const colors = ['0xD9A35F', '0x4A7C59', '0x3B5998'];
  for (let i = 0; i < 3; i++) {
    const sid = `scene-00${i + 1}`;
    const dir = path.join(root, 'scenes', sid);
    const out = path.join(dir, 'out.mp4');
    const res = await tc.runAsync(tc.ffmpegPath(), [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=${colors[i]}:s=320x180:r=30`,
      '-frames:v',
      '60',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-colorspace',
      'bt709',
      '-an',
      '-movflags',
      '+faststart',
      out,
    ]);
    if (res.error) throw new Error(res.stderr.toString('utf8') || res.error);
    const sjHash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(dir, 'scene.json')))
      .digest('hex');
    fs.writeFileSync(
      path.join(dir, '.onset-render.json'),
      JSON.stringify({
        schema: 2,
        output: 'out.mp4',
        output_size: fs.statSync(out).size,
        parts: { 'file:scene.json': sjHash },
      }),
    );
  }
}

describe('split engine pure logic', () => {
  it('classifies clean, tight_safe, and blocked boundaries accurately and avoids blocked cuts in DP', () => {
    const rootClean = createSyntheticProject();
    const a1 = analyzeSplitCandidates(rootClean);
    expect(a1.scenes).toHaveLength(3);
    expect(a1.boundaries).toHaveLength(2);
    expect(a1.boundaries[0].grade).toBe('clean');
    expect(a1.boundaries[1].grade).toBe('tight_safe');

    const rootBlocked = createSyntheticProject({ withBlockedMiddle: true });
    const a2 = analyzeSplitCandidates(rootBlocked);
    expect(a2.boundaries[0].grade).toBe('blocked');
    const dpPlan = buildDefaultSplitPlan(a2, { episodes: 2 });
    expect(dpPlan.episodes).toHaveLength(2);
    // Must pick boundary index 1 (tight_safe), never boundary index 0 (blocked)
    expect(dpPlan.episodes[0].scene_ids).toEqual(['scene-001', 'scene-002']);
    expect(() => validateSplitPlan(buildSplitPlanFromCuts(a2, [0]), a2)).toThrow(/红灯阻塞/);
  });

  it('slices script markdown, zero-shifts align items, and remaps BGM/SFX cues cleanly', () => {
    const md = '# A\n\nP1\n\nP2\n\n# B\n\nP3\n';
    expect(sliceScriptMarkdown(md, [2, 3])).toContain('# A');
    expect(sliceScriptMarkdown(md, [2, 3])).toContain('P2');
    expect(sliceScriptMarkdown(md, [2, 3])).toContain('# B');
    expect(sliceScriptMarkdown(md, [2, 3])).toContain('P3');
    expect(sliceScriptMarkdown(md, [2, 3])).not.toContain('P1');

    const shifted = sliceAlignItems(
      [
        { text: 'a', start: 0.2, end: 0.5, segment: 0 },
        { text: 'b', start: 2.1, end: 2.4, segment: 0 },
      ],
      2.0,
      4.0,
    );
    expect(shifted).toEqual([{ text: 'b', start: 0.1, end: 0.4, segment: 0 }]);

    const remapped = remapCueSheetForEpisode({
      sourceRoot: os.tmpdir(),
      sourceSheet: {
        schema: 1,
        cues: [
          {
            kind: 'music',
            asset: 'bgm.wav',
            start_frame: 0,
            duration_frames: 180,
            source_start_frame: 0,
            fade_in_frames: 5,
            fade_out_frames: 5,
          },
          { kind: 'sfx', asset: 'pop.wav', phrase_id: 'p1', duration_frames: 10 },
          { kind: 'sfx', asset: 'pop.wav', phrase_id: 'p2', duration_frames: 10 },
          { kind: 'sfx', asset: 'bed.wav', bed: true, start_frame: 0, duration_frames: 180, source_start_frame: 0 },
        ],
      },
      epStartFrame: 60,
      epEndFrameExclusive: 120,
      targetFrames: 75,
      fps: 30,
      episodePhraseIds: new Set(['p2']),
    });
    expect(remapped.cues).toHaveLength(3);
    expect(remapped.cues[0]).toMatchObject({
      kind: 'music',
      start_frame: 0,
      duration_frames: 60,
      source_start_frame: 60,
    });
    expect((remapped.cues[0].fade_in_frames as number) >= 24).toBe(true);
    expect((remapped.cues[0].fade_out_frames as number) >= 30).toBe(true);
    expect(remapped.cues[1]).toMatchObject({ kind: 'sfx', phrase_id: 'p2' });
    expect(remapped.cues[2]).toMatchObject({ kind: 'sfx', bed: true, source_start_frame: 60, duration_frames: 60 });
  });

  it('validates AI split suggestion, retries on invalid JSON, and snaps blocked cuts', async () => {
    const root = createSyntheticProject({ withBlockedMiddle: true });
    const analysis = analyzeSplitCandidates(root);
    let calls = 0;
    const res = await suggestSplitPlan(
      { analysis, targetEpisodes: 2 },
      {
        cfg: { orchestrator: 'claude', orchestratorModel: '', optimizer: '', optimizerModel: '' },
        env: {},
        unsafe: false,
        call: async () => {
          calls++;
          if (calls === 1) return 'not json at all';
          return JSON.stringify({
            rationale: '按章节拆成两集',
            episodes: [
              { title: '上篇', start_scene_id: 'scene-001', end_scene_id: 'scene-001', rationale: '开篇' },
              { title: '下篇', start_scene_id: 'scene-002', end_scene_id: 'scene-003', rationale: '核心与总结' },
            ],
          });
        },
      },
    );
    expect(calls).toBe(2);
    expect(res.warnings.some((w) => w.includes('已自动吸附'))).toBe(true);
    expect(res.plan.episodes[0].scene_ids).toEqual(['scene-001', 'scene-002']);
    expect(res.plan.episodes[1].scene_ids).toEqual(['scene-003']);
  });
});

describe.skipIf(!hasFfmpeg)('split Form A (export) & Form B (promote to Series) with ffmpeg', () => {
  it('exports Form A episodes with zero re-render middle, outro card, zero-based SRT, and passing machine-qc', async () => {
    const root = createSyntheticProject();
    await renderSyntheticSceneMp4s(root);
    const analysis = analyzeSplitCandidates(root);
    const plan = buildSplitPlanFromCuts(analysis, [0, 1], {
      titles: ['开篇', '核心', '总结'],
      options: {
        boundary_visual_fade_frames: 10,
        closing_hold_frames: 15,
        outro_card: { enabled: true, duration_frames: 30 },
        remix_audio: true,
      },
    });

    const res = await exportSplitEpisodes(root, { plan, overwrite: true });
    expect(res.episodes).toHaveLength(3);
    expect(res.reused_scenes).toBe(3);
    expect(fs.existsSync(res.manifest)).toBe(true);
    // EP1 & EP2 have 60 content + 15 closing hold + 30 outro card = 105 frames; EP3 has 60 frames
    expect(res.episodes[0].frames).toBe(105);
    expect(res.episodes[1].frames).toBe(105);
    expect(res.episodes[2].frames).toBe(60);

    for (const ep of res.episodes) {
      expect(fs.existsSync(ep.video)).toBe(true);
      expect(ep.srt && fs.existsSync(ep.srt)).toBe(true);
      expect(ep.machine_qc && fs.existsSync(ep.machine_qc)).toBe(true);
      const qc = JSON.parse(fs.readFileSync(ep.machine_qc!, 'utf8')) as { ok: boolean };
      expect(qc.ok).toBe(true);
    }
  }, 60_000);

  it('promotes Form B to native Series with 0 symlinks, stale=false, Shared Stage decoupled, and source untouched', async () => {
    const root = createSyntheticProject({ withStage: true, withSymlink: true });
    await renderSyntheticSceneMp4s(root);
    const beforeVoiceSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(root, 'production/audio/voice.wav')))
      .digest('hex');
    const beforeScene1Mtime = fs.statSync(path.join(root, 'scenes/scene-001/out.mp4')).mtimeMs;

    const seriesRoot = makeTemp('onset-split-series-root-');
    const parentDir = makeTemp('onset-split-parent-');
    const analysis = analyzeSplitCandidates(root);
    const plan = buildSplitPlanFromCuts(analysis, [0], {
      titles: ['上集', '下集'],
      options: { reuse_strategy: 'copy' },
    });

    // Reject overlapping target inside source project before touching disk
    await expect(
      promoteSplitToSeries(root, { plan, seriesName: '冲突测试', seriesRoot, parentDir: root, overwrite: true }),
    ).rejects.toThrow(/不能与原项目重叠/);

    const res = await promoteSplitToSeries(root, {
      plan,
      seriesName: '测试系列专栏',
      seriesRoot,
      parentDir,
      overwrite: true,
    });

    expect(res.series_created).toBe(true);
    expect(res.source_project_untouched).toBe(true);
    expect(res.episodes).toHaveLength(2);
    // Original project must NOT be bound to series or mutated (including mtime!)
    expect(series.readBinding(root)).toBeNull();
    expect(fs.statSync(path.join(root, 'scenes/scene-001/out.mp4')).mtimeMs).toBe(beforeScene1Mtime);
    const afterVoiceSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(root, 'production/audio/voice.wav')))
      .digest('hex');
    expect(afterVoiceSha).toBe(beforeVoiceSha);

    // Child episodes: 0 symlinks, all scenes exists & stale=false, bound to series, Stage decoupled!
    expect(res.episodes[1].decoupled_stage_shots).toBe(1);
    for (const ep of res.episodes) {
      expect(findSymlinks(ep.project_dir)).toEqual([]);
      const binding = series.readBinding(ep.project_dir);
      expect(binding?.series_id).toBe(res.series_id);
      expect(binding?.episode).toBe(ep.episode);
      const scenes = discoverScenes(ep.project_dir);
      expect(scenes.length).toBe(ep.scene_count);
      expect(scenes.every((s) => s.exists && !s.stale)).toBe(true);
      expect(ep.final_video && fs.existsSync(ep.final_video)).toBe(true);
    }
    // Verify EP02 scene-001 received static enter-state.json from EP01 scene-001 state-exit.json
    expect(fs.existsSync(path.join(res.episodes[1].project_dir, 'scenes/scene-001/enter-state.json'))).toBe(true);
  }, 60_000);
});
