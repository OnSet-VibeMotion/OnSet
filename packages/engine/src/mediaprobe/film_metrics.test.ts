import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeFilmFrames,
  measureSeamMotionContinuity,
  readFilmMetricsForVideo,
  runFilmMetrics,
  writeFilmMetricsReportJSON,
} from './film_metrics';
import { run as runFfmpeg } from './run';
import { hasFfmpeg, sample, tempDir, toolchain } from './testutil';

function makeSolidFrame(w: number, h: number, luma: number): Uint8Array {
  return new Uint8Array(w * h).fill(luma);
}

function makeMovingBarFrame(w: number, h: number, barX: number, bg = 40, fg = 210): Uint8Array {
  const buf = new Uint8Array(w * h).fill(bg);
  const bw = Math.max(4, Math.floor(w * 0.12));
  for (let y = 0; y < h; y++) {
    for (let x = barX; x < Math.min(w, barX + bw); x++) {
      if (x >= 0) buf[y * w + x] = fg;
    }
  }
  return buf;
}

function makeVignetteFrame(w: number, h: number, cornerLuma: number, centerLuma: number): Uint8Array {
  const buf = new Uint8Array(w * h).fill(cornerLuma);
  const x0 = Math.floor(w * 0.25);
  const x1 = Math.ceil(w * 0.75);
  const y0 = Math.floor(h * 0.25);
  const y1 = Math.ceil(h * 0.75);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      buf[y * w + x] = centerLuma;
    }
  }
  return buf;
}

function makeCenterFocusedFrame(w: number, h: number): Uint8Array {
  const buf = new Uint8Array(w * h).fill(30);
  const x0 = Math.floor(w * 0.36);
  const x1 = Math.ceil(w * 0.64);
  const y0 = Math.floor(h * 0.36);
  const y1 = Math.ceil(h * 0.64);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      // 中心 30%×30% 内放置高频棋盘纹理，外围保持纯平
      buf[y * w + x] = (x + y) % 2 === 0 ? 220 : 20;
    }
  }
  return buf;
}

