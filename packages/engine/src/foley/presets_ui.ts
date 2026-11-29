/**
 * 通用动态图形（MG）/ UI / 物理交互离线拟音合成库（48kHz 立体声 Float64）。
 *
 * 覆盖 10 种高频动作拟音：
 * whoosh / impact / ui-click / ui-pop / tick / chime / swoosh-soft / data-blip / spring-boing / typewriter。
 * 全部采用 Mulberry32 固定种子确定性合成，零外部依赖、零 Math.random()。
 */
import { BaseSfxSampleRate } from '../baseassets/sfx';
import { goRound } from '../gofmt';
import type { UiPresetId } from './schema';
import { createPrng } from './zzfx';

export type StereoBuffer = [Float64Array, Float64Array];

export interface PresetRenderOptions {
  sampleRate?: number;
  seed?: number;
  pitch?: number;
  durationSeconds?: number;
}

const TwoPi = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function makeFrames(sr: number, defaultSec: number, overrideSec?: number): number {
  const sec = clamp(overrideSec ?? defaultSec, 0.01, 15);
  return Math.max(16, goRound(sr * sec));
}

function fadeEnds(buf: StereoBuffer, sr: number, inSec: number, outSec: number): StereoBuffer {
  const n = buf[0].length;
  const fIn = Math.min(Math.max(2, goRound(sr * inSec)), Math.floor(n / 2));
  const fOut = Math.min(Math.max(2, goRound(sr * outSec)), Math.floor(n / 2));
  for (const ch of buf) {
    for (let i = 0; i < fIn; i++) ch[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / (fIn - 1)));
    for (let i = 0; i < fOut; i++) {
      const idx = n - 1 - i;
      ch[idx] *= 0.5 * (1 - Math.cos((Math.PI * i) / (fOut - 1)));
    }
    ch[0] = 0;
    ch[n - 1] = 0;
  }
  return buf;
}

function renderWhoosh(sr: number, seed: number, pitch: number, dur?: number, soft = false): StereoBuffer {
  const n = makeFrames(sr, soft ? 0.55 : 0.72, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const randL = createPrng(seed ^ 0x57484f31);
  const randR = createPrng(seed ^ 0x57484f32);
  const st = new Float64Array(10);
  const q = soft ? 1.15 : 1.7;
  const amp = soft ? 0.62 : 0.86;

  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const bell = Math.sin(Math.PI * t ** (soft ? 0.85 : 0.78)) ** (soft ? 2.0 : 1.6);
    const sweep = Math.sin(Math.PI * t ** 0.82);
    const baseHz = soft ? 180 + 1150 * sweep ** 1.45 : 220 + 2150 * sweep ** 1.35 + 140 * t;
    const freq = clamp(baseHz * pitch, 80, sr * 0.42);
    const w0 = (TwoPi * freq) / sr;
    const alpha = Math.sin(w0) / (2 * q);
    const invA0 = 1 / (1 + alpha);
    const b0 = alpha * invA0;
    const b2 = -alpha * invA0;
    const a1 = -2 * Math.cos(w0) * invA0;
    const a2 = (1 - alpha) * invA0;

    const nL = randL() + randL() - 1;
    const nR = randR() + randR() - 1;
    const bpL = b0 * nL + b2 * st[1] - a1 * st[2] - a2 * st[3];
    st[1] = st[0];
    st[0] = nL;
    st[3] = st[2];
    st[2] = bpL;

    const bpR = b0 * nR + b2 * st[5] - a1 * st[6] - a2 * st[7];
    st[5] = st[4];
    st[4] = nR;
    st[7] = st[6];
    st[6] = bpR;

    const airL = nL - st[8];
    st[8] = nL;
    const airR = nR - st[9];
    st[9] = nR;

    const pan = (0.38 + 0.24 * t) * (Math.PI * 0.5);
    left[i] = (bpL * amp + airL * (soft ? 0.03 : 0.06)) * bell * Math.cos(pan) * 1.15;
    right[i] = (bpR * amp + airR * (soft ? 0.03 : 0.06)) * bell * Math.sin(pan) * 1.15;
  }
  return fadeEnds([left, right], sr, 0.018, 0.04);
}

function renderImpact(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.6, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const randL = createPrng(seed ^ 0x494d5031);
  const randR = createPrng(seed ^ 0x494d5032);
  let p1 = 0;
  let p2 = 0;
  let lpL = 0;
  let lpR = 0;

  for (let i = 0; i < n; i++) {
    const sec = i / sr;
    const freq = clamp((44 + 126 * Math.exp(-sec * 24)) * pitch, 28, sr * 0.4);
    p1 += (TwoPi * freq) / sr;
    p2 += (TwoPi * freq * 1.98) / sr;
    const sub = Math.tanh(
      (Math.sin(p1) * Math.exp(-sec * 6.5) * 0.88 + Math.sin(p2) * Math.exp(-sec * 28) * 0.22) * 1.1,
    );
    lpL += 0.17 * (randL() * 2 - 1 - lpL);
    lpR += 0.17 * (randR() * 2 - 1 - lpR);
    const air = 0.24 * Math.exp(-sec * 50);
    left[i] = (sub + lpL * air) * 0.82;
    right[i] = (sub + lpR * air) * 0.82;
  }
  return fadeEnds([left, right], sr, 0.002, 0.04);
}

