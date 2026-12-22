import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type ConcatReceipt, ConcatReceiptSchemaVersion, hashVideoSha256Sync, writeConcatReceiptJSON } from '../concat';
import { audioStream, type FrameStats, type Media, type ProgramLoudness, videoStream } from '../mediaprobe';
import { handoffBroken, type Prober, reportToJSON, run, type Segment } from './review';

const tempDirs: string[] = [];

function mkTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-review-unmask-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

class FakeProber implements Prober {
  constructor(
    readonly media: Media,
    readonly frames: number,
    readonly difference = new Map<number, number>(),
  ) {}
  probe(): Media {
    return this.media;
  }
  countFrames(): number {
    return this.frames;
  }
  frameStats(_file: string, at: number): FrameStats {
    return { at_seconds: at, mean: 100, stddev: 40 };
  }
  frameDifference(_file: string, _a: number, b: number): number {
    return this.difference.get(b) ?? 0;
  }
  measureProgramLoudness(): ProgramLoudness {
    return { integrated_lufs: -16, true_peak_dbtp: -2, range_lu: 4 };
  }
  contactSheet(): void {}
}

function makeMedia(videoSec: number, withAudio: boolean): Media {
  return {
    path: '',
    duration_seconds: videoSec,
    video: videoStream({ duration_seconds: videoSec, fps_num: 30, fps_den: 1 }),
    audio: withAudio ? audioStream({ duration_seconds: videoSec }) : null,
  };
}

function makeReceipt(overrides: Partial<ConcatReceipt>): ConcatReceipt {
  return {
    schema: ConcatReceiptSchemaVersion,
    schema_version: ConcatReceiptSchemaVersion,
    recorded_at: '2026-12-23T00:00:00.000Z',
    out: 'production/silent-master.mp4',
    video_sha256: '',
    scenes: 2,
    duration_seconds: 2,
    declared_handoffs: 1,
    seams_checked: false,
    unverified_handoffs: [{ from: 's1', to: 's2', device: 'pan', reason: 'seams_skipped', raw_difference: 68 }],
    smoothed: [
      {
        from: 's1',
        to: 's2',
        device: 'pan',
        raw_difference: 68,
        difference: 68,
        fallback_mode: 'static_crossfade',
        degraded: true,
      },
    ],
    warnings: ['降级告警'],
    degraded: true,
    degraded_ratio: 1,
    ok: true,
    ...overrides,
  };
}

