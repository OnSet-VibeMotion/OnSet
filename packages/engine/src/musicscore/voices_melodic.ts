/**
 * 离线旋律/和声合成音色库（@onset/engine/musicscore）：
 * bass / sub / keys / epiano / pad / pluck（Karplus-Strong 物理拨弦）/ arp / bell（非谐波 FM 钟琴）。
 * 100% 洁净室纯 TypeScript，确定性合成，零 Math.random。
 */
import type { StereoBuffer } from '../foley';
import { goRound } from '../gofmt';
import { adsrEnvelope, blepPulse, blepSaw } from './dsp';
import { midiToFreq } from './theory';
import type { InstrumentId } from './types';

export interface MelodicVoiceParams {
  instrument: InstrumentId;
  midiNotes: readonly number[];
  startSample: number;
  gateDurSec: number;
  velocity: number;
  sampleRate: number;
  rng: () => number;
  attack?: number | null;
  release?: number | null;
}

/** 单极低通状态更新（用于减法合成器滤波包络扫频）。 */
function onePoleAlpha(cutoffHz: number, sr: number): number {
  const fc = Math.max(40, Math.min(sr * 0.45, cutoffHz));
  return 1 - Math.exp((-2 * Math.PI * fc) / sr);
}

/** 减法合成贝斯：PolyBLEP 锯齿波 + 子低频正弦 + 滤波起音包络。 */
function renderBass(bus: StereoBuffer, freq: number, p: MelodicVoiceParams, gainScale: number): void {
  const sr = p.sampleRate;
  const atk = p.attack ?? 0.005;
  const rel = p.release ?? 0.08;
  const totalLen = goRound((p.gateDurSec + rel) * sr);
  const dt = freq / sr;
  const [l, r] = bus;
  let phase = 0;
  let lp = 0;

  for (let i = 0; i < totalLen; i++) {
    const idx = p.startSample + i;
    if (idx < 0 || idx >= l.length) continue;
    const t = i / sr;
    const env = adsrEnvelope(t, p.gateDurSec, atk, 0.14, 0.68, rel);
    if (env <= 1e-6) continue;
    phase = (phase + dt) % 1;
    const saw = blepSaw(phase, dt);
    const sub = Math.sin(2 * Math.PI * phase);
    const cutoff = Math.min(2800, freq * (2.2 + 5.5 * Math.exp(-t * 10)));
    lp += onePoleAlpha(cutoff, sr) * (saw - lp);
    const sample = Math.tanh((0.58 * sub + 0.52 * lp) * 1.15) * env * p.velocity * gainScale;
    l[idx] = l[idx]! + sample;
    r[idx] = r[idx]! + sample;
  }
}

/** 纯净超低音 Sub：正弦基波 + 极轻微二次暖饱和，稳住底盘。 */
function renderSub(bus: StereoBuffer, freq: number, p: MelodicVoiceParams, gainScale: number): void {
  const sr = p.sampleRate;
  const atk = p.attack ?? 0.012;
  const rel = p.release ?? 0.1;
  const totalLen = goRound((p.gateDurSec + rel) * sr);
  const dt = freq / sr;
  const [l, r] = bus;
  let phase = 0;

  for (let i = 0; i < totalLen; i++) {
    const idx = p.startSample + i;
    if (idx < 0 || idx >= l.length) continue;
    const t = i / sr;
    const env = adsrEnvelope(t, p.gateDurSec, atk, 0.08, 0.88, rel);
    if (env <= 1e-6) continue;
    phase = (phase + dt) % 1;
    const s = Math.sin(2 * Math.PI * phase);
    const warm = s + 0.08 * Math.sin(4 * Math.PI * phase);
    const val = warm * env * p.velocity * gainScale * 0.92;
    l[idx] = l[idx]! + val;
    r[idx] = r[idx]! + val;
  }
}

/** FM 电钢 / 温暖键盘（epiano / keys）：基波载波 + 高频音叉瞬态调制 + 立体声轻微展宽。 */
function renderKeys(
  bus: StereoBuffer,
  freq: number,
  p: MelodicVoiceParams,
  gainScale: number,
  stereoBias: number,
): void {
  const sr = p.sampleRate;
  const isEpiano = p.instrument === 'epiano';
  const atk = p.attack ?? (isEpiano ? 0.006 : 0.004);
  const rel = p.release ?? (isEpiano ? 0.32 : 0.25);
  const totalLen = goRound((p.gateDurSec + rel) * sr);
  const [l, r] = bus;
  const tineRatio = isEpiano ? 7.0 : 3.0;
  const bodyRatio = 2.0;

  for (let i = 0; i < totalLen; i++) {
    const idx = p.startSample + i;
    if (idx < 0 || idx >= l.length) continue;
    const t = i / sr;
    const env = adsrEnvelope(t, p.gateDurSec, atk, isEpiano ? 0.45 : 0.35, isEpiano ? 0.48 : 0.42, rel);
    if (env <= 1e-6) continue;
    const w = 2 * Math.PI * freq * t;
    const tineIdx = (isEpiano ? 0.72 : 0.95) * Math.exp(-t * (isEpiano ? 12 : 16));
    const bodyIdx = (isEpiano ? 0.45 : 0.65) * Math.exp(-t * 4.5);
    const carrier = Math.sin(w + tineIdx * Math.sin(w * tineRatio) + bodyIdx * Math.sin(w * bodyRatio));
    const harmonic = 0.16 * Math.sin(w * 2) * Math.exp(-t * 6);
    const trem = isEpiano ? 1 + 0.06 * Math.sin(2 * Math.PI * 3.8 * t) : 1;
    const val = (carrier + harmonic) * env * trem * p.velocity * gainScale * 0.72;
    l[idx] = l[idx]! + val * (1 - Math.max(0, stereoBias) * 0.25);
    r[idx] = r[idx]! + val * (1 - Math.max(0, -stereoBias) * 0.25);
  }
}