function renderUiClick(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.055, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const rand = createPrng(seed ^ 0x434c4b31);
  let p1 = 0;
  let p2 = 0;
  for (let i = 0; i < n; i++) {
    const sec = i / sr;
    const f1 = clamp(1850 * pitch * Math.exp(-sec * 22), 200, sr * 0.42);
    const f2 = clamp(4200 * pitch, 400, sr * 0.44);
    p1 += (TwoPi * f1) / sr;
    p2 += (TwoPi * f2) / sr;
    const env = Math.exp(-sec * 120);
    const snap = (rand() * 2 - 1) * Math.exp(-sec * 360) * 0.35;
    const body = (Math.sin(p1) * 0.65 + Math.sin(p2) * 0.3) * env;
    const v = Math.tanh((body + snap) * 1.1) * 0.72;
    left[i] = v;
    right[i] = v * 0.98 + (rand() * 2 - 1) * Math.exp(-sec * 420) * 0.04;
  }
  return fadeEnds([left, right], sr, 0.0008, 0.006);
}

function renderUiPop(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.14, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const rand = createPrng(seed ^ 0x504f5031);
  let phase = 0;
  let phaseH = 0;
  for (let i = 0; i < n; i++) {
    const sec = i / sr;
    const t = i / (n - 1);
    const freq = clamp((240 + 520 * (1 - Math.exp(-t * 9.5))) * pitch, 80, sr * 0.42);
    phase += (TwoPi * freq) / sr;
    phaseH += (TwoPi * freq * 2.02) / sr;
    const env = Math.min(1, sec / 0.004) * Math.exp(-sec * 28);
    const tone = (Math.sin(phase) * 0.82 + Math.sin(phaseH) * 0.16 * Math.exp(-sec * 45)) * env;
    const puff = (rand() * 2 - 1) * Math.exp(-sec * 180) * 0.08;
    left[i] = (tone + puff) * 0.78;
    right[i] = (tone - puff * 0.7) * 0.78;
  }
  return fadeEnds([left, right], sr, 0.0015, 0.015);
}

function renderTick(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.045, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const rand = createPrng(seed ^ 0x5449434b);
  let p1 = 0;
  let p2 = 0;
  for (let i = 0; i < n; i++) {
    const sec = i / sr;
    p1 += (TwoPi * clamp(3150 * pitch, 300, sr * 0.44)) / sr;
    p2 += (TwoPi * clamp(980 * pitch, 180, sr * 0.4)) / sr;
    const v =
      (Math.sin(p1) * Math.exp(-sec * 170) * 0.65 +
        Math.sin(p2) * Math.exp(-sec * 120) * 0.3 +
        (rand() * 2 - 1) * Math.exp(-sec * 420) * 0.22) *
      0.74;
    left[i] = v;
    right[i] = v;
  }
  return fadeEnds([left, right], sr, 0.0005, 0.005);
}

function renderChime(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.95, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const rand = createPrng(seed ^ 0x4348494d);
  const base = clamp(587.33 * pitch, 120, sr * 0.2); // D5
  const detune = 0.002 + rand() * 0.0015;
  const partials: readonly [number, number, number][] = [
    [1.0, 0.55, 3.4],
    [2.0, 0.28, 5.2],
    [2.996, 0.16, 7.6],
    [4.02, 0.09, 10.5],
  ];
  for (let i = 0; i < n; i++) {
    const sec = i / sr;
    const atk = Math.min(1, sec / 0.006);
    let l = 0;
    let r = 0;
    for (const [ratio, gain, decay] of partials) {
      const env = atk * Math.exp(-sec * decay);
      l += Math.sin(TwoPi * base * ratio * (1 - detune) * sec) * gain * env;
      r += Math.sin(TwoPi * base * ratio * (1 + detune) * sec) * gain * env;
    }
    left[i] = l * 0.72;
    right[i] = r * 0.72;
  }
  return fadeEnds([left, right], sr, 0.003, 0.06);
}

function renderDataBlip(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.16, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const rand = createPrng(seed ^ 0x44415441);
  const stepFrame = Math.floor(n * 0.42);
  const noteFadeOut = Math.min(Math.floor(stepFrame / 2), Math.max(2, goRound(sr * 0.003)));
  const fA = clamp((760 + rand() * 80) * pitch, 160, sr * 0.4);
  const fB = clamp(fA * 1.3348, 200, sr * 0.42);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const sec = i / sr;
    const isFirst = i < stepFrame;
    const freq = isFirst ? fA : fB;
    phase += (TwoPi * freq) / sr;
    const segSec = isFirst ? sec : (i - stepFrame) / sr;
    let env = Math.min(1, segSec / 0.003) * Math.exp(-segSec * 22);
    if (isFirst && i >= stepFrame - noteFadeOut) {
      const k = (stepFrame - 1 - i) / Math.max(1, noteFadeOut - 1);
      env *= 0.5 * (1 - Math.cos(Math.PI * k));
    }
    const wave = Math.sin(phase) * 0.78 + Math.tanh(Math.sin(phase * 2) * 1.4) * 0.16;
    left[i] = wave * env * 0.7;
    right[i] = wave * env * 0.68;
  }
  return fadeEnds([left, right], sr, 0.002, 0.015);
}

