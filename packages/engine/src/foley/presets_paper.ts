/**
 * 复活 `papercraft` `paper-sound` 离线 DSP 纸张拟音库（48kHz 立体声 Float64）。
 *
 * 采用 Paul Kellet 粉红噪声 + 多段共振带通滤波器 + 短共振冲击核，模拟哑光卡纸纤维质感：
 * - paper-fold：折痕展开与卡纸弯曲摩擦
 * - paper-unfold：快速翻折与空气扫掠
 * - paper-snap：立体书立牌弹出到位（低中频纸板落位 + 高频纤维脆响）
 * - paper-flutter：微风纸颤（多峰调制带通噪声）
 * - paper-rustle：纸面轻柔摩擦（三共振峰粉红噪声颗粒）
 * - paper-tap：卡纸轻敲（短阻尼纸膜共振 + 指尖微触）
 */
import { BaseSfxSampleRate } from '../baseassets/sfx';
import { goRound } from '../gofmt';
import type { PresetRenderOptions, StereoBuffer } from './presets_ui';
import type { PaperPresetId } from './schema';
import { createPrng } from './zzfx';

const TwoPi = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

interface PinkState {
  b0: number;
  b1: number;
  b2: number;
  b3: number;
  b4: number;
  b5: number;
  b6: number;
}

function createPinkState(): PinkState {
  return { b0: 0, b1: 0, b2: 0, b3: 0, b4: 0, b5: 0, b6: 0 };
}

/** Paul Kellet 高精度粉红噪声滤波器，输出约 [-1, 1]。 */
function nextPink(s: PinkState, white: number): number {
  s.b0 = 0.99886 * s.b0 + white * 0.0555179;
  s.b1 = 0.99332 * s.b1 + white * 0.0750759;
  s.b2 = 0.969 * s.b2 + white * 0.153852;
  s.b3 = 0.8665 * s.b3 + white * 0.3104856;
  s.b4 = 0.55 * s.b4 + white * 0.5329522;
  s.b5 = -0.7616 * s.b5 - white * 0.016898;
  const pink = s.b0 + s.b1 + s.b2 + s.b3 + s.b4 + s.b5 + s.b6 + white * 0.5362;
  s.b6 = white * 0.115926;
  return pink * 0.14;
}

