import { describe, expect, it } from 'vitest';
import { goRound } from '../gofmt';
import {
  assertFiniteNonClippingSamples,
  auditSoundMix,
  detectLoopRepetition,
  detectRepeatedGrains,
  encodePcm16Int16Wav,
  parsePcm16Wav,
  verifyDoubleRunDeterminism,
  verifyTrackSumEqualsMix,
} from './sound_audit';

const SR = 48_000;

function makeSine(frames: number, hz: number, amp = 0.25): Int16Array {
  const out = new Int16Array(frames);
  for (let i = 0; i < frames; i++) out[i] = Math.round(amp * 32767 * Math.sin((2 * Math.PI * hz * i) / SR));
  return out;
}

describe('sound_audit pure-Node verification', () => {
  it('parses PCM16 WAV strictly and checks finite/non-clipping/sample-count parity', () => {
    const ch = makeSine(4800, 440, 0.3);
    const wav = encodePcm16Int16Wav([ch, ch], SR);
    const parsed = parsePcm16Wav(wav);
    expect(parsed).toMatchObject({ sample_rate: SR, channels: 2, bit_depth: 16, frames: 4800 });
    expect(() => parsePcm16Wav(wav.subarray(0, wav.length - 3))).toThrow(/截断|正整数倍/);

    expect(assertFiniteNonClippingSamples([new Float32Array([0.1, -0.2, 0.3])], { expectedFrames: 3 }).ok).toBe(true);
    const bad = assertFiniteNonClippingSamples([new Float32Array([0.1, Number.NaN, 1.0, 1.0, 1.0])], {
      expectedFrames: 4,
    });
    expect(bad.ok).toBe(false);
    expect(bad.non_finite_count).toBe(1);
    expect(bad.clipping_runs).toBe(1);
    expect(bad.sample_count_match).toBe(false);
  });

  it('verifies double-run SHA-256 determinism', async () => {
    const pass = await verifyDoubleRunDeterminism(() => ({ 'a.wav': Buffer.from([1, 2, 3]) }));
    expect(pass.ok).toBe(true);
    expect(pass.differing_files).toEqual([]);

    const fail = await verifyDoubleRunDeterminism((run) => ({ 'a.wav': Buffer.from([run, 2, 3]) }));
    expect(fail.ok).toBe(false);
    expect(fail.differing_files).toEqual(['a.wav']);
  });

  it('verifies exact track-sum-equals-mix and rejects 1-step drift or 16-bit overflow', () => {
    const s1 = makeSine(SR, 440, 0.2);
    const s2 = makeSine(SR, 880, 0.15);
    const mixArr = new Int16Array(SR);
    for (let i = 0; i < SR; i++) mixArr[i] = goRound(s1[i]! + 0.5 * s2[i]!);
    const w1 = encodePcm16Int16Wav([s1], SR); // mono expanded equally to L & R
    const w2 = encodePcm16Int16Wav([s2, s2], SR);
    const mixWav = encodePcm16Int16Wav([mixArr, mixArr], SR);

    expect(
      verifyTrackSumEqualsMix(mixWav, [
        { name: 's1', wav: w1, gain: 1 },
        { name: 's2', wav: w2, gain: 0.5 },
      ]).ok,
    ).toBe(true);

    mixArr[100] = (mixArr[100] ?? 0) + 1;
    const drifted = encodePcm16Int16Wav([mixArr, mixArr], SR);
    const driftRes = verifyTrackSumEqualsMix(drifted, [
      { name: 's1', wav: w1, gain: 1 },
      { name: 's2', wav: w2, gain: 0.5 },
    ]);
    expect(driftRes.ok).toBe(false);
    expect(driftRes.first_diff_sample).toBe(100);
    expect(driftRes.worst_step_diff).toBe(1);

    const hot = makeSine(4800, 440, 0.9);
    const hotWav = encodePcm16Int16Wav([hot, hot], SR);
    const overflow = verifyTrackSumEqualsMix(hotWav, [
      { name: 'a', wav: hotWav, gain: 1 },
      { name: 'b', wav: hotWav, gain: 1 },
    ]);
    expect(overflow.ok).toBe(false);
    expect(overflow.overload_pairs).toBeGreaterThan(0);

    // Negative half-integer rounding parity with goRound: -1 * 0.5 = -0.5 -> -1
    const negStem = encodePcm16Int16Wav([new Int16Array([-1, -1, -1, -1])], SR);
    const negMix = encodePcm16Int16Wav([new Int16Array([-1, -1, -1, -1])], SR);
    expect(verifyTrackSumEqualsMix(negMix, [{ name: 'neg', wav: negStem, gain: 0.5 }]).ok).toBe(true);

    // 3-channel mix must be rejected rather than silently ignoring channel 3
    const ch1 = new Int16Array([1000, 1000]);
    const ch3 = new Int16Array([1234, 1234]);
    const mix3ch = encodePcm16Int16Wav([ch1, ch1, ch3], SR);
    const mono1 = encodePcm16Int16Wav([ch1], SR);
    const res3 = verifyTrackSumEqualsMix(mix3ch, [{ name: 'm', wav: mono1, gain: 1 }]);
    expect(res3.ok).toBe(false);
    expect(res3.problems.some((p) => p.includes('声道数'))).toBe(true);
  });

  it('flags stems whose loudest 1s is >30 dB below mix', () => {
    const loud = makeSine(SR, 440, 0.5);
    const quiet = makeSine(SR, 880, 0.005); // ~ -40 dB below loud
    const mix = new Int16Array(SR);
    for (let i = 0; i < SR; i++) mix[i] = loud[i]! + quiet[i]!;
    const report = auditSoundMix({
      mixWav: encodePcm16Int16Wav([mix, mix], SR),
      stems: [
        { name: 'loud', wav: encodePcm16Int16Wav([loud, loud], SR), gain: 1 },
        { name: 'quiet', wav: encodePcm16Int16Wav([quiet, quiet], SR), gain: 1 },
      ],
      audibilityFloorDb: 30,
    });
    expect(report.ok).toBe(true);
    expect(report.audibility.find((a) => a.name === 'loud')?.audible).toBe(true);
    expect(report.audibility.find((a) => a.name === 'quiet')?.audible).toBe(false);
    expect(report.findings.some((f) => f.includes('quiet'))).toBe(true);
  });

  it('detects repeated grains and periodic loops without flagging a pure steady sine', () => {
    const n = SR * 2;
    const grain = new Float64Array(1920);
    for (let i = 0; i < grain.length; i++) grain[i] = 0.5 * Math.exp(-i / 300) * Math.sin((2 * Math.PI * 600 * i) / SR);
    const track = new Float64Array(n);
    track.set(grain, 4800);
    track.set(grain, 24000);
    const rep = detectRepeatedGrains(track, SR, [4800, 24000]);
    expect(rep.flagged).toBe(true);
    expect(rep.pairs_alike).toBe(1);
    expect(rep.most_alike?.exact).toBe(true);

    // Three identical impulses -> exactly 3 unique pairs (no double counting across exact + similarity scans)
    const tri = new Float64Array(SR);
    tri.set(grain, 4800);
    tri.set(grain, 14400);
    tri.set(grain, 24000);
    const triRep = detectRepeatedGrains(tri, SR, [4800, 14400, 24000]);
    expect(triRep.pairs_alike).toBe(3);

    // Pseudo-random non-tonal 0.5s block repeated identically -> MUST detect loop
    const blockLen = SR / 2;
    const block = new Float64Array(blockLen);
    let seed = 123456789;
    for (let i = 0; i < blockLen; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      block[i] = (seed / 0xffffffff) * 2 - 1;
    }
    const looped = new Float64Array(SR * 2);
    for (let k = 0; k < 4; k++) looped.set(block, k * blockLen);
    const loopRes = detectLoopRepetition(looped, SR);
    expect(loopRes?.loop).toBe(true);
    expect(loopRes?.lag_s).toBeCloseTo(0.5, 1);

    // Pure steady sine -> near_alike ~ 1, must NOT trigger false-positive loop
    const pureSine = new Float64Array(SR * 2);
    for (let i = 0; i < pureSine.length; i++) pureSine[i] = 0.4 * Math.sin((2 * Math.PI * 100 * i) / SR);
    const sineRes = detectLoopRepetition(pureSine, SR);
    expect(sineRes?.loop).toBe(false);
  });
});
