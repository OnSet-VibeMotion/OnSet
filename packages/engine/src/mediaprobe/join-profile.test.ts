import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeJoinProfile,
  analyzeJoinProfileFrames,
  compareJoinsAgainstSegments,
  DefaultJoinProfileHeight,
  DefaultJoinProfileWidth,
  isCheesyPresetTransitionEffect,
  isTransitionMotionEffect,
  type JoinEvent,
  writeJoinProfileReportJSON,
} from './join-profile';
import { newToolchain } from './toolchain';

const W = DefaultJoinProfileWidth;
const H = DefaultJoinProfileHeight;

function solidFrame(r: number, g: number, b: number): Uint8Array {
  const out = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    out[i * 3] = r;
    out[i * 3 + 1] = g;
    out[i * 3 + 2] = b;
  }
  return out;
}

function blendFrames(a: Uint8Array, b: Uint8Array, t: number): Uint8Array {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) {
    out[i] = Math.round(a[i]! * (1 - t) + b[i]! * t);
  }
  return out;
}

function withBox(
  base: Uint8Array,
  x0: number,
  y0: number,
  bw: number,
  bh: number,
  r: number,
  g: number,
  b: number,
): Uint8Array {
  const out = new Uint8Array(base);
  for (let y = y0; y < Math.min(H, y0 + bh); y++) {
    for (let x = x0; x < Math.min(W, x0 + bw); x++) {
      const idx = (y * W + x) * 3;
      out[idx] = r;
      out[idx + 1] = g;
      out[idx + 2] = b;
    }
  }
  return out;
}

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const tempDirs: string[] = [];
function mkTmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-join-profile-'));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('join-profile pure frame analysis', () => {
  it('identifies a clean hard cut and a soft crossfade while ignoring localized in-shot motion', () => {
    const sceneA = solidFrame(16, 36, 92);
    const sceneB = solidFrame(230, 170, 32);
    const sceneC = solidFrame(24, 156, 108);

    const frames: Uint8Array[] = [];
    // 0..29: Scene A with a small moving white box (in-shot motion burst)
    for (let i = 0; i < 30; i++) {
      const x = i >= 8 && i <= 20 ? 4 + (i - 8) : i < 8 ? 4 : 16;
      frames.push(withBox(sceneA, x, 6, 4, 4, 250, 250, 250));
    }
    // 30..59: Hard cut at frame 30 to Scene B
    for (let i = 0; i < 30; i++) frames.push(sceneB);
    // 60..74: Soft crossfade (15 frames = 500ms at 30fps) from Scene B to Scene C
    for (let i = 1; i <= 15; i++) frames.push(blendFrames(sceneB, sceneC, i / 16));
    // 75..99: Scene C static
    for (let i = 0; i < 25; i++) frames.push(sceneC);

    const report = analyzeJoinProfileFrames(frames, { fps: 30 });
    expect(report.summary.totalFrames).toBe(100);
    expect(report.summary.hardCutCount).toBe(1);
    expect(report.summary.softJoinCount).toBe(1);
    expect(report.summary.inShotMotionBursts).toBeGreaterThanOrEqual(1);

    const hard = report.joins.find((j) => j.kind === 'hard_cut')!;
    expect(hard.startFrame).toBe(30);
    expect(hard.durationMs).toBe(0);
    expect(hard.deltaBeforeAfter).toBeGreaterThan(0.35);

    const soft = report.joins.find((j) => j.kind === 'soft_join')!;
    expect(soft.startFrame).toBeGreaterThanOrEqual(59);
    expect(soft.endFrame).toBeLessThanOrEqual(76);
    expect(soft.durationMs).toBeGreaterThanOrEqual(450);
    expect(soft.durationMs).toBeLessThanOrEqual(600);
    expect(soft.deltaBeforeAfter).toBeGreaterThan(0.35);
  });

  it('rejects a single-frame flash and merges fade-through-black into one soft join', () => {
    const sceneA = solidFrame(30, 50, 120);
    const black = solidFrame(0, 0, 0);
    const white = solidFrame(255, 255, 255);
    const sceneB = solidFrame(220, 90, 40);

    const frames: Uint8Array[] = [];
    for (let i = 0; i < 15; i++) frames.push(sceneA);
    frames.push(white); // 1-frame white flash at frame 15
    for (let i = 0; i < 15; i++) frames.push(sceneA);
    // Fade to black (6f) + 2 black hold frames + fade up to Scene B (6f)
    for (let i = 1; i <= 6; i++) frames.push(blendFrames(sceneA, black, i / 6));
    frames.push(black, black);
    for (let i = 1; i <= 6; i++) frames.push(blendFrames(black, sceneB, i / 6));
    for (let i = 0; i < 15; i++) frames.push(sceneB);

    const report = analyzeJoinProfileFrames(frames, { fps: 30 });
    expect(report.summary.hardCutCount).toBe(0);
    expect(report.summary.softJoinCount).toBe(1);
    expect(report.joins[0]!.kind).toBe('soft_join');
    expect(report.joins[0]!.deltaBeforeAfter).toBeGreaterThan(0.25);
  });

  it('merges consecutive high-delta ramp frames into a single soft_join rather than multiple hard cuts', () => {
    const levels = [0, 0, 64, 128, 192, 255, 255, 255, 255, 255];
    const frames = levels.map((v) => solidFrame(v, v, v));
    const report = analyzeJoinProfileFrames(frames, { fps: 30 });
    expect(report.summary.hardCutCount).toBe(0);
    expect(report.summary.softJoinCount).toBe(1);
    expect(report.joins[0]!.startFrame).toBe(2);
    expect(report.joins[0]!.endFrame).toBe(5);
  });

  it('detects a soft crossfade even after >3s of uninterrupted localized in-shot motion', () => {
    const sceneA = solidFrame(16, 36, 92);
    const sceneB = solidFrame(220, 180, 40);
    const frames: Uint8Array[] = [];
    // 105 frames (>3.5s at 30fps) of uninterrupted 20-pixel localized oscillation
    for (let i = 0; i < 105; i++) {
      const bright = i % 2 === 0 ? 255 : 10;
      frames.push(withBox(sceneA, 2, 2, 5, 4, bright, bright, bright));
    }
    // Followed immediately (no quiet gap) by a 16-frame crossfade to Scene B
    for (let i = 1; i <= 16; i++) {
      const base = blendFrames(sceneA, sceneB, i / 16);
      const bright = (105 + i) % 2 === 0 ? 255 : 10;
      frames.push(withBox(base, 2, 2, 5, 4, bright, bright, bright));
    }
    // Continued localized motion in Scene B
    for (let i = 0; i < 15; i++) {
      const bright = i % 2 === 0 ? 255 : 10;
      frames.push(withBox(sceneB, 2, 2, 5, 4, bright, bright, bright));
    }

    const report = analyzeJoinProfileFrames(frames, { fps: 30 });
    expect(report.summary.hardCutCount).toBe(0);
    expect(report.summary.softJoinCount).toBe(1);
    expect(report.joins[0]!.startFrame).toBeGreaterThanOrEqual(103);
    expect(report.joins[0]!.endFrame).toBeLessThanOrEqual(123);
    expect(report.joins[0]!.deltaBeforeAfter).toBeGreaterThan(0.35);
  });
});