describe('review concat.json unmasking', () => {
  it('unmasks smoothSeams-hidden broken handoff even when rendered cut diff is ~0', () => {
    const dir = mkTmp();
    const video = path.join(dir, 'silent-master.mp4');
    fs.writeFileSync(video, 'fake-silent-master-bytes');
    const sha = hashVideoSha256Sync(video)!;
    writeConcatReceiptJSON(makeReceipt({ out: video, video_sha256: sha }), path.join(dir, 'concat.json'));

    const segs: Segment[] = [
      { id: 's1', frames: 30 },
      { id: 's2', frames: 30, handoff: 'pan', crossChapter: true },
    ];
    // smoothSeams 将成片切点差异压到 0.5（原本会误判绿灯通过）
    const report = run(new FakeProber(makeMedia(2, false), 60, new Map([[1, 0.5]])), {
      video,
      fps: 30,
      silent: true,
      segments: segs,
    });

    expect(report.ok).toBe(false);
    expect(report.seam_degraded_count).toBe(1);
    expect(report.seams_skipped_count).toBe(1);
    expect(report.cuts[0]).toMatchObject({
      from: 's1',
      to: 's2',
      difference: 0.5,
      raw_difference: 68,
      fallback_mode: 'static_crossfade',
      degraded: true,
    });
    expect(handoffBroken(report.cuts[0]!)).toBe(true);
    expect(
      report.problems.some(
        (p) => p.includes('s1 → s2 章节交界') && p.includes('68.0') && p.includes('static_crossfade'),
      ),
    ).toBe(true);
    expect(report.hints.some((h) => h.includes('被叠化掩盖'))).toBe(true);
    const json = reportToJSON(report) as Record<string, unknown>;
    expect(json.seam_degraded_count).toBe(1);
    expect(json.seams_skipped_count).toBe(1);
  });

  it('fails carry/match handoffs degraded to static_crossfade even when raw_difference is between 20 and 48', () => {
    const dir = mkTmp();
    const video = path.join(dir, 'silent-master.mp4');
    fs.writeFileSync(video, 'carry-master');
    const sha = hashVideoSha256Sync(video)!;
    writeConcatReceiptJSON(
      makeReceipt({
        out: video,
        video_sha256: sha,
        seams_checked: true,
        unverified_handoffs: [],
        smoothed: [
          {
            from: 's1',
            to: 's2',
            device: 'carry',
            raw_difference: 26,
            difference: 26,
            fallback_mode: 'static_crossfade',
            degraded: true,
          },
        ],
      }),
      path.join(dir, 'concat.json'),
    );

    const report = run(new FakeProber(makeMedia(2, false), 60, new Map([[1, 1.2]])), {
      video,
      fps: 30,
      silent: true,
      segments: [
        { id: 's1', frames: 30 },
        { id: 's2', frames: 30, handoff: 'carry' },
      ],
    });
    expect(report.ok).toBe(false);
    expect(handoffBroken(report.cuts[0]!)).toBe(true);
    expect(report.problems[0]).toContain('约定了 carry 交接');
  });

  it('keeps moderate non-carry degraded handoff as warning-only hint while recording metadata', () => {
    const dir = mkTmp();
    const video = path.join(dir, 'silent-master.mp4');
    fs.writeFileSync(video, 'settle-master');
    const sha = hashVideoSha256Sync(video)!;
    writeConcatReceiptJSON(
      makeReceipt({
        out: video,
        video_sha256: sha,
        seams_checked: true,
        unverified_handoffs: [],
        smoothed: [
          {
            from: 's1',
            to: 's2',
            device: 'settle',
            raw_difference: 24,
            difference: 24,
            fallback_mode: 'static_crossfade',
            degraded: true,
          },
        ],
      }),
      path.join(dir, 'concat.json'),
    );

    const report = run(new FakeProber(makeMedia(2, false), 60, new Map([[1, 1]])), {
      video,
      fps: 30,
      silent: true,
      segments: [
        { id: 's1', frames: 30 },
        { id: 's2', frames: 30, handoff: 'settle' },
      ],
    });
    expect(report.ok).toBe(true);
    expect(report.seam_degraded_count).toBe(1);
    expect(report.cuts[0]).toMatchObject({ raw_difference: 24, fallback_mode: 'static_crossfade', degraded: true });
    expect(report.hints.some((h) => h.includes('static_crossfade'))).toBe(true);
  });

  it('matches concat.json via silent-master lineage for muxed candidate.mp4 and ignores stale receipts', () => {
    const dir = mkTmp();
    const prodDir = path.join(dir, 'production');
    const audioDir = path.join(prodDir, 'audio');
    fs.mkdirSync(audioDir, { recursive: true });
    const silentMaster = path.join(prodDir, 'silent-master.mp4');
    const candidate = path.join(audioDir, 'candidate.mp4');
    fs.writeFileSync(silentMaster, 'silent-master-v1');
    fs.writeFileSync(candidate, 'muxed-candidate-with-audio-v1');

    const masterSha = hashVideoSha256Sync(silentMaster)!;
    const concatJson = path.join(prodDir, 'concat.json');
    writeConcatReceiptJSON(makeReceipt({ out: silentMaster, video_sha256: masterSha }), concatJson);

    const report = run(new FakeProber(makeMedia(2, true), 60, new Map([[1, 0.2]])), {
      video: candidate,
      fps: 30,
      segments: [
        { id: 's1', frames: 30 },
        { id: 's2', frames: 30, handoff: 'pan' },
      ],
      concatReceiptPath: concatJson,
      silentMasterPath: silentMaster,
      baseFrames: 60,
    });
    expect(report.ok).toBe(false);
    expect(report.seam_degraded_count).toBe(1);
    expect(report.cuts[0]?.raw_difference).toBe(68);

    // 静音母版变化后，旧 concat.json 应被判 stale 忽略，不误报
    fs.writeFileSync(silentMaster, 'silent-master-v2-reconcatenated');
    const staleReport = run(new FakeProber(makeMedia(2, true), 60, new Map([[1, 0.2]])), {
      video: candidate,
      fps: 30,
      segments: [
        { id: 's1', frames: 30 },
        { id: 's2', frames: 30, handoff: 'pan' },
      ],
      concatReceiptPath: concatJson,
      silentMasterPath: silentMaster,
      baseFrames: 60,
    });
    expect(staleReport.ok).toBe(true);
    expect(staleReport.seam_degraded_count).toBeUndefined();
    expect(staleReport.hints.some((h) => h.includes('SHA-256 不一致'))).toBe(true);
  });
});
