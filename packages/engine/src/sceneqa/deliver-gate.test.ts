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
    recordDeliverReceipt({ videoPath: video, projectRoot: dir, ttlHours: 2, now });
    const expired = verifyDeliverGate({ videoPath: video, projectRoot: dir, now: now + 3 * 3600 * 1000 });
    expect(expired.ok).toBe(false);
    expect(expired.status).toBe('expired');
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