describe('join-profile real FFmpeg integration', () => {
  it.skipIf(!hasFfmpeg())('detects hard cut + crossfade + ignores in-shot motion in synthesized MP4', async () => {
    const dir = mkTmp();
    const mp4 = path.join(dir, 'sample.mp4');
    // Scene 1 (0..1.5s): deep navy with moving small box (in-shot motion)
    // Hard cut at 1.5s -> Scene 2 (1.5..3.0s): bright gold
    // Crossfade (0.5s at 2.5..3.0s of combined stream -> actually xfade between s2 and s3): emerald green
    const filter = [
      'color=c=#102050:s=320x180:r=30:d=1.5[bg1]',
      'color=c=white:s=36x36:r=30:d=1.5[box1]',
      "[bg1][box1]overlay=x='20+t*90':y=65:shortest=1[s1]",
      'color=c=#f0b020:s=320x180:r=30:d=1.5[s2]',
      'color=c=#188858:s=320x180:r=30:d=1.5[s3]',
      '[s2][s3]xfade=transition=fade:duration=0.5:offset=1.0[s23]',
      '[s1][s23]concat=n=2:v=1:a=0,format=yuv420p[v]',
    ].join(';');

    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-filter_complex',
        filter,
        '-map',
        '[v]',
        '-c:v',
        'libx264',
        '-crf',
        '18',
        mp4,
      ],
      { stdio: 'pipe' },
    );

    const outJson = path.join(dir, 'join-profile.json');
    const report = await analyzeJoinProfile(mp4, {
      toolchain: newToolchain(process.env as Record<string, string>),
      outPath: outJson,
    });

    expect(report.summary.width).toBe(32);
    expect(report.summary.height).toBe(18);
    expect(report.summary.hardCutCount).toBe(1);
    expect(report.summary.softJoinCount).toBe(1);
    const hard = report.joins.find((j) => j.kind === 'hard_cut')!;
    const soft = report.joins.find((j) => j.kind === 'soft_join')!;
    expect(hard.startSec).toBeGreaterThanOrEqual(1.4);
    expect(hard.startSec).toBeLessThanOrEqual(1.65);
    expect(soft.startSec).toBeGreaterThanOrEqual(2.35);
    expect(soft.endSec).toBeLessThanOrEqual(3.2);
    expect(soft.durationMs).toBeGreaterThanOrEqual(350);
    expect(report.video_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(fs.existsSync(outJson)).toBe(true);

    const copyPath = path.join(dir, 'nested', 'copy.json');
    writeJoinProfileReportJSON(report, copyPath);
    expect(JSON.parse(fs.readFileSync(copyPath, 'utf8')).summary.totalJoins).toBe(2);
  });
});

