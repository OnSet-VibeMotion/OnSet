import { describe, expect, it } from 'vitest';
import { decodePngRgb } from '../mediaprobe/png_codec';
import { encodePcm16Int16Wav } from './sound_audit';
import { renderSoundSheetPng } from './sound_sheet';

const SR = 48_000;

function hasColor(rgb: Uint8Array, target: [number, number, number]): boolean {
  for (let i = 0; i < rgb.length; i += 3) {
    if (rgb[i] === target[0] && rgb[i + 1] === target[1] && rgb[i + 2] === target[2]) return true;
  }
  return false;
}

describe('sound_sheet pure-Node visual spectrogram PNG renderer', () => {
  it('renders deterministic RGB spectrogram PNG with event, onset, pan, and clipping markers', () => {
    const n = SR;
    const left = new Int16Array(n);
    const right = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      left[i] = Math.round(0.4 * 32767 * Math.sin((2 * Math.PI * 440 * i) / SR));
      right[i] = i >= 24000 ? Math.round(0.5 * 32767 * Math.sin((2 * Math.PI * 2000 * i) / SR)) : 0;
    }
    // Deliberate clipping spike so red clipping annotation bar must render
    left[36000] = 32767;
    left[36001] = 32767;
    const wav = encodePcm16Int16Wav([left, right], SR);
    const opts = {
      wav,
      width: 320,
      title: 'TEST MIX',
      events: [
        { time_s: 0.25, matched: true, expected_pan: -0.8 },
        { time_s: 0.6, matched: false, expected_pan: 0.8 },
      ],
      onsetsSeconds: [0.5],
      loopLagSeconds: 0.5,
    };
    const first = renderSoundSheetPng(opts);
    const second = renderSoundSheetPng(opts);
    expect(first.png.equals(second.png)).toBe(true);
    expect(first.clipping_samples).toBe(2);
    expect(first.duration_s).toBe(1);

    const decoded = decodePngRgb(first.png);
    expect(decoded.width).toBe(first.width);
    expect(decoded.height).toBe(first.height);
    // White matched tick, red missed/clipping bar, magenta onset tick, yellow pan dot, orange loop tick
    expect(hasColor(decoded.rgb, [242, 242, 246])).toBe(true);
    expect(hasColor(decoded.rgb, [255, 58, 58])).toBe(true);
    expect(hasColor(decoded.rgb, [255, 70, 255])).toBe(true);
    expect(hasColor(decoded.rgb, [255, 218, 60])).toBe(true);
    expect(hasColor(decoded.rgb, [255, 150, 50])).toBe(true);
  });

  it('captures short 10ms bursts inside 120s audio without STFT frame gaps', () => {
    const n = SR * 120;
    const burstStart = Math.round(0.1875 * SR);
    const burstLen = Math.round(0.01 * SR);
    const mono = new Float32Array(n);
    for (let i = 0; i < burstLen; i++) {
      mono[burstStart + i] = 0.9 * Math.sin((2 * Math.PI * 3000 * i) / SR);
    }
    const res = renderSoundSheetPng({ mono, sampleRate: SR });
    const decoded = decodePngRgb(res.png);
    const specX0 = 88;
    const specY0 = 40;
    let nonBlack = 0;
    for (let y = specY0; y < specY0 + 140; y++) {
      for (let x = specX0; x < specX0 + 20; x++) {
        const i = (y * decoded.width + x) * 3;
        if (decoded.rgb[i]! > 20 || decoded.rgb[i + 1]! > 20 || decoded.rgb[i + 2]! > 20) nonBlack++;
      }
    }
    expect(nonBlack).toBeGreaterThan(0);

    // Stereo PCM16 WAV input produces non-black pixels as well
    const pcmL = new Int16Array(n);
    const pcmR = new Int16Array(n);
    for (let i = 0; i < burstLen; i++) {
      const s = Math.round(0.9 * 32767 * Math.sin((2 * Math.PI * 3000 * i) / SR));
      pcmL[burstStart + i] = s;
      pcmR[burstStart + i] = s;
    }
    const wavRes = renderSoundSheetPng({ wav: encodePcm16Int16Wav([pcmL, pcmR], SR) });
    const wavDec = decodePngRgb(wavRes.png);
    let wavNonBlack = 0;
    for (let y = specY0; y < specY0 + 140; y++) {
      for (let x = specX0; x < specX0 + 20; x++) {
        const i = (y * wavDec.width + x) * 3;
        if (wavDec.rgb[i]! > 20 || wavDec.rgb[i + 1]! > 20 || wavDec.rgb[i + 2]! > 20) wavNonBlack++;
      }
    }
    expect(wavNonBlack).toBeGreaterThan(0);
  });
});
