/** Clean-room DSP voices; inspired by the MIT m4bwav/sfxwright and selimagirel/OpenSFX projects. */
import type { PhysicalSfxPreset } from './physical-synth';

export interface VoiceParams {
  waveHeight: number;
  windSpeed: number;
  bladeThickness: number;
}

const square = (phase: number, duty = 0.5): number => (phase - Math.floor(phase) < duty ? 1 : -1);

/** Render one mono voice at unity-ish gain; physical-synth.ts owns DC removal, seam blending, and mastering. */
export function renderPhysicalVoice(
  preset: PhysicalSfxPreset,
  frames: number,
  sampleRate: number,
  random: () => number,
  params: VoiceParams,
): Float64Array {
  const out = new Float64Array(frames);
  const duration = frames / sampleRate;
  let low = 0;
  let slower = 0;
  const glass = Array.from({ length: 14 }, (_, i) => ({
    start: i === 0 ? 0 : random() * duration * 0.3,
    frequency: 900 + random() * 5200,
    phase: random() * Math.PI * 2,
    decay: 5 + random() * 18,
    gain: 0.15 + random() * 0.35,
  }));
  for (let i = 0; i < frames; i++) {
    const t = i / sampleRate;
    const p = duration > 0 ? t / duration : 0;
    const noise = random() * 2 - 1;
    low += 0.08 * (noise - low);
    slower += 0.008 * (noise - slower);
    let sample = 0;
    switch (preset) {
      case 'explosion': {
        const sub = Math.sin(2 * Math.PI * (82 * t - (28 * t * t) / Math.max(duration, 0.001)));
        const crack = noise * Math.exp(-32 * t);
        sample = (0.85 * low + 0.75 * sub + 0.45 * crack) * Math.exp(-2.7 * p);
        break;
      }
      case 'flame': {
        const flutter = 0.65 + 0.2 * Math.sin(2 * Math.PI * 7 * t) + 0.15 * Math.sin(2 * Math.PI * 13 * t);
        sample = (1.8 * low + 0.25 * (noise - low) + 0.3 * slower) * flutter;
        break;
      }
      case 'ocean-wave': {
        const height = Math.max(0.1, params.waveHeight);
        const wind = params.windSpeed / 60;
        const swell = 0.5 - 0.5 * Math.cos(2 * Math.PI * 2 * p);
        const foam = low * (0.7 + wind) + slower * 1.8;
        sample = (0.5 + height * 0.24) * swell * foam + 0.12 * Math.sin(2 * Math.PI * (48 + height * 3) * t);
        break;
      }
      case 'glass-shatter': {
        for (const partial of glass) {
          const local = t - partial.start;
          if (local >= 0)
            sample +=
              partial.gain *
              Math.sin(2 * Math.PI * partial.frequency * local + partial.phase) *
              Math.exp(-partial.decay * local);
        }
        sample += noise * Math.exp(-45 * t) * 0.5;
        break;
      }
      case 'sword-whoosh': {
        const thickness = params.bladeThickness;
        const edge = noise - low;
        const sweep = Math.sin(2 * Math.PI * (130 * t + (520 * t * t) / Math.max(duration, 0.001)));
        const envelope = Math.sin(Math.PI * p) ** 2;
        sample = envelope * ((0.7 + thickness * 4) * edge + 0.65 * low + (0.35 / (1 + thickness * 20)) * sweep);
        break;
      }
      case 'robot-chime': {
        const notes = [220, 330, 440, 660];
        for (let n = 0; n < notes.length; n++) {
          const local = t - (n * duration) / 5;
          if (local >= 0) {
            const phase = notes[n]! * local;
            sample +=
              (0.5 * square(phase, 0.25) + 0.5 * Math.sin(2 * Math.PI * phase * 2.01)) * Math.exp(-5 * local) * 0.3;
          }
        }
        break;
      }
      case 'chip-jump': {
        const frequency = 180 + 900 * p * p;
        const phase = 180 * t + (900 * t * p * p) / 3;
        sample = square(phase, 0.25) * (0.7 - 0.25 * p) + 0.08 * Math.sin(2 * Math.PI * frequency * t);
        break;
      }
      case 'chip-coin': {
        const local = p < 0.45 ? t : t - duration * 0.45;
        const frequency = p < 0.45 ? 988 : 1319;
        sample = square(frequency * local, 0.5) * (p < 0.45 ? 0.65 : 0.85) * (1 - 0.35 * p);
        break;
      }
      case 'chip-hit': {
        const phase = 190 * t - (120 * t * p) / 2;
        sample = (0.55 * square(phase, 0.5) + 0.8 * noise) * Math.exp(-7 * p);
        break;
      }
      case 'chip-powerup': {
        const scale = [262, 330, 392, 523, 659, 784, 1047, 1319];
        const step = Math.min(scale.length - 1, Math.floor(p * scale.length));
        const local = t - (step * duration) / scale.length;
        sample = square(scale[step]! * local, 0.25) * (0.55 + 0.35 * p);
        break;
      }
    }
    out[i] = sample;
  }
  return out;
}
