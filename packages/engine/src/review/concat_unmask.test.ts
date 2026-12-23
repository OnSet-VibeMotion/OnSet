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

  it('matches concat.json via verified mux lineage and rejects unlinked/re-concatenated masters', () => {
    const dir = mkTmp();
    const prodDir = path.join(dir, 'production');
    const audioDir = path.join(prodDir, 'audio');
    fs.mkdirSync(audioDir, { recursive: true });
    const silentMaster = path.join(prodDir, 'silent-master.mp4');
    const candidate = path.join(audioDir, 'candidate.mp4');
    fs.writeFileSync(silentMaster, 'silent-master-v1');
    fs.writeFileSync(candidate, 'muxed-candidate-with-audio-v1');

    const masterSha = hashVideoSha256Sync(silentMaster)!;
    const candSha = hashVideoSha256Sync(candidate)!;
    const concatJson = path.join(prodDir, 'concat.json');
    const machineQc = path.join(audioDir, 'machine-qc.json');
    writeConcatReceiptJSON(makeReceipt({ out: silentMaster, video_sha256: masterSha }), concatJson);

    // 缺少混音血缘凭证时，不能仅凭同名母版或帧数承接回执
    const unlinked = run(new FakeProber(makeMedia(2, true), 60, new Map([[1, 0.2]])), {
      video: candidate,
      fps: 30,
      segments: [
        { id: 's1', frames: 30 },
        { id: 's2', frames: 30, handoff: 'pan' },
      ],
      concatReceiptPath: concatJson,
      lineagePaths: [machineQc],
    });
    expect(unlinked.ok).toBe(true);
    expect(unlinked.seam_degraded_count).toBeUndefined();
    expect(unlinked.hints.some((h) => h.includes('SHA-256 不一致'))).toBe(true);

    // 写入密码学血缘（source_video_sha256 + output_video_sha256）后准确匹配并揭露断层
    fs.writeFileSync(
      machineQc,
      JSON.stringify({ ok: true, source_video_sha256: masterSha, output_video_sha256: candSha }),
    );
    const report = run(new FakeProber(makeMedia(2, true), 60, new Map([[1, 0.2]])), {
      video: candidate,
      fps: 30,
      segments: [
        { id: 's1', frames: 30 },
        { id: 's2', frames: 30, handoff: 'pan' },
      ],
      concatReceiptPath: concatJson,
      lineagePaths: [machineQc],
    });
    expect(report.ok).toBe(false);
    expect(report.seam_degraded_count).toBe(1);
    expect(report.cuts[0]?.raw_difference).toBe(68);

    // 重拼新母版但未重新混音旧 candidate：新 concat.json 的 video_sha256 与血缘 source_video_sha256 不符，判 stale
    fs.writeFileSync(silentMaster, 'silent-master-v2-reconcatenated');
    const masterShaV2 = hashVideoSha256Sync(silentMaster)!;
    writeConcatReceiptJSON(
      makeReceipt({ out: silentMaster, video_sha256: masterShaV2, smoothed: [], degraded: false }),
      concatJson,
    );
    const staleReport = run(new FakeProber(makeMedia(2, true), 60, new Map([[1, 0.2]])), {
      video: candidate,
      fps: 30,
      segments: [
        { id: 's1', frames: 30 },
        { id: 's2', frames: 30, handoff: 'pan' },
      ],
      concatReceiptPath: concatJson,
      lineagePaths: [machineQc],
    });
    expect(staleReport.seam_degraded_count).toBeUndefined();
    expect(staleReport.hints.some((h) => h.includes('SHA-256 不一致'))).toBe(true);
  });

  it('skips stale auto-candidate concat.json and falls through to valid later candidate', () => {
    const dir = mkTmp();
    const prodDir = path.join(dir, 'production');
    const audioDir = path.join(prodDir, 'audio');
    fs.mkdirSync(audioDir, { recursive: true });
    const silentMaster = path.join(prodDir, 'silent-master.mp4');
    const candidate = path.join(audioDir, 'candidate.mp4');
    fs.writeFileSync(silentMaster, 'master-current');
    fs.writeFileSync(candidate, 'candidate-current');
    const masterSha = hashVideoSha256Sync(silentMaster)!;
    const candSha = hashVideoSha256Sync(candidate)!;

    // 邻接目录遗留旧 concat.json，项目 production/ 下有有效 concat.json
    const staleAdjacent = path.join(audioDir, 'concat.json');
    writeConcatReceiptJSON(makeReceipt({ out: silentMaster, video_sha256: 'deadbeef'.repeat(8) }), staleAdjacent);
    const validProject = path.join(prodDir, 'concat.json');
    writeConcatReceiptJSON(makeReceipt({ out: silentMaster, video_sha256: masterSha }), validProject);
    const machineQc = path.join(audioDir, 'machine-qc.json');
    fs.writeFileSync(
      machineQc,
      JSON.stringify({ ok: true, source_video_sha256: masterSha, output_video_sha256: candSha }),
    );

    const report = run(new FakeProber(makeMedia(2, true), 60, new Map([[1, 0.1]])), {
      video: candidate,
      fps: 30,
      segments: [
        { id: 's1', frames: 30 },
        { id: 's2', frames: 30, handoff: 'pan' },
      ],
      concatReceiptCandidates: [staleAdjacent, validProject],
      lineagePaths: [machineQc],
    });
    expect(report.ok).toBe(false);
    expect(report.seam_degraded_count).toBe(1);
    expect(report.cuts[0]?.raw_difference).toBe(68);
  });

  it('refuses cinema-bridge exemption on mismatched cut_frame or changed handoff device, and preserves seams_failed_count', () => {
    const dir = mkTmp();
    const video = path.join(dir, 'silent-master.mp4');
    fs.writeFileSync(video, 'cinema-bridge-master');
    const sha = hashVideoSha256Sync(video)!;
    writeConcatReceiptJSON(
      makeReceipt({
        out: video,
        video_sha256: sha,
        seams_checked: true,
        degraded: false,
        degraded_ratio: 0,
        unverified_handoffs: [{ from: 's1', to: 's2', device: 'pan', reason: 'seams_failed', raw_difference: 64 }],
        smoothed: [
          {
            from: 's1',
            to: 's2',
            cut_frame: 30,
            device: 'pan',
            raw_difference: 64,
            difference: 64,
            fallback_mode: 'cinema_whip_pan',
            transition_engine: 'ffmpeg_moving_bridge',
            transition_primitive: 'whip_pan',
            cinema_compliant: true,
            degraded: false,
          },
        ],
      }),
      path.join(dir, 'concat.json'),
    );

    // 1) Shifted cut_frame (15 vs recorded 30): MUST NOT exempt measured break at frame 15!
    const shifted = run(new FakeProber(makeMedia(2, false), 60, new Map([[0.5, 62]])), {
      video,
      fps: 30,
      silent: true,
      segments: [
        { id: 's1', frames: 15 },
        { id: 's2', frames: 45, handoff: 'pan' },
      ],
    });
    expect(shifted.ok).toBe(false);
    expect(shifted.seams_failed_count).toBe(1);
    expect(handoffBroken(shifted.cuts[0]!)).toBe(true);

    // 2) Changed handoff device (match vs recorded pan): MUST NOT exempt measured break!
    const changedDevice = run(new FakeProber(makeMedia(2, false), 60, new Map([[1, 62]])), {
      video,
      fps: 30,
      silent: true,
      segments: [
        { id: 's1', frames: 30 },
        { id: 's2', frames: 30, handoff: 'match' },
      ],
    });
    expect(changedDevice.ok).toBe(false);
    expect(changedDevice.seams_failed_count).toBe(1);
    expect(handoffBroken(changedDevice.cuts[0]!)).toBe(true);

    // 3) Matching cut_frame=30 & device=pan: cinema bridge exempts high-velocity midpoint diff, while preserving seams_failed_count!
    const matched = run(new FakeProber(makeMedia(2, false), 60, new Map([[1, 62]])), {
      video,
      fps: 30,
      silent: true,
      segments: [
        { id: 's1', frames: 30 },
        { id: 's2', frames: 30, handoff: 'pan' },
      ],
    });
    expect(matched.ok).toBe(true);
    expect(matched.seams_failed_count).toBe(1);
    expect(handoffBroken(matched.cuts[0]!)).toBe(false);
  });
});
