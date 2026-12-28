import fs from 'node:fs';
import path from 'node:path';
import type { Toolchain } from '@onset/engine/mediaprobe';
import { describe, expect, it, vi } from 'vitest';
import { maybeRepairCandidatePeak, mergePeakRepairResults } from './audio_mix_peak';
import { tempDir } from './testutil';

describe('audio_mix_peak shared budget, loudness refresh, and record merge', () => {
  it('re-measures loudness, shares budget across stages, and preserves prior repair records', async () => {
    const dir = tempDir();
    const cand = path.join(dir, 'candidate.mp4');
    fs.writeFileSync(cand, 'orig');
    const tc = {
      ffmpegPath: () => 'ffmpeg',
      measureProgramLoudness: vi.fn(() => ({ integrated_lufs: -18.5, true_peak_dbtp: -1.1, range_lu: 4.2 })),
    } as unknown as Toolchain;
    const mod = await import('@onset/engine/mediaprobe');
    const spy = vi.spyOn(mod, 'repairMasterTruePeak').mockResolvedValueOnce({
      ok: true,
      repaired: true,
      kept_original: false,
      status: 'repaired',
      ceiling_dbtp: -1.0,
      initial_true_peak_dbtp: -0.4,
      final_true_peak_dbtp: -1.1,
      total_attenuation_db: 0.7,
      attempts: [
        { attempt: 1, attenuation_db: 0.7, before_dbtp: -0.4, after_dbtp: -1.1, accepted: true, reason: 'converged' },
      ],
    });
    try {
      const qc = {
        ok: false,
        problems: ['编码后真峰超标：-0.4 dBTP'],
        hints: ['保留的提示'],
        integrated_lufs: -16.0,
        range_lu: 3.0,
        true_peak_dbtp: -0.4,
      };
      const progRepair = await maybeRepairCandidatePeak(tc, cand, -1.0, qc, {
        integratedLUFS: -16.0,
        loudnessTolerance: 1.5,
      });
      expect(qc.ok).toBe(true);
      expect(qc.integrated_lufs).toBe(-18.5);
      expect(qc.range_lu).toBe(4.2);
      expect(qc.hints?.some((h) => h.includes('-18.5 LUFS'))).toBe(true);
      expect(qc.hints).toContain('保留的提示');

      const brandedQc = {
        ok: true,
        problems: [],
        hints: [],
        integrated_lufs: -18.5,
        range_lu: 4.2,
        true_peak_dbtp: -1.1,
      };
      const mergedWithin = await maybeRepairCandidatePeak(tc, cand, -1.0, brandedQc, {
        priorRepair: progRepair,
        integratedLUFS: -16.0,
        loudnessTolerance: 1.5,
      });
      expect(mergedWithin.repaired).toBe(true);
      expect(mergedWithin.total_attenuation_db).toBe(0.7);
      expect(mergedWithin.attempts).toHaveLength(1);

      const exhaustedPrior = {
        ...progRepair,
        total_attenuation_db: 3.0,
        attempts: [
          ...progRepair.attempts,
          {
            attempt: 2,
            attenuation_db: 3.0,
            before_dbtp: -0.8,
            after_dbtp: -0.9,
            accepted: true,
            reason: 'improved' as const,
          },
        ],
      };
      const hotBrandedQc = { ok: false, problems: ['品牌拼接后真峰超标：-0.5 dBTP'], true_peak_dbtp: -0.5 };
      const callsBefore = spy.mock.calls.length;
      const exhausted = await maybeRepairCandidatePeak(tc, cand, -1.0, hotBrandedQc, { priorRepair: exhaustedPrior });
      expect(spy.mock.calls.length).toBe(callsBefore);
      expect(exhausted.ok).toBe(false);
      expect(exhausted.status).toBe('budget_exhausted');
      expect(exhausted.total_attenuation_db).toBe(3.0);

      const merged = mergePeakRepairResults(progRepair, {
        ok: true,
        repaired: true,
        kept_original: false,
        status: 'repaired',
        ceiling_dbtp: -1.0,
        initial_true_peak_dbtp: -0.6,
        final_true_peak_dbtp: -1.2,
        total_attenuation_db: 0.7,
        attempts: [
          {
            attempt: 1,
            attenuation_db: 0.7,
            before_dbtp: -0.6,
            after_dbtp: -1.2,
            accepted: true,
            reason: 'converged',
          },
        ],
      });
      expect(merged.attempts.map((a) => a.attempt)).toEqual([1, 2]);
      expect(merged.total_attenuation_db).toBe(1.4);
    } finally {
      spy.mockRestore();
    }
  });
});