describe('film_metrics pure-Node frame analyzer', () => {
  it('computes held-frame ratio and distinguishes deliberate attention_hold ranges and hook', () => {
    const w = 40;
    const h = 30;
    // 11 帧（10 次相邻转移）：0..4 运动（4 次运动转移），4..10 静止（6 次静止转移）
    const frames: Uint8Array[] = [
      makeMovingBarFrame(w, h, 2),
      makeMovingBarFrame(w, h, 8),
      makeMovingBarFrame(w, h, 14),
      makeMovingBarFrame(w, h, 20),
      makeMovingBarFrame(w, h, 26),
      makeMovingBarFrame(w, h, 26),
      makeMovingBarFrame(w, h, 26),
      makeMovingBarFrame(w, h, 26),
      makeMovingBarFrame(w, h, 26),
      makeMovingBarFrame(w, h, 26),
      makeMovingBarFrame(w, h, 26),
    ];

    const plain = analyzeFilmFrames(frames, w, h, { fps: 30 });
    expect(plain.summary.held_frames).toBe(6);
    expect(plain.summary.held_frame_ratio).toBeCloseTo(0.6, 3);
    expect(plain.summary.unintentional_held_ratio).toBeCloseTo(0.6, 3);
    expect(plain.summary.intentional_hold_frames).toBe(0);

    // 标注 [5, 10] 为 attention_hold 后，非刻意静止占比降为 0
    const annotated = analyzeFilmFrames(frames, w, h, {
      fps: 30,
      attentionHolds: [{ start_frame: 5, end_frame: 10, reason: 'title hold' }],
    });
    expect(annotated.summary.held_frames).toBe(6);
    expect(annotated.summary.intentional_hold_frames).toBe(6);
    expect(annotated.summary.unintentional_held_ratio).toBe(0);
    expect(annotated.held_segments).toEqual([{ start_frame: 5, end_frame: 10, frames: 6, attention_hold: true }]);

    // 编程回调钩子同样生效
    const hooked = analyzeFilmFrames(frames, w, h, {
      fps: 30,
      isAttentionHold: (frame) => frame >= 8,
    });
    expect(hooked.summary.intentional_hold_frames).toBe(3);
    expect(hooked.summary.unintentional_held_ratio).toBeCloseTo(0.3, 3);
  });

  it('measures flash, blackout, vignette, edge density, Laplacian variance, and center focus accurately', () => {
    const w = 60;
    const h = 40;
    const frames = [
      makeSolidFrame(w, h, 2), // blackout (<8)
      makeSolidFrame(w, h, 248), // flash (>230)
      makeVignetteFrame(w, h, 50, 200), // vignette = 0.25
      makeCenterFocusedFrame(w, h), // sharp center focus
    ];
    const report = analyzeFilmFrames(frames, w, h, { fps: 30 });
    expect(report.summary.blackout_frames).toBe(1);
    expect(report.summary.blackout_ratio).toBeCloseTo(0.25, 3);
    expect(report.summary.flash_frames).toBe(1);
    expect(report.summary.flash_ratio).toBeCloseTo(0.25, 3);

    const vigOnly = analyzeFilmFrames([makeVignetteFrame(w, h, 50, 200)], w, h);
    expect(vigOnly.summary.vignette_ratio).toBeCloseTo(0.25, 2);

    const flat = analyzeFilmFrames([makeSolidFrame(w, h, 128)], w, h);
    expect(flat.summary.vignette_ratio).toBeCloseTo(1.0, 3);
    expect(flat.summary.edge_density).toBe(0);
    expect(flat.summary.laplacian_variance).toBe(0);
    expect(flat.summary.center_focus_ratio).toBe(0);

    const centered = analyzeFilmFrames([makeCenterFocusedFrame(w, h)], w, h);
    expect(centered.summary.edge_density).toBeGreaterThan(0.05);
    expect(centered.summary.laplacian_variance).toBeGreaterThan(1000);
    expect(centered.summary.center_focus_ratio).toBeGreaterThan(3.0);
  });

  it('measures cut-boundary motion continuity (2 frames before vs 2 frames after cut)', () => {
    const w = 48;
    const h = 32;
    // 切点在帧 5：前 5 帧持续高速运动，切点后 5 帧完全冻结 → 应判定为 abrupt 断裂
    const abruptFrames = [
      makeMovingBarFrame(w, h, 0),
      makeMovingBarFrame(w, h, 8),
      makeMovingBarFrame(w, h, 16),
      makeMovingBarFrame(w, h, 24),
      makeMovingBarFrame(w, h, 32),
      makeSolidFrame(w, h, 120),
      makeSolidFrame(w, h, 120),
      makeSolidFrame(w, h, 120),
      makeSolidFrame(w, h, 120),
      makeSolidFrame(w, h, 120),
    ];
    const abruptReport = analyzeFilmFrames(abruptFrames, w, h, {
      fps: 30,
      cuts: [{ frame: 5, from: 's1', to: 's2' }],
    });
    expect(abruptReport.cut_continuity).toHaveLength(1);
    const c = abruptReport.cut_continuity[0]!;
    expect(c.motion_before).toBeGreaterThan(10);
    expect(c.motion_after).toBe(0);
    expect(c.continuity_ratio).toBe(0);
    expect(c.abrupt).toBe(true);
    expect(abruptReport.summary.abrupt_cut_count).toBe(1);

    // 切点前后运动速率一致 → continuity_ratio 接近 1 且 abrupt=false
    const smoothFrames = Array.from({ length: 10 }, (_, i) => makeMovingBarFrame(w, h, (i * 4) % 36));
    const smoothReport = analyzeFilmFrames(smoothFrames, w, h, {
      fps: 30,
      cuts: [{ frame: 5, from: 's1', to: 's2' }],
    });
    expect(smoothReport.cut_continuity[0]!.continuity_ratio).toBeGreaterThan(0.9);
    expect(smoothReport.cut_continuity[0]!.abrupt).toBe(false);
  });
});

