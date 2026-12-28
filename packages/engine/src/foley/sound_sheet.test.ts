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
});