interface BiquadState {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

function createBiquad(): BiquadState {
  return { x1: 0, x2: 0, y1: 0, y2: 0 };
}

function stepBandpass(st: BiquadState, x: number, freq: number, q: number, sr: number): number {
  const f = clamp(freq, 40, sr * 0.44);
  const w0 = (TwoPi * f) / sr;
  const alpha = Math.sin(w0) / (2 * Math.max(0.25, q));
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

function renderPaperFold(sr: number, seed: number, pitch: number, dur?: number, fast = false): StereoBuffer {
  const n = makeFrames(sr, fast ? 0.24 : 0.38, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const randL = createPrng(seed ^ (fast ? 0x554e4631 : 0x464f4c31));
  const randR = createPrng(seed ^ (fast ? 0x554e4632 : 0x464f4c32));
  const pinkL = createPinkState();
  const pinkR = createPinkState();
  const bpMidL = createBiquad();
  const bpMidR = createBiquad();
  const bpCrispL = createBiquad();
  const bpCrispR = createBiquad();
  let thumpPhase = 0;

  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const wL = randL() * 2 - 1;
    const wR = randR() * 2 - 1;
    const pL = nextPink(pinkL, wL);
    const pR = nextPink(pinkR, wR);

    // 主纤维扫频：折痕滑动的温润卡纸声 + 顶部清脆折边颗粒
    const sweepCurve = fast ? t ** 0.72 : Math.sin(Math.PI * t ** 0.85);
    const midFreq = (fast ? 720 + 2150 * sweepCurve : 840 + 1720 * sweepCurve) * pitch;
    const crispFreq = (fast ? 2600 + 2100 * t : 3100 + 1300 * Math.sin(Math.PI * t)) * pitch;

    const env = fast
      ? Math.sin(Math.PI * t ** 0.65) ** 1.25
      : Math.sin(Math.PI * t) ** 1.35 * 0.72 + Math.exp(-((t - 0.58) ** 2) / 0.018) * 0.55;

    const midL = stepBandpass(bpMidL, pL, midFreq, 1.45, sr);
    const midR = stepBandpass(bpMidR, pR, midFreq * 1.03, 1.45, sr);
    const crispL = stepBandpass(bpCrispL, wL, crispFreq, 2.3, sr);
    const crispR = stepBandpass(bpCrispR, wR, crispFreq * 0.97, 2.3, sr);

    // 结尾轻拍到位感（翻折/折痕定型）
    const flapT = Math.max(0, t - (fast ? 0.68 : 0.72));
    thumpPhase += (TwoPi * clamp(195 * pitch * Math.exp(-flapT * 18), 70, sr * 0.3)) / sr;
    const flapEnv = flapT > 0 ? Math.exp(-flapT * 42) * (fast ? 0.32 : 0.18) : 0;
    const flap = Math.sin(thumpPhase) * flapEnv;

    const grain = 0.85 + 0.15 * Math.sin(TwoPi * (fast ? 19 : 13) * t);
    left[i] = Math.tanh(((midL * 1.55 + crispL * 0.42) * env * grain + flap) * 1.15) * 0.78;
    right[i] = Math.tanh(((midR * 1.55 + crispR * 0.42) * env * grain + flap) * 1.15) * 0.78;
  }
  return fadeEnds([left, right], sr, 0.006, 0.024);
}

function renderPaperSnap(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.19, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const randL = createPrng(seed ^ 0x534e4131);
  const randR = createPrng(seed ^ 0x534e4132);
  const pinkL = createPinkState();
  const pinkR = createPinkState();
  const bpL = createBiquad();
  const bpR = createBiquad();
  let bodyP1 = 0;
  let bodyP2 = 0;

  for (let i = 0; i < n; i++) {
    const sec = i / sr;
    const wL = randL() * 2 - 1;
    const wR = randR() * 2 - 1;
    const pL = nextPink(pinkL, wL);
    const pR = nextPink(pinkR, wR);

    // 立体书立牌卡位：240Hz→108Hz 纸板胸腔落位 + 2.4kHz 短脆折纸弹响
    const bodyFreq = clamp((108 + 142 * Math.exp(-sec * 42)) * pitch, 55, sr * 0.35);
    bodyP1 += (TwoPi * bodyFreq) / sr;
    bodyP2 += (TwoPi * bodyFreq * 2.38) / sr;
    const body = (Math.sin(bodyP1) * Math.exp(-sec * 26) * 0.72 + Math.sin(bodyP2) * Math.exp(-sec * 65) * 0.24) * 0.8;

    const snapFreq = (2450 - 950 * Math.min(1, sec / 0.06)) * pitch;
    const snapL = stepBandpass(bpL, wL * 0.65 + pL * 0.85, snapFreq, 1.9, sr);
    const snapR = stepBandpass(bpR, wR * 0.65 + pR * 0.85, snapFreq * 1.04, 1.9, sr);
    const snapEnv = Math.exp(-sec * 58) + Math.exp(-sec * 16) * 0.18;

    left[i] = Math.tanh((body + snapL * snapEnv * 1.45) * 1.1) * 0.82;
    right[i] = Math.tanh((body + snapR * snapEnv * 1.45) * 1.1) * 0.82;
  }
  return fadeEnds([left, right], sr, 0.001, 0.02);
}

function renderPaperFlutter(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.62, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const randL = createPrng(seed ^ 0x464c5531);
  const randR = createPrng(seed ^ 0x464c5532);
  const pinkL = createPinkState();
  const pinkR = createPinkState();
  const bpL = createBiquad();
  const bpR = createBiquad();
  const flapRate = 11.5 + randL() * 4.5;

  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const sec = i / sr;
    const pL = nextPink(pinkL, randL() * 2 - 1);
    const pR = nextPink(pinkR, randR() * 2 - 1);

    const macro = Math.sin(Math.PI * t ** 0.85) ** 1.3;
    const pulse = 0.45 + 0.55 * Math.abs(Math.sin(TwoPi * flapRate * sec + 0.4 * Math.sin(TwoPi * 3.1 * sec)));
    const freqL = (520 + 1350 * pulse) * pitch;
    const freqR = (560 + 1280 * (1 - 0.35 * pulse)) * pitch;

    const sL = stepBandpass(bpL, pL, freqL, 1.65, sr);
    const sR = stepBandpass(bpR, pR, freqR, 1.65, sr);
    left[i] = Math.tanh(sL * macro * pulse * 2.2) * 0.72;
    right[i] = Math.tanh(sR * macro * (0.65 + 0.35 * pulse) * 2.2) * 0.72;
  }
  return fadeEnds([left, right], sr, 0.02, 0.05);
}

function renderPaperRustle(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.46, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const randL = createPrng(seed ^ 0x52555331);
  const randR = createPrng(seed ^ 0x52555332);
  const pinkL = createPinkState();
  const pinkR = createPinkState();
  const f1L = createBiquad();
  const f1R = createBiquad();
  const f2L = createBiquad();
  const f2R = createBiquad();
  const f3L = createBiquad();
  const f3R = createBiquad();

  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const wL = randL() * 2 - 1;
    const wR = randR() * 2 - 1;
    const pL = nextPink(pinkL, wL);
    const pR = nextPink(pinkR, wR);

    const swell = Math.sin(Math.PI * t) ** 1.15 * (0.62 + 0.38 * Math.sin(TwoPi * 2.5 * t + 0.8) ** 2);

    const aL = stepBandpass(f1L, pL, (700 + 260 * t) * pitch, 1.5, sr);
    const aR = stepBandpass(f1R, pR, (730 + 240 * t) * pitch, 1.5, sr);
    const bL = stepBandpass(f2L, pL, (1920 + 520 * Math.sin(Math.PI * t)) * pitch, 2.0, sr);
    const bR = stepBandpass(f2R, pR, (1860 + 560 * Math.sin(Math.PI * t)) * pitch, 2.0, sr);
    const cL = stepBandpass(f3L, wL, 4200 * pitch, 2.6, sr);
    const cR = stepBandpass(f3R, wR, 4350 * pitch, 2.6, sr);

    left[i] = Math.tanh((aL * 1.15 + bL * 0.95 + cL * 0.25) * swell * 1.45) * 0.72;
    right[i] = Math.tanh((aR * 1.15 + bR * 0.95 + cR * 0.25) * swell * 1.45) * 0.72;
  }
  return fadeEnds([left, right], sr, 0.015, 0.04);
}