function renderSpringBoing(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.48, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const rand = createPrng(seed ^ 0x424f494e);
  const base = clamp((165 + rand() * 18) * pitch, 65, sr * 0.25);
  let phase = 0;
  let phase2 = 0;
  for (let i = 0; i < n; i++) {
    const sec = i / sr;
    const wobble = Math.sin(TwoPi * 15.5 * sec) * Math.exp(-sec * 5.2);
    const freq = clamp(base * (1.28 - 0.3 * Math.exp(-sec * 9) + 0.34 * wobble), 50, sr * 0.4);
    phase += (TwoPi * freq) / sr;
    phase2 += (TwoPi * freq * 2.01) / sr;
    const env = Math.min(1, sec / 0.004) * Math.exp(-sec * 5.6);
    const body = (Math.sin(phase) * 0.8 + Math.sin(phase2) * 0.22 * Math.exp(-sec * 10)) * env;
    left[i] = body * (0.76 + 0.06 * wobble);
    right[i] = body * (0.76 - 0.06 * wobble);
  }
  return fadeEnds([left, right], sr, 0.002, 0.035);
}

function renderTypewriter(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.095, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const randL = createPrng(seed ^ 0x54595031);
  const randR = createPrng(seed ^ 0x54595032);
  let pThud = 0;
  let pPing = 0;
  let bpX1 = 0;
  let bpX2 = 0;
  let bpY1 = 0;
  let bpY2 = 0;
  const fBp = clamp(3400 * pitch, 600, sr * 0.42);
  const w0 = (TwoPi * fBp) / sr;
  const alpha = Math.sin(w0) / (2 * 2.2);
  const invA0 = 1 / (1 + alpha);
  const b0 = alpha * invA0;
  const b2 = -alpha * invA0;
  const a1 = -2 * Math.cos(w0) * invA0;
  const a2 = (1 - alpha) * invA0;

  for (let i = 0; i < n; i++) {
    const sec = i / sr;
    pThud += (TwoPi * clamp(360 * pitch * Math.exp(-sec * 25), 90, sr * 0.3)) / sr;
    pPing += (TwoPi * clamp(5100 * pitch, 900, sr * 0.45)) / sr;
    const white = randL() * 2 - 1;
    const clack = b0 * white + b2 * bpX2 - a1 * bpY1 - a2 * bpY2;
    bpX2 = bpX1;
    bpX1 = white;
    bpY2 = bpY1;
    bpY1 = clack;

    const clackEnv = Math.exp(-sec * 165);
    const thudEnv = Math.exp(-sec * 75);
    const ringEnv = Math.exp(-sec * 55) * 0.1;
    const core = clack * clackEnv * 1.45 + Math.sin(pThud) * thudEnv * 0.42 + Math.sin(pPing) * ringEnv;
    const micro = (randR() * 2 - 1) * Math.exp(-sec * 260) * 0.14;
    left[i] = Math.tanh(core + micro) * 0.76;
    right[i] = Math.tanh(core - micro) * 0.76;
  }
  return fadeEnds([left, right], sr, 0.0005, 0.01);
}

/** 按通用 MG/UI 预设 ID 合成确定性 48kHz 立体声拟音。 */
export function renderUiPreset(preset: UiPresetId, opts: PresetRenderOptions = {}): StereoBuffer {
  const sr = opts.sampleRate ?? BaseSfxSampleRate;
  const seed = opts.seed ?? 0x55495052;
  const pitch = clamp(opts.pitch ?? 1, 0.25, 4);
  const dur = opts.durationSeconds;

  switch (preset) {
    case 'whoosh':
      return renderWhoosh(sr, seed, pitch, dur, false);
    case 'swoosh-soft':
      return renderWhoosh(sr, seed, pitch, dur, true);
    case 'impact':
      return renderImpact(sr, seed, pitch, dur);
    case 'ui-click':
      return renderUiClick(sr, seed, pitch, dur);
    case 'ui-pop':
      return renderUiPop(sr, seed, pitch, dur);
    case 'tick':
      return renderTick(sr, seed, pitch, dur);
    case 'chime':
      return renderChime(sr, seed, pitch, dur);
    case 'data-blip':
      return renderDataBlip(sr, seed, pitch, dur);
    case 'spring-boing':
      return renderSpringBoing(sr, seed, pitch, dur);
    case 'typewriter':
      return renderTypewriter(sr, seed, pitch, dur);
  }
}