describe('compareJoinsAgainstSegments transition contract verification', () => {
  const mkJoin = (index: number, startFrame: number, endFrame: number, kind: 'hard_cut' | 'soft_join'): JoinEvent => ({
    index,
    startFrame,
    endFrame,
    startSec: startFrame / 30,
    endSec: (endFrame + 1) / 30,
    durationMs: kind === 'hard_cut' ? 0 : Math.round(((endFrame - startFrame + 1) / 30) * 1000),
    kind,
    peakAdjDelta: kind === 'hard_cut' ? 0.45 : 0.08,
    deltaBeforeAfter: 0.45,
    changedCellRatio: 0.9,
  });

  it('classifies built-in and custom transition motion_effects accurately while excluding explicit cuts', () => {
    for (const yes of [
      '017',
      'motion-prompt:017',
      'motion-prompt:043',
      'motion-prompt:137',
      'station:iris-wipe',
      'station:water-ripple',
      'station:pixelize',
    ]) {
      expect(isTransitionMotionEffect(yes), yes).toBe(true);
    }
    for (const no of [
      '005',
      'motion-prompt:005',
      'motion-prompt:041',
      'motion-prompt:042',
      'motion-prompt:046',
      'station:match-cut',
      '',
    ]) {
      expect(isTransitionMotionEffect(no), no).toBe(false);
    }
  });

  it('flags unexpected hard_cut on pan/flood/push_in/sweep/transition-effect boundaries and passes soft_join or seamless joins', () => {
    const segments = [
      { id: 'scene-001', frames: 30 },
      { id: 'scene-002', frames: 30, enterDevice: 'pan' },
      { id: 'scene-003', frames: 30, enterDevice: 'flood', enterStyleShift: 'sweep' },
      { id: 'scene-004', frames: 30, enterDevice: 'push_in' },
      { id: 'scene-005', frames: 30, motionEffects: ['motion-prompt:017'] },
      { id: 'scene-006', frames: 30, enterDevice: 'match', enterStyleShift: 'match_cut' },
      { id: 'scene-007', frames: 30 },
    ];
    const joins: JoinEvent[] = [
      mkJoin(1, 30, 30, 'hard_cut'), // scene-001 -> scene-002 (pan): mismatch!
      mkJoin(2, 56, 66, 'soft_join'), // scene-002 -> scene-003 (flood + sweep): matched
      // boundary 90 (scene-003 -> scene-004 push_in): seamless (none) -> matched
      mkJoin(3, 120, 120, 'hard_cut'), // scene-004 -> scene-005 (motion-prompt:017): mismatch!
      mkJoin(4, 150, 150, 'hard_cut'), // scene-005 -> scene-006 (match + match_cut): allowed -> matched
      mkJoin(5, 180, 180, 'hard_cut'), // scene-006 -> scene-007 (undeclared): allowed -> matched
      mkJoin(6, 200, 200, 'hard_cut'), // unmatched extra cut
    ];

    const cmp = compareJoinsAgainstSegments(joins, segments, { fps: 30 });
    expect(cmp.ok).toBe(false);
    expect(cmp.totalBoundaries).toBe(6);
    expect(cmp.declaredBoundaries).toBe(5);
    expect(cmp.mismatchCount).toBe(2);
    expect(cmp.matchedCount).toBe(4);
    expect(cmp.mismatches.map((m) => `${m.from}->${m.to}`)).toEqual(['scene-001->scene-002', 'scene-004->scene-005']);
    expect(cmp.mismatches[0]!.reason).toContain('device=pan');
    expect(cmp.mismatches[1]!.reason).toContain('motion-prompt:017');
    expect(cmp.boundaries[1]!.detectedKind).toBe('soft_join');
    expect(cmp.boundaries[2]!.detectedKind).toBe('none');
    expect(cmp.boundaries[2]!.verdict).toBe('matched');
    expect(cmp.unmatchedJoins).toHaveLength(1);
    expect(cmp.unmatchedJoins[0]!.startFrame).toBe(200);
  });

  it('returns ok=true when all declared non-hard-cut boundaries resolve as soft_join or seamless', () => {
    const segments = [
      { id: 's1', frames: 45 },
      { id: 's2', frames: 45, enterDevice: 'flood', motionEffects: ['motion-prompt:043'] },
      { id: 's3', frames: 45 },
    ];
    const joins: JoinEvent[] = [mkJoin(1, 41, 50, 'soft_join'), mkJoin(2, 90, 90, 'hard_cut')];
    const cmp = compareJoinsAgainstSegments(joins, segments, { fps: 30 });
    expect(cmp.ok).toBe(true);
    expect(cmp.mismatchCount).toBe(0);
    expect(cmp.boundaries[0]!.declaredTransitionEffects).toEqual(['motion-prompt:043']);
    expect(cmp.boundaries[0]!.verdict).toBe('matched');
    expect(cmp.boundaries[1]!.verdict).toBe('matched');
    expect(cmp.advisories).toEqual([]);
  });

  it('emits non-blocking restraint advisories for >3 whip-pan transitions or cheesy full-frame presets without a stylized theme note', () => {
    for (const cheesy of [
      'motion-prompt:138',
      'motion-prompt:139',
      'motion-prompt:140',
      'motion-prompt:141',
      'station:water-ripple',
      'station:card-flip',
    ]) {
      expect(isCheesyPresetTransitionEffect(cheesy), cheesy).toBe(true);
    }
    for (const cinema of ['motion-prompt:017', 'motion-prompt:020', 'motion-prompt:043', 'station:occlusion-pass']) {
      expect(isCheesyPresetTransitionEffect(cinema), cinema).toBe(false);
    }

    const segments = [
      { id: 's1', frames: 30 },
      { id: 's2', frames: 30, enterDevice: 'pan' },
      { id: 's3', frames: 30, motionEffects: ['motion-prompt:043'] },
      { id: 's4', frames: 30, enterDevice: 'pan' },
      { id: 's5', frames: 30, enterDevice: 'pan', motionEffects: ['motion-prompt:139', 'station:water-ripple'] },
    ];
    // 全部软过渡（不产生 mismatch），仅触发非阻断克制性建议。
    const joins: JoinEvent[] = [
      mkJoin(1, 26, 34, 'soft_join'),
      mkJoin(2, 56, 64, 'soft_join'),
      mkJoin(3, 86, 94, 'soft_join'),
      mkJoin(4, 116, 124, 'soft_join'),
    ];
    const cmp = compareJoinsAgainstSegments(joins, segments, { fps: 30 });
    expect(cmp.ok).toBe(true);
    expect(cmp.mismatchCount).toBe(0);
    expect(cmp.advisories.map((a) => a.code)).toEqual(['excessive_whip_pan', 'cheesy_preset_transition']);
    expect(cmp.advisories[0]!.scenes).toEqual(['s2', 's3', 's4', 's5']);
    expect(cmp.advisories[1]!.effects).toEqual(['motion-prompt:139', 'station:water-ripple']);

    // 显式标注 stylizedThemeNote 或全片 stylizedTheme=true 时豁免整屏预设建议。
    const themed = compareJoinsAgainstSegments(
      joins,
      segments.map((s) => (s.id === 's5' ? { ...s, stylizedThemeNote: '复古电视综艺风格专题' } : s)),
      { fps: 30 },
    );
    expect(themed.advisories.map((a) => a.code)).toEqual(['excessive_whip_pan']);
    const globalThemed = compareJoinsAgainstSegments(joins, segments, { fps: 30, stylizedTheme: true });
    expect(globalThemed.advisories.map((a) => a.code)).toEqual(['excessive_whip_pan']);

    // 仅声明 station:water-ripple（无 timing.enter）且实测 hard_cut 时，应同时标记 mismatch 与 preset advisory。
    const rippleHard = compareJoinsAgainstSegments(
      [mkJoin(1, 30, 30, 'hard_cut')],
      [
        { id: 'r1', frames: 30 },
        { id: 'r2', frames: 30, motionEffects: ['station:water-ripple'] },
      ],
      { fps: 30 },
    );
    expect(rippleHard.ok).toBe(false);
    expect(rippleHard.mismatchCount).toBe(1);
    expect(rippleHard.advisories.map((a) => a.code)).toEqual(['cheesy_preset_transition']);
  });
});
