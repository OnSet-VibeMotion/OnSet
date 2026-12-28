/**
 * CC0 local foley pack validation and synthetic-control per-channel energy-matched swap.
 * Inspired by NVIDIA NVlabs/nanolize, Apache-2.0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { formatFixed } from '../gofmt';
import { encodePcm16Int16Wav, type ParsedPcm16Wav, parsePcm16Wav, radix2FftInPlace, sha256Hex } from './pcm_wav';

export const RequiredFoleyPackSampleRate = 48_000;
export const DefaultMaxFoleyPackBytes = 100 * 1024 * 1024;
const SixBands = [
  [20, 60],
  [60, 250],
  [250, 1000],
  [1000, 4000],
  [4000, 12000],
  [12000, 24000],
] as const;

export interface FoleyPackItem {
  id: string;
  kind: 'sound';
  class: 'CC0';
  file: string;
  what: string;
  source_url: string;
  licence: string;
  licence_quote: string;
  verified: string;
  sha256: string;
  bytes: number;
  pcm_sha256: string;
  samples: number;
  resolved_path: string;
  parsed: ParsedPcm16Wav;
}

export interface ValidatedFoleyPack {
  manifest_path: string;
  manifest_sha256: string;
  items: Map<string, FoleyPackItem>;
  total_bytes: number;
}

export interface FoleySwapEvent {
  start_sample: number;
  foley_id: string | null;
  event_id?: string;
}

export interface FoleySwapEdit {
  id: string;
  event_id?: string;
  start_sample: number;
  end_sample: number;
  clip_samples: number;
  gains: [number, number];
}

export interface FoleyBandShare {
  band: string;
  low_hz: number;
  high_hz: number;
  share: number;
}

export interface FoleyIntervalMetrics {
  rms_db: number;
  peak_db: number;
  attack_energy_share: number;
  bands: FoleyBandShare[];
}

export interface FoleyReplaceResult {
  wav: Buffer;
  sha256: string;
  control_sha256: string;
  replaced_count: number;
  edits: FoleySwapEdit[];
  comparison: {
    attack_window_ms: number;
    before: FoleyIntervalMetrics;
    after: FoleyIntervalMetrics;
  };
}

const round2 = (v: number): number => Number(formatFixed(v, 2));
const round4 = (v: number): number => Number(formatFixed(v, 4));
const toDb = (lin: number): number => (lin <= 1e-9 ? -120 : Math.max(-120, 20 * Math.log10(lin)));
const requiredText = (obj: Record<string, unknown>, key: string, id: string): string => {
  const val = obj[key];
  if (typeof val !== 'string' || !val.trim()) throw new Error(`foley pack 条目 ${id} 缺少非空字段 ${key}`);
  return val.trim();
};

export function loadFoleyPack(manifestPath: string, options: { maxTotalBytes?: number } = {}): ValidatedFoleyPack {
  const maxBytes = options.maxTotalBytes ?? DefaultMaxFoleyPackBytes;
  const resolved = path.resolve(manifestPath);
  if (!fs.existsSync(resolved) || fs.lstatSync(resolved).isSymbolicLink() || !fs.statSync(resolved).isFile()) {
    throw new Error(`foley pack MANIFEST 必须是普通文件且不能是符号链接：${manifestPath}`);
  }
  const manifestRaw = fs.readFileSync(resolved);
  const pinnedSha = sha256Hex(manifestRaw);
  const rootDir = fs.realpathSync(path.dirname(resolved));
  let parsedManifest: unknown;
  try {
    parsedManifest = JSON.parse(manifestRaw.toString('utf8'));
  } catch (err) {
    throw new Error(`foley pack MANIFEST 不是合法 JSON：${manifestPath}`, { cause: err });
  }
  if (!parsedManifest || typeof parsedManifest !== 'object' || Array.isArray(parsedManifest)) {
    throw new Error('foley pack MANIFEST 必须是 JSON 对象');
  }
  const itemsRaw = (parsedManifest as Record<string, unknown>).items;
  if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) throw new Error('foley pack MANIFEST.items 必须是非空数组');

  const items = new Map<string, FoleyPackItem>();
  const fileShas = new Set<string>();
  const pcmShas = new Set<string>();
  let totalBytes = 0;

  for (const raw of itemsRaw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('foley pack 条目必须是对象');
    const row = raw as Record<string, unknown>;
    const id = requiredText(row, 'id', String(row.id ?? '<unknown>'));
    if (items.has(id)) throw new Error(`foley pack 存在重复 ID：${id}`);
    if (row.kind !== 'sound' || row.class !== 'CC0') {
      throw new Error(`foley pack 条目 ${id} 必须声明 kind="sound" 且 class="CC0"`);
    }
    const relFile = requiredText(row, 'file', id);
    const what = requiredText(row, 'what', id);
    const sourceUrl = requiredText(row, 'source_url', id);
    const licence = requiredText(row, 'licence', id);
    const licenceQuote = requiredText(row, 'licence_quote', id);
    const verified = requiredText(row, 'verified', id);
    if (
      path.isAbsolute(relFile) ||
      relFile.split(/[\\/]+/).includes('..') ||
      path.extname(relFile).toLowerCase() !== '.wav'
    ) {
      throw new Error(`foley pack 条目 ${id} 的 file 必须是安全的相对 .wav 路径：${relFile}`);
    }
    const candidate = path.resolve(rootDir, relFile);
    if (!fs.existsSync(candidate) || fs.lstatSync(candidate).isSymbolicLink()) {
      throw new Error(`foley pack 条目 ${id} 缺失或是符号链接：${relFile}`);
    }
    const realFile = fs.realpathSync(candidate);
    const relCheck = path.relative(rootDir, realFile);
    if (relCheck === '..' || relCheck.startsWith(`..${path.sep}`) || path.isAbsolute(relCheck)) {
      throw new Error(`foley pack 条目 ${id} 越出清单目录：${relFile}`);
    }
    const wavBytes = fs.readFileSync(realFile);
    const fileSha = sha256Hex(wavBytes);
    if (row.bytes !== undefined && row.bytes !== wavBytes.length) {
      throw new Error(`foley pack 条目 ${id} 字节数不符：期望 ${String(row.bytes)}，实得 ${wavBytes.length}`);
    }
    if (row.sha256 !== undefined && row.sha256 !== fileSha) {
      throw new Error(`foley pack 条目 ${id} sha256 不匹配`);
    }
    if (fileShas.has(fileSha)) throw new Error(`foley pack 存在重复音频文件 SHA-256：${id}`);
    totalBytes += wavBytes.length;
    if (totalBytes > maxBytes) throw new Error(`foley pack 总体积超出上限（${maxBytes} 字节）`);
    const parsed = parsePcm16Wav(wavBytes, id);
    if (parsed.sample_rate !== RequiredFoleyPackSampleRate || parsed.channels !== 1 || parsed.bit_depth !== 16) {
      throw new Error(
        `foley pack 条目 ${id} 必须是 48 kHz 16-bit mono PCM WAV（收到 ${parsed.sample_rate}Hz/${parsed.bit_depth}bit/${parsed.channels}ch）`,
      );
    }
    let nonZero = false;
    for (let i = 0; i < parsed.channel_data[0]!.length; i++) {
      if (parsed.channel_data[0]![i] !== 0) {
        nonZero = true;
        break;
      }
    }
    if (!nonZero) throw new Error(`foley pack 条目 ${id} 为全静音，禁止入库`);
    if (pcmShas.has(parsed.pcm_sha256)) {
      throw new Error(`foley pack 存在重复 PCM SHA-256（同一波形不能挂两个 ID）：${id}`);
    }
    fileShas.add(fileSha);
    pcmShas.add(parsed.pcm_sha256);
    items.set(id, {
      id,
      kind: 'sound',
      class: 'CC0',
      file: relFile,
      what,
      source_url: sourceUrl,
      licence,
      licence_quote: licenceQuote,
      verified,
      sha256: fileSha,
      bytes: wavBytes.length,
      pcm_sha256: parsed.pcm_sha256,
      samples: parsed.frames,
      resolved_path: realFile,
      parsed,
    });
  }
  if (sha256Hex(fs.readFileSync(resolved)) !== pinnedSha) {
    throw new Error('foley pack MANIFEST 在校验期间发生变化');
  }
  return { manifest_path: resolved, manifest_sha256: pinnedSha, items, total_bytes: totalBytes };
}

function measureIntervals(
  left: Int16Array,
  right: Int16Array,
  windows: readonly (readonly [number, number])[],
  sampleRate: number,
  attackSamples: number,
): FoleyIntervalMetrics {
  const totalLen = windows.reduce((sum, [a, b]) => sum + Math.max(0, b - a), 0);
  const maskedL = new Float64Array(left.length);
  const maskedR = new Float64Array(right.length);
  let totalPower = 0;
  let earlyPower = 0;
  let peak = 0;
  for (const [a, b] of windows) {
    const attackEnd = Math.min(b, a + attackSamples);
    for (let i = a; i < b; i++) {
      const l = left[i]! / 32768;
      const r = right[i]! / 32768;
      maskedL[i] = l;
      maskedR[i] = r;
      const p = l * l + r * r;
      totalPower += p;
      if (i < attackEnd) earlyPower += p;
      const mag = Math.max(Math.abs(l), Math.abs(r));
      if (mag > peak) peak = mag;
    }
  }
  const size = 2048;
  const bandEnergy = new Float64Array(SixBands.length);
  const real = new Float64Array(size);
  const imag = new Float64Array(size);
  const hann = new Float64Array(size);
  for (let i = 0; i < size; i++) hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
  for (const [a, b] of windows) {
    for (let pos = a; pos < b; pos += size) {
      real.fill(0);
      imag.fill(0);
      const stop = Math.min(b, pos + size);
      for (let i = pos; i < stop; i++) {
        real[i - pos] = (maskedL[i]! + maskedR[i]!) * 0.5 * hann[i - pos]!;
      }
      radix2FftInPlace(real, imag);
      for (let bin = 0; bin <= size / 2; bin++) {
        const hz = (bin * sampleRate) / size;
        const p = real[bin]! * real[bin]! + imag[bin]! * imag[bin]!;
        for (let bi = 0; bi < SixBands.length; bi++) {
          const [lo, hi] = SixBands[bi]!;
          if (hz >= lo && (hz < hi || (bi === SixBands.length - 1 && hz <= hi))) {
            bandEnergy[bi] = bandEnergy[bi]! + p;
            break;
          }
        }
      }
    }
  }
  let bandTotal = 0;
  for (let bi = 0; bi < bandEnergy.length; bi++) bandTotal += bandEnergy[bi]!;
  const bands: FoleyBandShare[] = SixBands.map(([lo, hi], bi) => ({
    band: `${lo}-${hi}`,
    low_hz: lo,
    high_hz: hi,
    share: bandTotal > 0 ? round4(bandEnergy[bi]! / bandTotal) : 0,
  }));
  const rms = totalLen > 0 ? Math.sqrt(totalPower / (2 * totalLen)) : 0;
  return {
    rms_db: round2(toDb(rms)),
    peak_db: round2(toDb(peak)),
    attack_energy_share: totalPower > 0 ? round4(earlyPower / totalPower) : 0,
    bands,
  };
}

export function replaceFoleyEventsEnergyMatched(
  controlWav: Buffer,
  events: readonly FoleySwapEvent[],
  pack: ValidatedFoleyPack,
  options: { attackWindowMs?: number } = {},
): FoleyReplaceResult {
  const control = parsePcm16Wav(controlWav, 'control');
  if (control.sample_rate !== RequiredFoleyPackSampleRate || (control.channels !== 1 && control.channels !== 2)) {
    throw new Error(`控制音轨必须是 48 kHz 16-bit mono/stereo PCM WAV`);
  }
  const attackWindowMs = options.attackWindowMs ?? 20;
  const attackSamples = Math.max(1, Math.round((control.sample_rate * attackWindowMs) / 1000));
  const controlL = control.channel_data[0]!;
  const controlR = control.channels === 2 ? control.channel_data[1]! : controlL;
  const outL = new Int16Array(controlL);
  const outR = new Int16Array(controlR);
  const sorted = [...events].sort((a, b) => a.start_sample - b.start_sample);
  const usedIds = new Set<string>();
  const edits: FoleySwapEdit[] = [];
  const windows: Array<[number, number]> = [];
  for (let i = 0; i < sorted.length; i++) {
    const ev = sorted[i]!;
    if (ev.foley_id === null) continue;
    const item = pack.items.get(ev.foley_id);
    if (!item) throw new Error(`未在 foley pack 中找到 ID：${ev.foley_id}`);
    if (usedIds.has(ev.foley_id)) throw new Error(`foley ID 不能在一次替换中重复使用：${ev.foley_id}`);
    const a = ev.start_sample;
    const b = i + 1 < sorted.length ? sorted[i + 1]!.start_sample : control.frames;
    if (a < 0 || a >= control.frames || b <= a) {
      throw new Error(`foley 事件 ${ev.foley_id} 的时间区间无效：[${a}, ${b})`);
    }
    const clip = item.parsed.channel_data[0]!;
    if (clip.length > b - a) {
      throw new Error(`foley 录音 ${ev.foley_id}（${clip.length} 采样）超出事件区间（${b - a} 采样）`);
    }
    let eL = 0;
    let eR = 0;
    for (let k = a; k < b; k++) {
      eL += controlL[k]! * controlL[k]!;
      eR += controlR[k]! * controlR[k]!;
    }
    if (eL + eR <= 0) throw new Error(`foley 事件 ${ev.foley_id} 对应的控制音轨区间为静音`);
    let clipEnergy = 0;
    for (let k = 0; k < clip.length; k++) clipEnergy += clip[k]! * clip[k]!;
    if (clipEnergy <= 0) throw new Error(`foley 录音 ${ev.foley_id} 能量为零`);
    const gainL = Math.sqrt(eL / clipEnergy);
    const gainR = Math.sqrt(eR / clipEnergy);
    const hitL = new Int16Array(clip.length);
    const hitR = new Int16Array(clip.length);
    let hasNonZero = false;
    for (let k = 0; k < clip.length; k++) {
      const sL = Math.round(clip[k]! * gainL);
      const sR = Math.round(clip[k]! * gainR);
      if (!Number.isFinite(sL) || !Number.isFinite(sR) || sL < -32768 || sL > 32767 || sR < -32768 || sR > 32767) {
        throw new Error(`foley 录音 ${ev.foley_id} 能量匹配后超出 16-bit 动态范围，请降低控制音轨电平`);
      }
      if (sL !== 0 || sR !== 0) hasNonZero = true;
      hitL[k] = sL;
      hitR[k] = sR;
    }
    if (!hasNonZero) throw new Error(`foley 录音 ${ev.foley_id} 能量匹配后量化为全静音`);
    outL.fill(0, a, b);
    outR.fill(0, a, b);
    outL.set(hitL, a);
    outR.set(hitR, a);
    usedIds.add(ev.foley_id);
    windows.push([a, b]);
    edits.push({
      id: ev.foley_id,
      ...(ev.event_id ? { event_id: ev.event_id } : {}),
      start_sample: a,
      end_sample: b,
      clip_samples: clip.length,
      gains: [Number(gainL.toFixed(6)), Number(gainR.toFixed(6))],
    });
  }
  const outWav = encodePcm16Int16Wav([outL, outR], control.sample_rate);
  return {
    wav: outWav,
    sha256: sha256Hex(outWav),
    control_sha256: sha256Hex(controlWav),
    replaced_count: edits.length,
    edits,
    comparison: {
      attack_window_ms: attackWindowMs,
      before: measureIntervals(controlL, controlR, windows, control.sample_rate, attackSamples),
      after: measureIntervals(outL, outR, windows, control.sample_rate, attackSamples),
    },
  };
}
