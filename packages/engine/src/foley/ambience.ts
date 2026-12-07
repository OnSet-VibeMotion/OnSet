/**
 * 程序化无缝氛围音床生成器（48kHz 立体声 Float64）。
 *
 * 覆盖 5 种低干扰氛围声底：
 * - room-tone-warm：温暖室内声底（低通粉红噪声 + 极缓呼吸调制）
 * - paper-breeze：纸艺微风（轻柔中低频气流 + 极轻偶发纤维拂动，适配 papercraft）
 * - soft-rain：细雨轻噪（立体声去相关粉红/白噪声 + 柔和雨滴微颗粒）
 * - studio-hum：演播室模拟声底（极轻 60/120Hz 柔谐波 + 丝绒空气感）
 * - night-crickets：柔和夜虫（温暖夜风底噪 + 错落立体声高频虫鸣脉群）
 *
 * 全程采用周期性低频调制与首尾 Hann 平滑淡入淡出，零爆音、完全确定性。
 */
import { applyFadeEnvelope, BaseSfxSampleRate } from '../baseassets/sfx';
import { goRound } from '../gofmt';
import type { StereoBuffer } from './presets_ui';
import type { AmbiencePresetId } from './schema';
import { computeTelemetryModulation, type SfxTelemetryTrack } from './telemetry';
import { createPrng, hashSeed } from './zzfx';

export interface AmbienceRenderOptions {
  preset: AmbiencePresetId;
  totalSamples: number;
  sampleRate?: number;
  seed?: number;
  gainDb?: number;
  fadeInSeconds?: number;
  fadeOutSeconds?: number;
  /** 可选连续遥测调制轨（按 fps 映射到每采样点的增益与滤波器截止频率）。 */
  telemetry?: SfxTelemetryTrack;
  /** 与 telemetry 配套的帧率（默认 30）。 */
  fps?: number;
}

const TwoPi = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

interface PinkFilter {
  b0: number;
  b1: number;
  b2: number;
  b3: number;
  b4: number;
  b5: number;
  b6: number;
}

function makePink(): PinkFilter {
  return { b0: 0, b1: 0, b2: 0, b3: 0, b4: 0, b5: 0, b6: 0 };
}

function stepPink(s: PinkFilter, w: number): number {
  s.b0 = 0.99886 * s.b0 + w * 0.0555179;
  s.b1 = 0.99332 * s.b1 + w * 0.0750759;
  s.b2 = 0.969 * s.b2 + w * 0.153852;
  s.b3 = 0.8665 * s.b3 + w * 0.3104856;
  s.b4 = 0.55 * s.b4 + w * 0.5329522;
  s.b5 = -0.7616 * s.b5 - w * 0.016898;
  const out = s.b0 + s.b1 + s.b2 + s.b3 + s.b4 + s.b5 + s.b6 + w * 0.5362;
  s.b6 = w * 0.115926;
  return out * 0.14;
}