/** 宽广立体声 4 声部失谐铺底 Pad：缓慢起音 + 温暖低通滤波 + 平滑释放。 */
function renderPad(bus: StereoBuffer, freq: number, p: MelodicVoiceParams, gainScale: number): void {
  const sr = p.sampleRate;
  const atk = p.attack ?? Math.min(0.45, Math.max(0.08, p.gateDurSec * 0.28));
  const rel = p.release ?? 0.55;
  const totalLen = goRound((p.gateDurSec + rel) * sr);
  const [l, r] = bus;
  const detunes = [-0.0045, -0.0015, 0.0015, 0.0045];
  const phases = new Float64Array(4);
  const dts = detunes.map((d) => (freq * (1 + d)) / sr);
  let lpL = 0;
  let lpR = 0;

  for (let i = 0; i < totalLen; i++) {
    const idx = p.startSample + i;
    if (idx < 0 || idx >= l.length) continue;
    const t = i / sr;
    const env = adsrEnvelope(t, p.gateDurSec, atk, 0.35, 0.78, rel);
    if (env <= 1e-6) continue;
    let sumL = 0;
    let sumR = 0;
    for (let v = 0; v < 4; v++) {
      phases[v] = (phases[v]! + dts[v]!) % 1;
      const w = 0.65 * blepSaw(phases[v]!, dts[v]!) + 0.35 * Math.sin(2 * Math.PI * phases[v]!);
      if (v % 2 === 0) {
        sumL += w * 0.62;
        sumR += w * 0.38;
      } else {
        sumL += w * 0.38;
        sumR += w * 0.62;
      }
    }
    const alpha = onePoleAlpha(1150 + 550 * Math.sin(2 * Math.PI * 0.25 * t), sr);
    lpL += alpha * (sumL * 0.5 - lpL);
    lpR += alpha * (sumR * 0.5 - lpR);
    const g = env * p.velocity * gainScale * 0.52;
    l[idx] = l[idx]! + lpL * g;
    r[idx] = r[idx]! + lpR * g;
  }
}

/** Karplus-Strong 物理建模拨弦（pluck）：确定性噪声激励 + 分数延迟波导 + 阻尼低通。 */
function renderPluck(
  bus: StereoBuffer,
  freq: number,
  p: MelodicVoiceParams,
  gainScale: number,
  stereoBias: number,
): void {
  const sr = p.sampleRate;
  const durSec = Math.max(0.15, Math.min(2.5, p.gateDurSec + (p.release ?? 0.22)));
  const len = goRound(durSec * sr);
  const period = Math.max(4, sr / Math.max(40, freq));
  const delayLen = Math.floor(period);
  const frac = period - delayLen;
  const line = new Float64Array(delayLen + 2);

  // 确定性带低通预处理拨弦激励（均值归零，杜绝直流）
  let mean = 0;
  for (let i = 0; i < delayLen; i++) {
    const v = (p.rng() * 2 - 1) * 0.7 + 0.3 * Math.sin((2 * Math.PI * i) / delayLen);
    line[i] = v;
    mean += v;
  }
  mean /= delayLen;
  for (let i = 0; i < delayLen; i++) line[i] = line[i]! - mean;

  const damp = 0.992;
  const [l, r] = bus;
  let writeIdx = 0;
  let prevSample = 0;
  const fadeOutSamples = Math.min(len, goRound(0.04 * sr));

  for (let i = 0; i < len; i++) {
    const idx = p.startSample + i;
    const nextIdx = (writeIdx + 1) % delayLen;
    const cur = line[writeIdx]!;
    const nxt = line[nextIdx]!;
    const interp = cur * (1 - frac) + nxt * frac;
    const filtered = damp * 0.5 * (interp + prevSample);
    prevSample = interp;
    line[writeIdx] = filtered;
    writeIdx = nextIdx;

    if (idx < 0 || idx >= l.length) continue;
    const atk = i < 48 ? i / 48 : 1;
    const tail = i > len - fadeOutSamples ? (len - i) / Math.max(1, fadeOutSamples) : 1;
    const val = filtered * atk * tail * p.velocity * gainScale * 0.78;
    l[idx] = l[idx]! + val * (1 - Math.max(0, stereoBias) * 0.32);
    r[idx] = r[idx]! + val * (1 - Math.max(0, -stereoBias) * 0.32);
  }
}

