/**
 * Shared pure-Node 16-bit PCM WAV codec, radix-2 FFT, and acoustic helpers for foley audit/swap/sheet.
 * Inspired by NVIDIA NVlabs/nanolize, Apache-2.0.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

export interface ParsedPcm16Wav {
  sample_rate: number;
  channels: number;
  bit_depth: number;
  frames: number;
  pcm_sha256: string;
  interleaved: Int16Array;
  channel_data: Int16Array[];
}

export const sha256Hex = (data: Uint8Array): string => crypto.createHash('sha256').update(data).digest('hex');

export function parsePcm16Wav(buf: Buffer, label = 'wav'): ParsedPcm16Wav {
  if (
    buf.length < 12 ||
    buf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buf.subarray(8, 12).toString('ascii') !== 'WAVE'
  ) {
    throw new Error(`${label}: 无效的 RIFF/WAVE 文件头`);
  }
  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let hasFmt = false;
  let dataStart = -1;
  let dataSize = 0;
  for (let pos = 12; pos + 8 <= buf.length; ) {
    const tag = buf.subarray(pos, pos + 4).toString('ascii');
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (body + size > buf.length) throw new Error(`${label}: WAV 块 ${tag} 越界或文件被截断`);
    if (tag === 'fmt ' && size >= 16) {
      format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
      hasFmt = true;
    } else if (tag === 'data') {
      dataStart = body;
      dataSize = size;
      break;
    }
    pos = body + size + (size & 1);
  }
  if (!hasFmt || dataStart < 0) throw new Error(`${label}: 缺少 fmt 或 data 块`);
  if (format !== 1 || bits !== 16 || channels < 1 || sampleRate < 1) {
    throw new Error(`${label}: 仅支持 16-bit Linear PCM WAV（收到 format=${format}, bits=${bits}, ch=${channels}）`);
  }
  const frameBytes = channels * 2;
  if (dataSize === 0 || dataSize % frameBytes !== 0) {
    throw new Error(`${label}: PCM data 长度 (${dataSize}) 不是帧字节数 (${frameBytes}) 的正整数倍`);
  }
  const frames = dataSize / frameBytes;
  const interleaved = new Int16Array(frames * channels);
  const channelData = Array.from({ length: channels }, () => new Int16Array(frames));
  let off = dataStart;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const sample = buf.readInt16LE(off);
      off += 2;
      interleaved[i * channels + c] = sample;
      channelData[c]![i] = sample;
    }
  }
  return {
    sample_rate: sampleRate,
    channels,
    bit_depth: bits,
    frames,
    pcm_sha256: sha256Hex(buf.subarray(dataStart, dataStart + dataSize)),
    interleaved,
    channel_data: channelData,
  };
}

export function readPcm16Wav(filePath: string): ParsedPcm16Wav {
  return parsePcm16Wav(fs.readFileSync(filePath), filePath);
}

export function encodePcm16Int16Wav(channels: readonly Int16Array[], sampleRate: number): Buffer {
  if (channels.length < 1) throw new Error('编码 WAV 至少需要 1 个声道');
  const frames = channels[0]!.length;
  for (let c = 1; c < channels.length; c++) {
    if (channels[c]!.length !== frames) throw new Error('各声道采样长度不一致');
  }
  const blockAlign = channels.length * 2;
  const dataBytes = frames * blockAlign;
  const out = Buffer.alloc(44 + dataBytes);
  out.write('RIFF', 0, 4, 'ascii');
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVE', 8, 4, 'ascii');
  out.write('fmt ', 12, 4, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(channels.length, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * blockAlign, 28);
  out.writeUInt16LE(blockAlign, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 4, 'ascii');
  out.writeUInt32LE(dataBytes, 40);
  let off = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels.length; c++) {
      out.writeInt16LE(channels[c]![i]!, off);
      off += 2;
    }
  }
  return out;
}

export function radix2FftInPlace(real: Float64Array, imag: Float64Array): void {
  const n = real.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [real[i], real[j]] = [real[j]!, real[i]!];
      [imag[i], imag[j]] = [imag[j]!, imag[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wStepR = Math.cos(ang);
    const wStepI = Math.sin(ang);
    const half = len >> 1;
    for (let s = 0; s < n; s += len) {
      let wr = 1;
      let wi = 0;
      for (let j = 0; j < half; j++) {
        const a = s + j;
        const b = a + half;
        const br = real[b]! * wr - imag[b]! * wi;
        const bi = real[b]! * wi + imag[b]! * wr;
        real[b] = real[a]! - br;
        imag[b] = imag[a]! - bi;
        real[a] = real[a]! + br;
        imag[a] = imag[a]! + bi;
        const nextWr = wr * wStepR - wi * wStepI;
        wi = wr * wStepI + wi * wStepR;
        wr = nextWr;
      }
    }
  }
}

export function loadWavBufferAndParse(
  input: Buffer | string,
  label: string,
): { parsed: ParsedPcm16Wav; sha256: string } {
  const buf = typeof input === 'string' ? fs.readFileSync(input) : input;
  return { parsed: parsePcm16Wav(buf, label), sha256: sha256Hex(buf) };
}

export function toStereoFloat64(wav: ParsedPcm16Wav): [Float64Array, Float64Array] {
  const l = new Float64Array(wav.frames);
  const r = new Float64Array(wav.frames);
  const srcL = wav.channel_data[0]!;
  const srcR = wav.channels >= 2 ? wav.channel_data[1]! : srcL;
  for (let i = 0; i < wav.frames; i++) {
    l[i] = srcL[i]! / 32768;
    r[i] = srcR[i]! / 32768;
  }
  return [l, r];
}

export function toMonoFloat64(wav: ParsedPcm16Wav): Float64Array {
  const out = new Float64Array(wav.frames);
  for (let i = 0; i < wav.frames; i++) {
    let sum = 0;
    for (let c = 0; c < wav.channels; c++) sum += wav.channel_data[c]![i]! / 32768;
    out[i] = sum / wav.channels;
  }
  return out;
}
