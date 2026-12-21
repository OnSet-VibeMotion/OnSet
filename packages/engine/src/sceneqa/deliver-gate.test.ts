import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DefaultQaReceiptFile,
  hashFileSha256Sync,
  recordDeliverReceipt,
  verifyDeliverGate,
  writeDeliverGateReportJSON,
} from './deliver-gate';

const tempDirs: string[] = [];

function mkTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-deliver-gate-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('deliver-gate SHA-256 evidence lock', () => {
  it('returns missing when video or QA evidence is absent', () => {
    const dir = mkTmp();
    const missingVideo = path.join(dir, 'final.mp4');
    const r1 = verifyDeliverGate({ videoPath: missingVideo, projectRoot: dir });
    expect(r1.ok).toBe(false);
    expect(r1.status).toBe('missing');

    fs.writeFileSync(missingVideo, 'fake-mp4-bytes-v1');
    const r2 = verifyDeliverGate({ videoPath: missingVideo, projectRoot: dir });
    expect(r2.ok).toBe(false);
    expect(r2.status).toBe('missing');
    expect(r2.video_sha256).toBe(hashFileSha256Sync(missingVideo));
  });

  it('locks SHA-256 on record and detects stale_hash after deliverable mutation', () => {
    const dir = mkTmp();
    const video = path.join(dir, 'final.mp4');
    fs.writeFileSync(video, 'render-output-v1');
    const shaV1 = hashFileSha256Sync(video);

    const reviewReport = path.join(dir, 'review.json');
    fs.writeFileSync(reviewReport, JSON.stringify({ ok: true, video_sha256: shaV1, problems: [] }));

    const now = Date.parse('2026-12-21T10:00:00.000Z');
    const { receipt, receiptPath } = recordDeliverReceipt({
      videoPath: video,
      projectRoot: dir,
      evidencePaths: [reviewReport],
      ttlHours: 24,
      now,
    });
    expect(receiptPath).toBe(path.join(dir, DefaultQaReceiptFile));
    expect(receipt.ok).toBe(true);
    expect(receipt.video_sha256).toBe(shaV1);

    const passed = verifyDeliverGate({
      videoPath: video,
      projectRoot: dir,
      verifyReferencedFiles: true,
      now: now + 3600 * 1000,
    });
    expect(passed.ok).toBe(true);
    expect(passed.status).toBe('passed');
    expect(passed.receipt_kind).toBe('receipt');
    expect(passed.evidence_checked).toBe(1);

    // Mutate final MP4 after receipt signing -> must fail with stale_hash
    fs.writeFileSync(video, 'render-output-v2-unverified');
    const stale = verifyDeliverGate({ videoPath: video, projectRoot: dir, now: now + 7200 * 1000 });
    expect(stale.ok).toBe(false);
    expect(stale.status).toBe('stale_hash');
    expect(stale.expected_sha256).toBe(shaV1);
    expect(stale.video_sha256).not.toBe(shaV1);
  });

  it('detects expired receipt and failed_floor blocking errors', () => {
    const dir = mkTmp();
    const video = path.join(dir, 'final.mp4');
    fs.writeFileSync(video, 'render-bytes');
    const badEvidence = path.join(dir, 'anti-slideshow.json');
    fs.writeFileSync(
      badEvidence,
      JSON.stringify({
        ok: false,
        violations: [{ code: 'anti_slideshow.card_deck_pattern', severity: 'fail', message: '单卡片占比过高' }],
      }),
    );

    const now = Date.parse('2026-12-21T00:00:00.000Z');
    const { receipt } = recordDeliverReceipt({
      videoPath: video,
      projectRoot: dir,
      evidencePaths: [badEvidence],
      ttlHours: 2,
      now,
    });
    expect(receipt.ok).toBe(false);

    const failed = verifyDeliverGate({ videoPath: video, projectRoot: dir, now: now + 1000 });
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe('failed_floor');

    // Clean receipt that expires after 2 hours
    const goodEv = path.join(dir, 'review.json');
    fs.writeFileSync(
      goodEv,
      JSON.stringify({
        ok: true,
        video_sha256: hashFileSha256Sync(video),
        recorded_at: new Date(now).toISOString(),
        problems: [],
      }),
    );
    recordDeliverReceipt({ videoPath: video, projectRoot: dir, evidencePaths: [goodEv], ttlHours: 2, now });
    const expired = verifyDeliverGate({ videoPath: video, projectRoot: dir, now: now + 3 * 3600 * 1000 });
    expect(expired.ok).toBe(false);
    expect(expired.status).toBe('expired');
  });

  it('rejects empty evidence, unknown JSON objects, unbound video review.json, invalid recorded_at, and re-recording expired review', () => {
    const dir = mkTmp();
    const video = path.join(dir, 'final.mp4');
    fs.writeFileSync(video, 'video-payload');
    const sha = hashFileSha256Sync(video);

    // 1. Empty evidence refused
    expect(() => recordDeliverReceipt({ videoPath: video, projectRoot: dir })).toThrow(/至少需要提供 1 份质检证据/);

    // 2. Unknown objects ({}, {"schema_version":1,"ok":true}, or renamed unbound {"ok":true,"problems":[]} qa.json) rejected
    for (const [fname, body] of [
      ['empty.json', '{}'],
      ['bare-schema.json', '{"schema_version":1,"ok":true}'],
      ['qa.json', '{"ok":true,"problems":[]}'],
    ] as const) {
      const fpath = path.join(dir, fname);
      fs.writeFileSync(fpath, body);
      const { receipt: badUnknown } = recordDeliverReceipt({
        videoPath: video,
        projectRoot: dir,
        evidencePaths: [fpath],
      });
      expect(badUnknown.ok, `${fname} must be rejected`).toBe(false);
      expect(verifyDeliverGate({ videoPath: video, projectRoot: dir }).status).toBe('failed_floor');
    }

    // 2b. evidenceEntries with kind: 'video_report' still requires video_sha256 even when requires_video_sha256 is omitted
    const { receipt: badKindEntry } = recordDeliverReceipt({
      videoPath: video,
      projectRoot: dir,
      evidenceEntries: [{ name: 'manual-review', kind: 'video_report', ok: true }],
    });
    expect(badKindEntry.ok).toBe(false);
    expect(verifyDeliverGate({ videoPath: video, projectRoot: dir }).status).toBe('stale_hash');

    // 3. Video review.json without video_sha256 rejected during recording too
    const unboundReview = path.join(dir, 'review.json');
    fs.writeFileSync(unboundReview, JSON.stringify({ ok: true, problems: [], sheets: [] }));
    const { receipt: badUnbound } = recordDeliverReceipt({
      videoPath: video,
      projectRoot: dir,
      evidencePaths: [unboundReview],
    });
    expect(badUnbound.ok).toBe(false);
    expect(verifyDeliverGate({ videoPath: video, projectRoot: dir }).ok).toBe(false);

    // 4. Valid join-profile.json (no boolean ok field, bound video_sha256) accepted
    const jpPath = path.join(dir, 'join-profile.json');
    const now = Date.parse('2026-12-21T12:00:00.000Z');
    fs.writeFileSync(
      jpPath,
      JSON.stringify({
        schema_version: 1,
        video_sha256: sha,
        recorded_at: new Date(now).toISOString(),
        joins: [],
        summary: { totalFrames: 60 },
      }),
    );
    const { receipt: jpRec } = recordDeliverReceipt({
      videoPath: video,
      projectRoot: dir,
      evidencePaths: [jpPath],
      now,
    });
    expect(jpRec.ok).toBe(true);
    expect(verifyDeliverGate({ videoPath: video, projectRoot: dir, now: now + 60_000 }).ok).toBe(true);

    // 5. Re-recording an old (>72h) review.json preserves original review timestamp and still fails expiration
    const oldTime = now - 100 * 3600 * 1000;
    const oldReview = path.join(dir, 'old-review.json');
    fs.writeFileSync(
      oldReview,
      JSON.stringify({ ok: true, video_sha256: sha, recorded_at: new Date(oldTime).toISOString(), problems: [] }),
    );
    recordDeliverReceipt({ videoPath: video, projectRoot: dir, evidencePaths: [oldReview], now });
    const reRecordedCheck = verifyDeliverGate({ videoPath: video, projectRoot: dir, now, maxAgeHours: 72 });
    expect(reRecordedCheck.ok).toBe(false);
    expect(reRecordedCheck.status).toBe('expired');

    // 6. Invalid recorded_at string is rejected instead of skipping age checks
    const badReceipt = path.join(dir, DefaultQaReceiptFile);
    fs.writeFileSync(
      badReceipt,
      JSON.stringify({
        schema_version: 1,
        video_path: 'final.mp4',
        video_sha256: sha,
        recorded_at: 'invalid-date',
        ok: true,
        blocking_errors: [],
        evidence: [{ name: 'review', ok: true, video_sha256: sha }],
      }),
    );
    const invalidDate = verifyDeliverGate({ videoPath: video, projectRoot: dir, now });
    expect(invalidDate.ok).toBe(false);
    expect(invalidDate.status).toBe('failed_floor');
  });

  it('reuses existing review.json when no receipt exists and requires matching video_sha256', () => {
    const dir = mkTmp();
    const reviewDir = path.join(dir, 'production', 'review');
    fs.mkdirSync(reviewDir, { recursive: true });
    const video = path.join(dir, 'final.mp4');
    fs.writeFileSync(video, 'final-video-bytes');
    const sha = hashFileSha256Sync(video);

    // review.json without video_sha256 -> stale_hash
    fs.writeFileSync(path.join(reviewDir, 'review.json'), JSON.stringify({ ok: true, problems: [] }));
    const noHash = verifyDeliverGate({ videoPath: video, projectRoot: dir });
    expect(noHash.ok).toBe(false);
    expect(noHash.status).toBe('stale_hash');
    expect(noHash.receipt_kind).toBe('review');

    // review.json with matching video_sha256 -> passed
    fs.writeFileSync(
      path.join(reviewDir, 'review.json'),
      JSON.stringify({ ok: true, video_sha256: sha, problems: [] }),
    );
    const okReport = verifyDeliverGate({ videoPath: video, projectRoot: dir });
    expect(okReport.ok).toBe(true);
    expect(okReport.status).toBe('passed');

    const saved = path.join(reviewDir, 'deliver-gate.json');
    writeDeliverGateReportJSON(okReport, saved);
    expect(JSON.parse(fs.readFileSync(saved, 'utf8')).status).toBe('passed');
  });
});