/** 紧凑明亮琶音合成主音（arp）：脉宽脉冲 + 锯齿波 + 快速滤波包络。 */
function renderArp(
  bus: StereoBuffer,
  freq: number,
  p: MelodicVoiceParams,
  gainScale: number,
  stereoBias: number,
): void {
  const sr = p.sampleRate;
  const atk = p.attack ?? 0.003;
  const rel = p.release ?? 0.14;
  const totalLen = goRound((p.gateDurSec + rel) * sr);
  const dt = freq / sr;
  const dt2 = (freq * 1.003) / sr;
  const [l, r] = bus;
  let ph1 = 0;
  let ph2 = 0;
  let lp = 0;

  for (let i = 0; i < totalLen; i++) {
    const idx = p.startSample + i;
    if (idx < 0 || idx >= l.length) continue;
    const t = i / sr;
    const env = adsrEnvelope(t, p.gateDurSec, atk, 0.12, 0.35, rel);
    if (env <= 1e-6) continue;
    ph1 = (ph1 + dt) % 1;
    ph2 = (ph2 + dt2) % 1;
    const osc = 0.55 * blepPulse(ph1, dt, 0.32) + 0.45 * blepSaw(ph2, dt2);
    const cutoff = Math.min(7200, freq * (2.5 + 8.5 * Math.exp(-t * 16)));
    lp += onePoleAlpha(cutoff, sr) * (osc - lp);
    const val = lp * env * p.velocity * gainScale * 0.62;
    l[idx] = l[idx]! + val * (1 - Math.max(0, stereoBias) * 0.38);
    r[idx] = r[idx]! + val * (1 - Math.max(0, -stereoBias) * 0.38);
  }
}

/** 晶莹非谐波 FM 钟琴 / 风铃（bell）。 */
function renderBell(
  bus: StereoBuffer,
  freq: number,
  p: MelodicVoiceParams,
  gainScale: number,
  stereoBias: number,
): void {
  const sr = p.sampleRate;
  const durSec = Math.max(0.25, Math.min(3.0, p.gateDurSec + (p.release ?? 0.75)));
  const len = goRound(durSec * sr);
  const [l, r] = bus;

  for (let i = 0; i < len; i++) {
    const idx = p.startSample + i;
    if (idx < 0 || idx >= l.length) continue;
    const t = i / sr;
    const atk = Math.min(1, t / (p.attack ?? 0.002));
    const env = atk * Math.exp(-t * (3.8 / durSec));
    const w = 2 * Math.PI * freq * t;
    const mod1 = 1.65 * Math.exp(-t * 7.5) * Math.sin(w * 2.756);
    const mod2 = 0.45 * Math.exp(-t * 14) * Math.sin(w * 5.404);
    const tone = Math.sin(w + mod1 + mod2) + 0.2 * Math.sin(w * 2) * Math.exp(-t * 11);
    const val = tone * env * p.velocity * gainScale * 0.55;
    l[idx] = l[idx]! + val * (1 - Math.max(0, stereoBias) * 0.35);
    r[idx] = r[idx]! + val * (1 - Math.max(0, -stereoBias) * 0.35);
  }
}

/** 统一分发旋律与和声乐器事件渲染（多音和弦自动归一化防叠加过载并做轻微声场展开）。 */
export function renderMelodicEvent(bus: StereoBuffer, p: MelodicVoiceParams): void {
  const count = p.midiNotes.length;
  if (count === 0) return;
  const gainScale = 1 / Math.sqrt(count);
  for (let nIdx = 0; nIdx < count; nIdx++) {
    const freq = midiToFreq(p.midiNotes[nIdx]!);
    const stereoBias = count <= 1 ? 0 : (nIdx / (count - 1)) * 2 - 1;
    switch (p.instrument) {
      case 'bass':
        renderBass(bus, freq, p, gainScale);
        break;
      case 'sub':
        renderSub(bus, freq, p, gainScale);
        break;
      case 'keys':
      case 'epiano':
        renderKeys(bus, freq, p, gainScale, stereoBias);
        break;
      case 'pad':
        renderPad(bus, freq, p, gainScale);
        break;
      case 'pluck':
        renderPluck(bus, freq, p, gainScale, stereoBias);
        break;
      case 'arp':
        renderArp(bus, freq, p, gainScale, stereoBias);
        break;
      case 'bell':
        renderBell(bus, freq, p, gainScale, stereoBias);
        break;
      default:
        break;
    }
  }
}