interface Biquad {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

function makeBiquad(): Biquad {
  return { x1: 0, x2: 0, y1: 0, y2: 0 };
}

function runBandpass(st: Biquad, x: number, freq: number, q: number, sr: number): number {
  const f = clamp(freq, 35, sr * 0.44);
  const w0 = (TwoPi * f) / sr;
  const alpha = Math.sin(w0) / (2 * q);
  const invA0 = 1 / (1 + alpha);
  const b0 = alpha * invA0;
  const b2 = -alpha * invA0;
  const a1 = -2 * Math.cos(w0) * invA0;
  const a2 = (1 - alpha) * invA0;
  const y = b0 * x + b2 * st.x2 - a1 * st.y1 - a2 * st.y2;
  st.x2 = st.x1;
  st.x1 = x;
  st.y2 = st.y1;
  st.y1 = y;
  return y;
}

function runLowpass(st: Biquad, x: number, freq: number, q: number, sr: number): number {
  const f = clamp(freq, 35, sr * 0.44);
  const w0 = (TwoPi * f) / sr;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const invA0 = 1 / (1 + alpha);
  const b0 = (1 - cosW) * 0.5 * invA0;
  const b1 = (1 - cosW) * invA0;
  const a1 = -2 * cosW * invA0;
  const a2 = (1 - alpha) * invA0;
  const y = b0 * x + b1 * st.x1 + b0 * st.x2 - a1 * st.y1 - a2 * st.y2;
  st.x2 = st.x1;
  st.x1 = x;
  st.y2 = st.y1;
  st.y1 = y;
  return y;
}

/** 生成确定性 48kHz 立体声氛围音床（长度精确等于 totalSamples）。 */
export function renderAmbienceBed(opts: AmbienceRenderOptions): StereoBuffer {
  const sr = opts.sampleRate ?? BaseSfxSampleRate;
  const n = Math.max(0, Math.floor(opts.totalSamples));
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  if (n === 0) return [left, right];

  const seed = opts.seed ?? hashSeed(`ambience:${opts.preset}`);
  const randL = createPrng(seed ^ 0x414d4231);
  const randR = createPrng(seed ^ 0x414d4232);
  const pinkL = makePink();
  const pinkR = makePink();
  const fltL = makeBiquad();
  const fltR = makeBiquad();
  const auxL = makeBiquad();
  const auxR = makeBiquad();
  const telLpL = opts.telemetry ? makeBiquad() : null;
  const telLpR = opts.telemetry ? makeBiquad() : null;
  const telemetryFps = opts.fps && opts.fps > 0 ? opts.fps : 30;

  const gainLinear = 10 ** (clamp(opts.gainDb ?? -28, -60, 0) / 20);
  const durationSec = n / sr;
  // 选用与整段长度对齐的周期性低频调制，确保首尾能量平滑自然。
  const slowCycles = Math.max(1, goRound(durationSec / 4));
  const slowRate = slowCycles / Math.max(0.01, durationSec);

  for (let i = 0; i < n; i++) {
    const sec = i / sr;
    const mod = opts.telemetry ? computeTelemetryModulation(opts.telemetry, sec * telemetryFps) : null;
    const cutoffMul = mod ? mod.cutoffMultiplier : 1;
    const wL = randL() * 2 - 1;
    const wR = randR() * 2 - 1;
    const pL = stepPink(pinkL, wL);
    const pR = stepPink(pinkR, wR);
    const lfo = 0.5 + 0.5 * Math.sin(TwoPi * slowRate * sec);
    let sL = 0;
    let sR = 0;

    switch (opts.preset) {
      case 'room-tone-warm': {
        const breath = 0.86 + 0.14 * lfo;
        sL = runLowpass(fltL, pL, (340 + 60 * lfo) * cutoffMul, 0.72, sr) * breath * 1.1;
        sR = runLowpass(fltR, pR, (355 + 55 * (1 - lfo)) * cutoffMul, 0.72, sr) * breath * 1.1;
        break;
      }
      case 'paper-breeze': {
        const gust = 0.65 + 0.35 * Math.sin(TwoPi * slowRate * sec) ** 2;
        const fL = (310 + 460 * lfo) * cutoffMul;
        const fR = (340 + 430 * (1 - lfo)) * cutoffMul;
        const airL = runBandpass(fltL, pL, fL, 1.05, sr);
        const airR = runBandpass(fltR, pR, fR, 1.05, sr);
        // 极轻的纸张纤维微拂层
        const rustleMod = Math.max(0, Math.sin(TwoPi * (slowRate * 1.5) * sec + 0.6)) ** 3;
        const fiberL = runBandpass(auxL, wL, 2150 * cutoffMul, 2.1, sr) * rustleMod * 0.12;
        const fiberR = runBandpass(auxR, wR, 2320 * cutoffMul, 2.1, sr) * rustleMod * 0.12;
        sL = (airL * 1.15 * gust + fiberL) * 0.95;
        sR = (airR * 1.15 * gust + fiberR) * 0.95;
        break;
      }
      case 'soft-rain': {
        const swell = 0.82 + 0.18 * lfo;
        const bedL = runBandpass(fltL, pL * 0.7 + wL * 0.3, 1850 * cutoffMul, 0.62, sr);
        const bedR = runBandpass(fltR, pR * 0.7 + wR * 0.3, 1980 * cutoffMul, 0.62, sr);
        // 稀疏柔和雨滴微颗粒
        const dropL = randL() > 0.9994 ? (randL() * 2 - 1) * 0.55 : 0;
        const dropR = randR() > 0.9994 ? (randR() * 2 - 1) * 0.55 : 0;
        const dL = runBandpass(auxL, dropL, 3800 * cutoffMul, 3.0, sr);
        const dR = runBandpass(auxR, dropR, 4100 * cutoffMul, 3.0, sr);
        sL = (bedL * swell + dL * 0.45) * 0.95;
        sR = (bedR * swell + dR * 0.45) * 0.95;
        break;
      }
      case 'studio-hum': {
        const hum =
          Math.sin(TwoPi * 60 * sec) * 0.16 +
          Math.sin(TwoPi * 120 * sec + 0.4) * 0.08 +
          Math.sin(TwoPi * 180 * sec + 1.1) * 0.03;
        const airL = runLowpass(fltL, pL, 620 * cutoffMul, 0.7, sr) * 0.52;
        const airR = runLowpass(fltR, pR, 640 * cutoffMul, 0.7, sr) * 0.52;
        sL = (hum + airL) * (0.94 + 0.06 * lfo);
        sR = (hum + airR) * (0.94 + 0.06 * (1 - lfo));
        break;
      }
      case 'night-crickets': {
        const airL = runLowpass(fltL, pL, 420 * cutoffMul, 0.7, sr) * 0.55;
        const airR = runLowpass(fltR, pR, 450 * cutoffMul, 0.7, sr) * 0.55;
        // 两组错落节奏的轻柔夜虫脉群
        const phraseA = Math.max(0, Math.sin(TwoPi * 0.62 * sec)) ** 4;
        const pulseA = Math.max(0, Math.sin(TwoPi * 26 * sec)) ** 2;
        const chirpA = Math.sin(TwoPi * 4120 * sec) * phraseA * pulseA * 0.24;

        const phraseB = Math.max(0, Math.sin(TwoPi * 0.47 * sec + 2.1)) ** 4;
        const pulseB = Math.max(0, Math.sin(TwoPi * 29 * sec + 0.7)) ** 2;
        const chirpB = Math.sin(TwoPi * 4420 * sec) * phraseB * pulseB * 0.2;

        sL = airL + chirpA * 0.8 + chirpB * 0.35;
        sR = airR + chirpA * 0.35 + chirpB * 0.8;
        break;
      }
    }

    if (mod && telLpL && telLpR) {
      // 空间封闭度 / 能量对整层氛围施加平滑后置低通与增益调制，确保含谐波预设同样响应遥测。
      const postCutoff = clamp(5200 * cutoffMul * (1 - 0.55 * mod.enclosure), 260, sr * 0.44);
      sL = runLowpass(telLpL, sL, postCutoff, 0.707, sr) * mod.gainMultiplier;
      sR = runLowpass(telLpR, sR, postCutoff, 0.707, sr) * mod.gainMultiplier;
    }

    left[i] = sL * gainLinear;
    right[i] = sR * gainLinear;
  }

  const maxFadeSamples = Math.floor(n / 2);
  const fadeInSamples = Math.min(maxFadeSamples, Math.max(2, goRound(sr * (opts.fadeInSeconds ?? 0.5))));
  const fadeOutSamples = Math.min(maxFadeSamples, Math.max(2, goRound(sr * (opts.fadeOutSeconds ?? 0.8))));
  applyFadeEnvelope([left, right], fadeInSamples, fadeOutSamples);
  return [left, right];
}
