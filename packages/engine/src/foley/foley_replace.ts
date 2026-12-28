/**
 * CC0 local foley pack validation and synthetic-control per-channel energy-matched swap.
 * Inspired by NVIDIA NVlabs/nanolize, Apache-2.0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { goRound } from '../gofmt';
import {
  buildEventSwapSummary,
  energyMatchEventClip,
  type FoleyBandShare,
  type FoleyIntervalMetrics,
  type FoleyPackSwapSummary,
  type FoleySwapComparison,
  type FoleySwapEdit,
  floatStereoToInt16,
  measureIntervals,
} from './foley_replace_dsp';
import { encodePcm16Int16Wav, type ParsedPcm16Wav, parsePcm16Wav, sha256Hex } from './pcm_wav';

export {
  buildEventSwapSummary,
  energyMatchEventClip,
  type FoleyBandShare,
  type FoleyIntervalMetrics,
  type FoleyPackSwapSummary,
  type FoleySwapComparison,
  type FoleySwapEdit,
  floatStereoToInt16,
  measureIntervals,
};

export const RequiredFoleyPackSampleRate = 48_000;
export const DefaultMaxFoleyPackBytes = 100 * 1024 * 1024;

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

export interface FoleyReplaceResult {
  wav: Buffer;
  sha256: string;
  control_sha256: string;
  replaced_count: number;
  edits: FoleySwapEdit[];
  comparison: FoleySwapComparison;
}

const requiredText = (obj: Record<string, unknown>, key: string, id: string): string => {
  const val = obj[key];
  if (typeof val !== 'string' || !val.trim()) throw new Error(`foley pack 条目 ${id} 缺少非空字段 ${key}`);
  return val.trim();
};

/** Read a regular file through an open fd while enforcing remaining byte budget before full allocation. */
function readFileBounded(realFile: string, remainingBytes: number, maxTotalBytes: number): Buffer {
  const fd = fs.openSync(realFile, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error(`foley pack 文件不是普通文件：${realFile}`);
    if (stat.size > remainingBytes) throw new Error(`foley pack 总体积超出上限（${maxTotalBytes} 字节）`);
    const chunks: Buffer[] = [];
    let readTotal = 0;
    const bufSize = 64 * 1024;
    while (true) {
      const toRead = Math.min(bufSize, remainingBytes - readTotal + 1);
      if (toRead <= 0) throw new Error(`foley pack 总体积超出上限（${maxTotalBytes} 字节）`);
      const chunk = Buffer.allocUnsafe(toRead);
      const bytesRead = fs.readSync(fd, chunk, 0, toRead, null);
      if (bytesRead === 0) break;
      readTotal += bytesRead;
      if (readTotal > remainingBytes) throw new Error(`foley pack 总体积超出上限（${maxTotalBytes} 字节）`);
      chunks.push(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
    return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, readTotal);
  } finally {
    fs.closeSync(fd);
  }
}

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
    const wavBytes = readFileBounded(realFile, maxBytes - totalBytes, maxBytes);
    const fileSha = sha256Hex(wavBytes);
    if (row.bytes !== undefined && row.bytes !== wavBytes.length) {
      throw new Error(`foley pack 条目 ${id} 字节数不符：期望 ${String(row.bytes)}，实得 ${wavBytes.length}`);
    }
    if (row.sha256 !== undefined && row.sha256 !== fileSha) {
      throw new Error(`foley pack 条目 ${id} sha256 不匹配`);
    }
    if (fileShas.has(fileSha)) throw new Error(`foley pack 存在重复音频文件 SHA-256：${id}`);
    totalBytes += wavBytes.length;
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

export function replaceFoleyEventsEnergyMatched(
  controlWav: Buffer,
  events: readonly FoleySwapEvent[],
  pack: ValidatedFoleyPack,
  options: { attackWindowMs?: number; eventControls?: readonly (Buffer | undefined)[] } = {},
): FoleyReplaceResult {
  const control = parsePcm16Wav(controlWav, 'control');
  if (control.sample_rate !== RequiredFoleyPackSampleRate || (control.channels !== 1 && control.channels !== 2)) {
    throw new Error(`控制音轨必须是 48 kHz 16-bit mono/stereo PCM WAV`);
  }
  const attackWindowMs = options.attackWindowMs ?? 20;
  const attackSamples = Math.max(1, goRound((control.sample_rate * attackWindowMs) / 1000));
  const controlL = control.channel_data[0]!;
  const controlR = control.channels === 2 ? control.channel_data[1]! : controlL;
  const outL = new Int16Array(controlL);
  const outR = new Int16Array(controlR);
  const indexed = events.map((ev, origIdx) => ({ ev, origIdx }));
  const sorted = [...indexed].sort((a, b) => a.ev.start_sample - b.ev.start_sample);
  const usedIds = new Set<string>();
  const edits: FoleySwapEdit[] = [];
  const windows: Array<[number, number]> = [];
  const useEventControls = Boolean(options.eventControls);
  const hasSameStart = sorted.some(
    (entry, idx) =>
      entry.ev.foley_id !== null &&
      ((idx > 0 && sorted[idx - 1]!.ev.start_sample === entry.ev.start_sample) ||
        (idx + 1 < sorted.length && sorted[idx + 1]!.ev.start_sample === entry.ev.start_sample)),
  );
  if (hasSameStart && !useEventControls) {
    throw new Error('同帧叠加事件需要独立事件控制信号，请使用 renderFoleyBed({ foley_pack }) 或传入 eventControls');
  }
  const sumL = useEventControls ? new Float64Array(control.frames) : null;
  const sumR = useEventControls ? new Float64Array(control.frames) : null;
  const pairBuffers: Array<{ beforeL: Int16Array; beforeR: Int16Array; afterL: Int16Array; afterR: Int16Array }> = [];
  for (let i = 0; i < sorted.length; i++) {
    const { ev, origIdx } = sorted[i]!;
    const a = ev.start_sample;
    if (useEventControls && sumL && sumR) {
      const stemBuf = options.eventControls?.[origIdx];
      if (!stemBuf) {
        if (ev.foley_id !== null) throw new Error(`foley 事件 ${ev.foley_id} 缺少独立控制信号`);
        continue;
      }
      const stem = parsePcm16Wav(stemBuf, ev.event_id ?? `event-${origIdx}`);
      const sL = stem.channel_data[0]!;
      const sR = stem.channels >= 2 ? stem.channel_data[1]! : sL;
      if (ev.foley_id === null) {
        for (let k = 0; k < sL.length && a + k < control.frames; k++) {
          sumL[a + k] = sumL[a + k]! + sL[k]!;
          sumR[a + k] = sumR[a + k]! + sR[k]!;
        }
        continue;
      }
      const item = pack.items.get(ev.foley_id);
      if (!item) throw new Error(`未在 foley pack 中找到 ID：${ev.foley_id}`);
      if (usedIds.has(ev.foley_id)) throw new Error(`foley ID 不能在一次替换中重复使用：${ev.foley_id}`);
      const clip = item.parsed.channel_data[0]!;
      if (a < 0 || a >= control.frames || clip.length > control.frames - a) {
        throw new Error(`foley 录音 ${ev.foley_id}（${clip.length} 采样）超出事件区间（${control.frames - a} 采样）`);
      }
      const matched = energyMatchEventClip(sL, sR, clip, ev.foley_id, 0, sL.length);
      for (let k = 0; k < clip.length; k++) {
        sumL[a + k] = sumL[a + k]! + matched.hitL[k]!;
        sumR[a + k] = sumR[a + k]! + matched.hitR[k]!;
      }
      usedIds.add(ev.foley_id);
      pairBuffers.push({ beforeL: sL, beforeR: sR, afterL: matched.hitL, afterR: matched.hitR });
      edits.push({
        id: ev.foley_id,
        ...(ev.event_id ? { event_id: ev.event_id } : {}),
        start_sample: a,
        end_sample: a + Math.max(sL.length, clip.length),
        clip_samples: clip.length,
        gains: matched.gains,
      });
      continue;
    }
    if (ev.foley_id === null) continue;
    const item = pack.items.get(ev.foley_id);
    if (!item) throw new Error(`未在 foley pack 中找到 ID：${ev.foley_id}`);
    if (usedIds.has(ev.foley_id)) throw new Error(`foley ID 不能在一次替换中重复使用：${ev.foley_id}`);
    const b = i + 1 < sorted.length ? sorted[i + 1]!.ev.start_sample : control.frames;
    if (a < 0 || a >= control.frames || b <= a) {
      throw new Error(`foley 事件 ${ev.foley_id} 的时间区间无效：[${a}, ${b})`);
    }
    const clip = item.parsed.channel_data[0]!;
    if (clip.length > b - a) {
      throw new Error(`foley 录音 ${ev.foley_id}（${clip.length} 采样）超出事件区间（${b - a} 采样）`);
    }
    const matched = energyMatchEventClip(controlL, controlR, clip, ev.foley_id, a, b);
    outL.fill(0, a, b);
    outR.fill(0, a, b);
    outL.set(matched.hitL, a);
    outR.set(matched.hitR, a);
    usedIds.add(ev.foley_id);
    windows.push([a, b]);
    edits.push({
      id: ev.foley_id,
      ...(ev.event_id ? { event_id: ev.event_id } : {}),
      start_sample: a,
      end_sample: b,
      clip_samples: clip.length,
      gains: matched.gains,
    });
  }
  if (useEventControls && sumL && sumR) {
    for (let i = 0; i < control.frames; i++) {
      const vL = goRound(sumL[i]!);
      const vR = goRound(sumR[i]!);
      if (vL < -32768 || vL > 32767 || vR < -32768 || vR > 32767) {
        throw new Error('同帧事件叠加后超出 16-bit 动态范围，请降低控制音轨电平');
      }
      outL[i] = vL;
      outR[i] = vR;
    }
    const summary = buildEventSwapSummary(
      pack.manifest_path,
      pack.manifest_sha256,
      edits,
      pairBuffers,
      control.sample_rate,
      attackWindowMs,
    );
    const outWav = encodePcm16Int16Wav([outL, outR], control.sample_rate);
    return {
      wav: outWav,
      sha256: sha256Hex(outWav),
      control_sha256: sha256Hex(controlWav),
      replaced_count: edits.length,
      edits,
      comparison: summary.comparison,
    };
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
