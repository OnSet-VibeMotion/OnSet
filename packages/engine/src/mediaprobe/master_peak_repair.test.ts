import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { computeTruePeakFromFloatPcm, repairMasterTruePeak } from './master_peak_repair';
import { hasFfmpeg, tempDir } from './testutil';
import { newToolchain } from './toolchain';

const dirs: string[] = [];
function mkTemp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-peak-repair-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('master_peak_repair pure-TS true peak and bounded loop', () => {
  it('detects inter-sample true peak above 0 dBFS on unclipped float PCM and rejects NaN', () => {
    // Alternating +0.85 / -0.85 -> sample peak -1.41 dBFS, oversampled peak exceeds sample peak
    const n = 256;
    const wave = new Float32Array(n);
    for (let i = 0; i < n; i++) wave[i] = i % 2 === 0 ? 0.85 : -0.85;
    const m = computeTruePeakFromFloatPcm([wave, wave]);
    expect(m.sample_peak_db).toBeCloseTo(-1.41, 1);
    expect(m.true_peak_dbtp).toBeGreaterThan(m.sample_peak_db);

    const silent = new Float32Array(64);
    expect(computeTruePeakFromFloatPcm([silent]).true_peak_dbtp).toBe(-120);
    expect(() => computeTruePeakFromFloatPcm([new Float32Array([0, Number.NaN])])).toThrow(/非有限/);
  });

  it('skips re-encode when already within ceiling', async () => {
    const file = path.join(mkTemp(), 'master.mp4');
    fs.writeFileSync(file, 'original');
    let encodes = 0;
    const res = await repairMasterTruePeak(null, file, {
      ceilingDbtp: -1.0,
      measure: async () => ({
        sample_peak_db: -2,
        true_peak_dbtp: -1.2,
        full_scale_samples: 0,
        channels: 2,
        frames: 10,
      }),
      reencode: async () => {
        encodes++;
      },
    });
    expect(res).toMatchObject({ ok: true, repaired: false, kept_original: true, status: 'within_ceiling' });
    expect(encodes).toBe(0);
    expect(fs.readFileSync(file, 'utf8')).toBe('original');
  });

  it('repairs excess true peak using (excess + 0.1) dB attenuation in 1-2 attempts', async () => {
    const file = path.join(mkTemp(), 'master.mp4');
    fs.writeFileSync(file, 'orig-bytes');
    const seenDb: number[] = [];
    const peaks = [-0.6, -1.1]; // excess 0.4 -> atten 0.5 dB -> converges
    let call = 0;
    const res = await repairMasterTruePeak(null, file, {
      ceilingDbtp: -1.0,
      measure: async () => ({
        sample_peak_db: peaks[call] ?? -1.1,
        true_peak_dbtp: peaks[call++] ?? -1.1,
        full_scale_samples: 0,
        channels: 2,
        frames: 10,
      }),
      reencode: async (src, dst, db) => {
        expect(fs.readFileSync(src, 'utf8')).toBe('orig-bytes');
        seenDb.push(db);
        fs.writeFileSync(dst, `reencoded-${db}`);
      },
    });
    expect(seenDb).toEqual([0.5]);
    expect(res).toMatchObject({
      ok: true,
      repaired: true,
      kept_original: false,
      status: 'repaired',
      final_true_peak_dbtp: -1.1,
      total_attenuation_db: 0.5,
    });
    expect(fs.readFileSync(file, 'utf8')).toBe('reencoded-0.5');

    // Two-attempt convergence
    const file2 = path.join(mkTemp(), 'master2.mp4');
    fs.writeFileSync(file2, 'orig2');
    const p2 = [0.4, -0.5, -1.2];
    let i2 = 0;
    const res2 = await repairMasterTruePeak(null, file2, {
      ceilingDbtp: -1.0,
      measure: async () => ({
        sample_peak_db: -1,
        true_peak_dbtp: p2[i2++] ?? -1.2,
        full_scale_samples: 0,
        channels: 2,
        frames: 10,
      }),
      reencode: async (_src, dst, db) => {
        fs.writeFileSync(dst, `v-${db}`);
      },
    });
    expect(res2.ok).toBe(true);
    expect(res2.attempts).toHaveLength(2);
    expect(res2.total_attenuation_db).toBeCloseTo(2.1, 4);
  });

  it('rejects replacement and keeps original when re-encoded true peak rises', async () => {
    const file = path.join(mkTemp(), 'master.mp4');
    fs.writeFileSync(file, 'untouched-original');
    const peaks = [0.2, 0.35];
    let idx = 0;
    const res = await repairMasterTruePeak(null, file, {
      ceilingDbtp: -1.0,
      measure: async () => ({
        sample_peak_db: 0,
        true_peak_dbtp: peaks[idx++] ?? 0.35,
        full_scale_samples: 0,
        channels: 2,
        frames: 10,
      }),
      reencode: async (_src, dst) => {
        fs.writeFileSync(dst, 'worse-encode');
      },
    });
    expect(res).toMatchObject({
      ok: false,
      repaired: false,
      kept_original: true,
      status: 'rejected_peak_rose',
      final_true_peak_dbtp: 0.2,
    });
    expect(res.attempts[0]).toMatchObject({ accepted: false, reason: 'peak_rose' });
    expect(fs.readFileSync(file, 'utf8')).toBe('untouched-original');

    // Attempt 1 improves (0.2 -> -0.5), attempt 2 rises (-0.5 -> -0.4): must restore original snapshot
    const file2 = path.join(mkTemp(), 'master-second-rise.mp4');
    fs.writeFileSync(file2, 'untouched-original-2');
    const peaks2 = [0.2, -0.5, -0.4];
    let idx2 = 0;
    const res2 = await repairMasterTruePeak(null, file2, {
      ceilingDbtp: -1.0,
      measure: async () => ({
        sample_peak_db: 0,
        true_peak_dbtp: peaks2[idx2++] ?? -0.4,
        full_scale_samples: 0,
        channels: 2,
        frames: 10,
      }),
      reencode: async (_src, dst, db) => {
        fs.writeFileSync(dst, `reencoded-${db}`);
      },
    });
    expect(res2).toMatchObject({
      ok: false,
      repaired: false,
      kept_original: true,
      status: 'rejected_peak_rose',
      final_true_peak_dbtp: 0.2,
      total_attenuation_db: 0,
    });
    expect(res2.attempts).toHaveLength(2);
    expect(res2.attempts[1]).toMatchObject({ accepted: false, reason: 'peak_rose' });
    expect(fs.readFileSync(file2, 'utf8')).toBe('untouched-original-2');
  });

  it('bounds total attenuation to 3.0 dB and max 2 attempts', async () => {
    const file = path.join(mkTemp(), 'hot.mp4');
    fs.writeFileSync(file, 'hot');
    const seenDb: number[] = [];
    const peaks = [4.0, 1.0, 0.5];
    let idx = 0;
    const res = await repairMasterTruePeak(null, file, {
      ceilingDbtp: -1.0,
      measure: async () => ({
        sample_peak_db: 0,
        true_peak_dbtp: peaks[idx++] ?? 0.5,
        full_scale_samples: 0,
        channels: 2,
        frames: 10,
      }),
      reencode: async (_src, dst, db) => {
        seenDb.push(db);
        fs.writeFileSync(dst, `att-${db}`);
      },
    });
    expect(seenDb).toEqual([3.0]);
    expect(res).toMatchObject({
      ok: false,
      repaired: true,
      status: 'budget_exhausted',
      total_attenuation_db: 3.0,
      final_true_peak_dbtp: 1.0,
    });
  });

  it.skipIf(!hasFfmpeg)('repairs real AAC MP4 with -c:v copy video stream hash invariance', async () => {
    const dir = tempDir();
    const mp4 = path.join(dir, 'clip.mp4');
    const gen = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=black:s=160x90:r=30:d=1',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=1000:sample_rate=48000:duration=1',
        '-af',
        'volume=0dB',
        '-c:v',
        'libx264',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        mp4,
      ],
      { encoding: 'utf8' },
    );
    expect(gen.status, gen.stderr).toBe(0);
    const hashVideo = () =>
      spawnSync('ffmpeg', ['-v', 'error', '-i', mp4, '-map', '0:v:0', '-c', 'copy', '-f', 'streamhash', '-'], {
        encoding: 'utf8',
      }).stdout.trim();
    const beforeHash = hashVideo();
    const tc = newToolchain(
      Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>,
    );
    const repaired = await repairMasterTruePeak(tc, mp4, { ceilingDbtp: -1.0 });
    expect(repaired.ok).toBe(true);
    expect(hashVideo()).toBe(beforeHash);
  });
});