function renderPaperTap(sr: number, seed: number, pitch: number, dur?: number): StereoBuffer {
  const n = makeFrames(sr, 0.11, dur);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const randL = createPrng(seed ^ 0x54415031);
  const randR = createPrng(seed ^ 0x54415032);
  const bpL = createBiquad();
  const bpR = createBiquad();
  let p1 = 0;
  let p2 = 0;

  for (let i = 0; i < n; i++) {
    const sec = i / sr;
    const f1 = clamp((185 + 75 * Math.exp(-sec * 55)) * pitch, 65, sr * 0.35);
    const f2 = clamp(425 * pitch, 120, sr * 0.4);
    p1 += (TwoPi * f1) / sr;
    p2 += (TwoPi * f2) / sr;

    const membrane = Math.sin(p1) * Math.exp(-sec * 42) * 0.68 + Math.sin(p2) * Math.exp(-sec * 78) * 0.3;
    const brushL = stepBandpass(bpL, randL() * 2 - 1, 2100 * pitch, 1.8, sr) * Math.exp(-sec * 145) * 0.48;
    const brushR = stepBandpass(bpR, randR() * 2 - 1, 2240 * pitch, 1.8, sr) * Math.exp(-sec * 145) * 0.48;

    left[i] = Math.tanh((membrane + brushL) * 1.05) * 0.76;
    right[i] = Math.tanh((membrane + brushR) * 1.05) * 0.76;
  }
  return fadeEnds([left, right], sr, 0.0008, 0.014);
}

/** 按纸张拟音预设 ID 合成确定性 48kHz 立体声拟音。 */
export function renderPaperPreset(preset: PaperPresetId, opts: PresetRenderOptions = {}): StereoBuffer {
  const sr = opts.sampleRate ?? BaseSfxSampleRate;
  const seed = opts.seed ?? 0x50415052;
  const pitch = clamp(opts.pitch ?? 1, 0.25, 4);
  const dur = opts.durationSeconds;

  switch (preset) {
    case 'paper-fold':
      return renderPaperFold(sr, seed, pitch, dur, false);
    case 'paper-unfold':
      return renderPaperFold(sr, seed, pitch, dur, true);
    case 'paper-snap':
      return renderPaperSnap(sr, seed, pitch, dur);
    case 'paper-flutter':
      return renderPaperFlutter(sr, seed, pitch, dur);
    case 'paper-rustle':
      return renderPaperRustle(sr, seed, pitch, dur);
    case 'paper-tap':
      return renderPaperTap(sr, seed, pitch, dur);
  }
}
