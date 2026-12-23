import { describe, expect, it } from 'vitest';
import {
  applySeamAudioBridgesToCues,
  type BridgableAudioCue,
  measureVoiceoverOverlapMs,
  type VoiceoverSpan,
} from './audio_bridge';

const SR = 48_000;
const FPS = 30;

function makeBed(
  file: string,
  startSec: number,
  durSec: number,
  opts: Partial<BridgableAudioCue> = {},
): BridgableAudioCue {
  return {
    kind: 'sfx',
    file,
    start: Math.round(startSec * SR),
    length: Math.round(durSec * SR),
    sourceStart: 0,
    gainDB: -6,
    fadeIn: 0,
    fadeOut: 0,
    isBed: true,
    sourceDurationSamples: Math.round((durSec + 2) * SR),
    ...opts,
  };
}

describe('cinema J-Cut / L-Cut audio bridge engine', () => {
  it('applies J-Cut lead-in (0.3-0.6s) across adjacent scene beds while guaranteeing 0.0ms voiceover overlap', () => {
    const voiceSpans: VoiceoverSpan[] = [
      { startSample: 0, endSample: Math.round(1.9 * SR) },
      { startSample: Math.round(2.0 * SR), endSample: Math.round(3.8 * SR) },
    ];
    const cues = [
      makeBed('scene1-amb.wav', 0, 2),
      makeBed('scene2-amb.wav', 2, 2, { sourceStart: Math.round(1 * SR) }),
    ];

    const res = applySeamAudioBridgesToCues(cues, {
      totalSamples: 4 * SR,
      fps: FPS,
      sampleRate: SR,
      mode: 'j-cut',
      durationSeconds: 0.45,
      voiceSpans,
    });

    expect(res.bridges).toHaveLength(1);
    expect(res.bridges[0]).toMatchObject({
      mode: 'j-cut',
      cut_sample: 2 * SR,
      duration_seconds: 0.45,
      outgoing_cue_index: 0,
      incoming_cue_index: 1,
      voiceover_overlap_ms: 0,
    });
    expect(res.voiceover_overlap_ms).toBe(0);
    // Incoming bed leads in 0.45s BEFORE cut at 2.0s (starts at 1.55s) with smooth fade-in
    const incoming = res.cues[1]!;
    expect(incoming.start).toBe(Math.round(1.55 * SR));
    expect(incoming.length).toBe(Math.round(2.45 * SR));
    expect(incoming.sourceStart).toBe(Math.round(0.55 * SR));
    expect(incoming.fadeIn).toBe(Math.round(0.45 * SR));
    // Outgoing bed fades out gently at the cut without extending past the cut
    const outgoing = res.cues[0]!;
    expect(outgoing.start).toBe(0);
    expect(outgoing.length).toBe(2 * SR);
    expect(outgoing.fadeOut).toBe(Math.round(0.45 * SR));
    // Voiceover spans remain strictly untouched with 0.0ms overlap
    expect(measureVoiceoverOverlapMs(voiceSpans, SR)).toBe(0);
  });

  it('applies L-Cut tail carry (0.3-0.6s) across adjacent scene beds with 0.0ms voiceover overlap', () => {
    const cues = [makeBed('scene1-amb.wav', 0, 2), makeBed('scene2-amb.wav', 2, 2)];

    const res = applySeamAudioBridgesToCues(cues, {
      totalSamples: 4 * SR,
      fps: FPS,
      sampleRate: SR,
      mode: 'l-cut',
      durationSeconds: 0.5,
    });

    expect(res.bridges).toHaveLength(1);
    expect(res.bridges[0]).toMatchObject({
      mode: 'l-cut',
      cut_sample: 2 * SR,
      duration_seconds: 0.5,
      voiceover_overlap_ms: 0,
    });
    expect(res.voiceover_overlap_ms).toBe(0);
    const outgoing = res.cues[0]!;
    expect(outgoing.start).toBe(0);
    expect(outgoing.length).toBe(Math.round(2.5 * SR));
    expect(outgoing.fadeOut).toBe(Math.round(0.5 * SR));
    const incoming = res.cues[1]!;
    expect(incoming.start).toBe(2 * SR);
    expect(incoming.fadeIn).toBe(Math.round(0.5 * SR));
  });

  it('is a strict no-op when only single continuous narration / single bed exists or mode is off', () => {
    const empty = applySeamAudioBridgesToCues([], { totalSamples: 4 * SR, fps: FPS, sampleRate: SR, mode: 'auto' });
    expect(empty.bridges).toEqual([]);
    expect(empty.voiceover_overlap_ms).toBe(0);

    const singleBed = [makeBed('full-foley-bed.wav', 0, 4)];
    const singleRes = applySeamAudioBridgesToCues(singleBed, {
      totalSamples: 4 * SR,
      fps: FPS,
      sampleRate: SR,
      mode: 'auto',
    });
    expect(singleRes.bridges).toEqual([]);
    expect(singleRes.cues).toEqual(singleBed);

    const twoBeds = [makeBed('s1.wav', 0, 2), makeBed('s2.wav', 2, 2)];
    const offRes = applySeamAudioBridgesToCues(twoBeds, {
      totalSamples: 4 * SR,
      fps: FPS,
      sampleRate: SR,
      mode: 'off',
    });
    expect(offRes.bridges).toEqual([]);
    expect(offRes.cues).toEqual(twoBeds);
  });

  it('clamps bridge duration to [0.3, 0.6]s, alternates cleanly in auto mode, and never exceeds source duration', () => {
    const beds = [
      makeBed('s1.wav', 0, 2, { sourceDurationSamples: Math.round(3.5 * SR) }),
      makeBed('s2.wav', 2, 2, { sourceStart: Math.round(1.0 * SR), sourceDurationSamples: Math.round(4.0 * SR) }),
      makeBed('s3.wav', 4, 2, { sourceStart: Math.round(1.0 * SR), sourceDurationSamples: Math.round(4.0 * SR) }),
    ];
    const res = applySeamAudioBridgesToCues(beds, {
      totalSamples: 6 * SR,
      fps: FPS,
      sampleRate: SR,
      mode: 'auto',
      durationSeconds: 1.5, // clamped to 0.6s
    });

    expect(res.bridges).toHaveLength(2);
    expect(res.bridges[0]!.mode).toBe('j-cut');
    expect(res.bridges[0]!.duration_seconds).toBe(0.6);
    expect(res.bridges[1]!.mode).toBe('l-cut');
    expect(res.bridges[1]!.duration_seconds).toBe(0.6);
    for (const cue of res.cues) {
      expect(cue.start).toBeGreaterThanOrEqual(0);
      expect(cue.start + cue.length).toBeLessThanOrEqual(6 * SR);
      expect(cue.sourceStart + cue.length).toBeLessThanOrEqual(cue.sourceDurationSamples!);
    }
  });

  it('never uses tail headroom as J-cut pre-roll and enforces the 0.3s minimum after all headroom clamps', () => {
    // 1) sourceStart === 0 on incoming bed: J-cut must NOT shift internal cue timing; auto falls back to l-cut, explicit j-cut skips.
    const noPreRoll = [makeBed('s1.wav', 0, 2), makeBed('s2.wav', 2, 2, { sourceStart: 0 })];
    const explicitJ = applySeamAudioBridgesToCues(noPreRoll, {
      totalSamples: 4 * SR,
      fps: FPS,
      sampleRate: SR,
      mode: 'j-cut',
    });
    expect(explicitJ.bridges).toEqual([]);
    expect(explicitJ.cues[1]!.start).toBe(2 * SR);

    const autoFallback = applySeamAudioBridgesToCues(noPreRoll, {
      totalSamples: 4 * SR,
      fps: FPS,
      sampleRate: SR,
      mode: 'auto',
    });
    expect(autoFallback.bridges).toHaveLength(1);
    expect(autoFallback.bridges[0]!.mode).toBe('l-cut');

    // 2) Short beds (15 frames = 0.5s -> safeMax ~0.167s < 0.3s) bypass cleanly.
    const shortBeds = [
      makeBed('short1.wav', 0, 0.5, { sourceDurationSamples: 2 * SR }),
      makeBed('short2.wav', 0.5, 0.5, { sourceStart: Math.round(0.5 * SR), sourceDurationSamples: 2 * SR }),
    ];
    const shortRes = applySeamAudioBridgesToCues(shortBeds, {
      totalSamples: 1 * SR,
      fps: FPS,
      sampleRate: SR,
      mode: 'auto',
    });
    expect(shortRes.bridges).toEqual([]);

    // 3) Insufficient source headroom (< 0.3s on both sides) bypasses cleanly.
    const tightBeds = [
      makeBed('tight1.wav', 0, 2, { sourceDurationSamples: Math.round(2.15 * SR) }),
      makeBed('tight2.wav', 2, 2, { sourceStart: Math.round(0.15 * SR), sourceDurationSamples: Math.round(2.5 * SR) }),
    ];
    const tightRes = applySeamAudioBridgesToCues(tightBeds, {
      totalSamples: 4 * SR,
      fps: FPS,
      sampleRate: SR,
      mode: 'auto',
    });
    expect(tightRes.bridges).toEqual([]);
  });
});