describe.skipIf(!hasFfmpeg)('film_metrics FFmpeg single-pass streaming integration', () => {
  it('detects frozen, blackout, flash, and cut discontinuity on synthetic FFmpeg clips', async () => {
    const tc = toolchain();
    const dir = tempDir();

    // 1) 静止灰屏片段
    const frozenClip = sample('color=c=0x808080:s=160x120:r=30:d=1');
    const frozenOut = path.join(dir, 'frozen-metrics.json');
    const frozenReport = await runFilmMetrics(tc, { video: frozenClip, outPath: frozenOut });
    expect(frozenReport.total_frames).toBe(30);
    expect(frozenReport.summary.held_frame_ratio).toBeGreaterThan(0.95);
    expect(frozenReport.summary.blackout_ratio).toBe(0);
    expect(frozenReport.summary.flash_ratio).toBe(0);
    expect(frozenReport.summary.vignette_ratio).toBeCloseTo(1.0, 2);
    expect(fs.existsSync(frozenOut)).toBe(true);

    // SHA-256 新鲜度校验：同文件匹配、不同文件标 stale
    const fresh = readFilmMetricsForVideo(frozenOut, frozenClip);
    expect(fresh.stale).toBe(false);
    expect(fresh.summary?.total_frames).toBe(30);
    const otherClip = sample('color=c=black:s=160x120:r=30:d=0.5');
    const stale = readFilmMetricsForVideo(frozenOut, otherClip);
    expect(stale.stale).toBe(true);
    expect(stale.summary).toBeNull();

    // 2) 组合片段：0.5s 全黑 + 0.5s 全白闪光 + 1s 动态 testsrc + 0.5s 冻结（切点在第 60 帧）
    const composite = path.join(dir, 'composite.mp4');
    const ran = runFfmpeg(
      tc.ffmpegPath(),
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=160x120:r=30:d=0.5',
        '-f',
        'lavfi',
        '-i',
        'color=c=white:s=160x120:r=30:d=0.5',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x120:rate=30:duration=1',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x606060:s=160x120:r=30:d=0.5',
        '-filter_complex',
        '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]',
        '-map',
        '[v]',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        composite,
      ],
      tc.env,
    );
    expect(ran.error).toBeNull();

    const compReport = await runFilmMetrics(tc, {
      video: composite,
      cuts: [
        { frame: 15, from: 'black', to: 'flash' },
        { frame: 60, from: 'motion', to: 'freeze' },
      ],
    });
    expect(compReport.total_frames).toBe(75);
    expect(compReport.summary.blackout_frames).toBeGreaterThanOrEqual(14);
    expect(compReport.summary.flash_frames).toBeGreaterThanOrEqual(14);
    expect(compReport.summary.blackout_ratio).toBeGreaterThan(0.18);
    expect(compReport.summary.flash_ratio).toBeGreaterThan(0.18);
    expect(compReport.cut_continuity).toHaveLength(2);
    const motionToFreeze = compReport.cut_continuity[1]!;
    expect(motionToFreeze.motion_before).toBeGreaterThan(motionToFreeze.motion_after);

    // 3) measureSeamMotionContinuity 跨两镜直接测量
    const movingClip = sample('testsrc=size=160x120:rate=30:duration=1');
    const seamCont = measureSeamMotionContinuity(tc, movingClip, 30, frozenClip, 30);
    expect(seamCont).not.toBeNull();
    expect(seamCont!.motion_before).toBeGreaterThan(0);
    expect(seamCont!.motion_after).toBeLessThan(0.35);

    // 4) writeFilmMetricsReportJSON 原子写出合法 JSON
    const written = path.join(dir, 'written.json');
    writeFilmMetricsReportJSON(compReport, written);
    expect(JSON.parse(fs.readFileSync(written, 'utf8')).total_frames).toBe(75);
  });
});
