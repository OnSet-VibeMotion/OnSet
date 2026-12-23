/**
 * Five original zero-sample procedural foley palettes. Pentatonic pitch selection was
 * independently implemented after studying MIT-licensed Aymendjmax/Resol-ui-motion-sound-skill
 * (Copyright 2026 Resolui contributors). No samples, synthesis code, or assets are copied.
 */
import { goRound } from '../gofmt';
import type { StereoBuffer } from './presets_ui';

export const AutoFoleyPaletteIds = ['clean-ui', 'warm-wood', 'glass-bell', 'tactile-mech', 'soft-cinematic'] as const;
export type AutoFoleyPaletteId = (typeof AutoFoleyPaletteIds)[number];
export type PentatonicNote = 'D5' | 'E5' | 'Fs5' | 'A5' | 'B5' | 'D6';

const NoteSet = new Set<AutoFoleyPaletteId>(AutoFoleyPaletteIds);
const PentatonicNotes: readonly PentatonicNote[] = ['D5', 'E5', 'Fs5', 'A5', 'B5', 'D6'];
const ScaleOffsets = [0, 2, 4, 7, 9, 12] as const;
const Tau = Math.PI * 2;

export function isAutoFoleyPalette(value: string): value is AutoFoleyPaletteId {
  return NoteSet.has(value as AutoFoleyPaletteId);
}

/** Every successive note belongs to D-major pentatonic, avoiding semitone/tritone clashes. */
export function pentatonicNoteForIndex(index: number): PentatonicNote {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('五声音阶级数必须是非负安全整数');
  return PentatonicNotes[Math.min(PentatonicNotes.length - 1, index)]!;
}

/** MIDI note numbers D5..D6; explicit integer semitone grid keeps pitch deterministic. */
export function pentatonicMidiForIndex(index: number): number {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('五声音阶级数必须是非负安全整数');
  const octave = Math.floor(index / ScaleOffsets.length);
  return 74 + ScaleOffsets[index % ScaleOffsets.length]! + Math.min(1, octave) * 12;
}

export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

function noise(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

interface VoiceSpec {
  seconds: number;
  attack: number;
  decay: number;
  harmonics: readonly [ratio: number, level: number, decay: number][];
  noise: number;
  pitchDrop: number;
  detune: number;
  low: number;
}

const Voices: Record<AutoFoleyPaletteId, VoiceSpec> = {
  'clean-ui': {
    seconds: 0.22,
    attack: 0.0015,
    decay: 0.075,
    noise: 0.035,
    pitchDrop: 0.015,
    detune: 0.0008,
    low: 0,
    harmonics: [
      [1, 1, 1],
      [2, 0.22, 0.45],
      [3, 0.055, 0.2],
    ],
  },
  'warm-wood': {
    seconds: 0.3,
    attack: 0.0018,
    decay: 0.09,
    noise: 0.09,
    pitchDrop: 0.1,
    detune: 0.0015,
    low: 0.24,
    harmonics: [
      [1, 1, 0.72],
      [2, 0.13, 0.3],
      [3.01, 0.06, 0.18],
    ],
  },
  'glass-bell': {
    seconds: 0.85,
    attack: 0.004,
    decay: 0.28,
    noise: 0.005,
    pitchDrop: 0,
    detune: 0.0022,
    low: 0,
    harmonics: [
      [1, 1, 1],
      [2, 0.28, 0.65],
      [3, 0.09, 0.35],
      [4.2, 0.025, 0.2],
    ],
  },
  'tactile-mech': {
    seconds: 0.14,
    attack: 0.0008,
    decay: 0.032,
    noise: 0.28,
    pitchDrop: 0.24,
    detune: 0.0004,
    low: 0.08,
    harmonics: [
      [1, 1, 0.42],
      [2, 0.36, 0.18],
      [4.03, 0.12, 0.08],
    ],
  },
  'soft-cinematic': {
    seconds: 0.6,
    attack: 0.006,
    decay: 0.2,
    noise: 0.018,
    pitchDrop: 0.045,
    detune: 0.001,
    low: 0.34,
    harmonics: [
      [1, 1, 1],
      [1.5, 0.16, 0.75],
      [2, 0.14, 0.5],
    ],
  },
};

/** Synthesize a single hit with harmonic partials and independent seeded transient texture. */
export function synthesizePentatonicHit(options: {
  palette: AutoFoleyPaletteId;
  noteIndex: number;
  sampleRate?: number;
  seed?: number;
  intensity?: number;
  pan?: number;
}): StereoBuffer {
  const spec = Voices[options.palette];
  if (!spec) throw new Error(`不支持的自动拟音音色：${String(options.palette)}`);
  const sampleRate = options.sampleRate ?? 48_000;
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 8000) throw new Error('采样率必须是有效整数');
  const length = goRound(spec.seconds * sampleRate);
  const left = new Float64Array(length);
  const right = new Float64Array(length);
  const rand = noise((options.seed ?? 0) ^ options.noteIndex);
  const frequency = midiToHz(pentatonicMidiForIndex(options.noteIndex));
  const intensity = Math.max(0.25, Math.min(1.25, options.intensity ?? 1));
  const attackSamples = Math.max(2, goRound(spec.attack * sampleRate));
  const pan = Math.max(-1, Math.min(1, options.pan ?? 0));
  const angle = (Math.max(-0.5, Math.min(0.5, pan)) + 0.5) * Math.PI * 0.5;
  let filteredNoise = 0;
  let peak = 0;

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const attack = i >= attackSamples ? 1 : Math.sin((0.5 * Math.PI * i) / attackSamples) ** 2;
    const end = Math.min(1, Math.max(0, (length - 1 - i) / (sampleRate * 0.02)));
    const endFade = Math.sin(Math.PI * 0.5 * end) ** 2;
    const phase = Tau * frequency * (t + spec.pitchDrop * 0.012 * (1 - Math.exp(-t / 0.012)));
    let tone = 0;
    for (const [ratio, level, decay] of spec.harmonics) {
      tone += level * Math.sin(phase * ratio) * Math.exp(-t / (spec.decay * decay));
    }
    if (spec.low > 0) tone += spec.low * Math.sin(phase * 0.5) * Math.exp(-t / (spec.decay * 0.8));
    filteredNoise += 0.16 * (rand() * 2 - 1 - filteredNoise);
    const transient = (rand() * 2 - 1 - filteredNoise) * spec.noise * Math.exp(-t / 0.0035);
    const detune = 1 + spec.detune * Math.sin(Tau * 1.7 * t);
    const sample = attack * endFade * (tone * detune + transient) * intensity;
    left[i] = sample * Math.cos(angle);
    right[i] = sample * Math.sin(angle);
    peak = Math.max(peak, Math.abs(left[i]!), Math.abs(right[i]!));
  }
  if (peak > 0) {
    const scale = 0.46 / peak;
    for (let i = 0; i < length; i++) {
      left[i] *= scale;
      right[i] *= scale;
    }
  }
  left[0] = 0;
  right[0] = 0;
  left[length - 1] = 0;
  right[length - 1] = 0;
  return [left, right];
}
