# Audio Parity & Peak Safety Reference

Inspired by NVIDIA NVlabs/nanolize (Apache-2.0). Read only when authoring, mixing, or verifying audio.

## Exact Sample Parity

- Fix `SR = 48000` (OnSet mix standard) and compute exact `N_SAMPLES = Math.round(DUR * SR)` matching `N_FRAMES = Math.round(DUR * FPS)`.
- **Never** hide duration drift with muxer truncation flags (`-shortest`, `apad`). Slice reverb/echo tails explicitly to `[:N_SAMPLES]`.
- Clamp every mix insertion cleanly inside `[0, N_SAMPLES)`.

## Mandatory Safety Assertions

Before muxing or delivering a mix, assert:

1. Every sample is finite (zero `NaN` / `Inf`).
2. Output shape/length matches `N_SAMPLES` exactly.
3. Signal is non-silent (audible peak/RMS above floor) and non-clipping in integer PCM16/24 space.
4. Individual stems sum cleanly to the master mix without hidden truncation or accidental double-gain.

## Determinism & Audibility Audits

- **Double-run parity**: procedural audio generators must produce byte-identical WAV output across repeated runs with isolated seeds/hash order.
- **Audibility floor**: flag stems whose loudest 1-second window sits more than 30 dB below the master mix (dead/inaudible work).
- **No repeated grains**: avoid audible loop/grain duplication (high waveform similarity across supposedly distinct impacts).
- **Visual inspection**: when reviewing without audio playback, generate an annotated log-frequency spectrogram with event/onset markers, loop rulers, and L/R pan balance.

## Bounded Post-AAC True-Peak Repair

- Measure true peak on the **floating-point decoded AAC output** (16-bit decoding hides inter-sample clipping at `0.0 dBFS`).
- Target ceiling: `<= -1.0 dBTP` (or tighter project `frame.md` spec).
- If exceeded, re-encode audio only (`-c:v copy`) lowering gain by `excess + 0.1 dB` (at most 2 attempts, cumulative `<= 3.0 dB`); reject replacement if peak rises.
