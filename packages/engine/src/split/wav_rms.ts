import fs from 'node:fs';

export interface WavHeaderInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  audioFormat: number;
  dataOffset: number;
  dataBytes: number;
  totalFrames: number;
  durationSeconds: number;
}

export interface WavValleyProbe {
  minRmsDb: number;
  valleySeconds: number;
  silenceMs: number;
}

const SILENCE_FLOOR_DB = -99.0;

/** 解析标准 RIFF/WAVE 头，定位 fmt 与 data 块（支持 PCM16 与 IEEE Float32）。 */
export function parseWavHeader(wavPath: string): WavHeaderInfo | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(wavPath, 'r');
    const stat = fs.fstatSync(fd);
    if (stat.size < 44) return null;
    const head = Buffer.alloc(Math.min(4096, stat.size));
    const n = fs.readSync(fd, head, 0, head.length, 0);
    if (n < 44 || head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') {
      return null;
    }
    let offset = 12;
    let audioFormat = 0;
    let channels = 0;
    let sampleRate = 0;
    let bitsPerSample = 0;
    let dataOffset = -1;
    let dataBytes = 0;
    while (offset + 8 <= stat.size) {
      let chunkHeader: Buffer;
      if (offset + 8 <= n) {
        chunkHeader = head.subarray(offset, offset + 8);
      } else {
        chunkHeader = Buffer.alloc(8);
        if (fs.readSync(fd, chunkHeader, 0, 8, offset) < 8) break;
      }
      const chunkId = chunkHeader.toString('ascii', 0, 4);
      const chunkSize = chunkHeader.readUInt32LE(4);
      const bodyOffset = offset + 8;
      if (chunkId === 'fmt ' && chunkSize >= 16) {
        const fmtBuf = Buffer.alloc(16);
        if (fs.readSync(fd, fmtBuf, 0, 16, bodyOffset) < 16) break;
        audioFormat = fmtBuf.readUInt16LE(0);
        channels = fmtBuf.readUInt16LE(2);
        sampleRate = fmtBuf.readUInt32LE(4);
        bitsPerSample = fmtBuf.readUInt16LE(14);
      } else if (chunkId === 'data') {
        dataOffset = bodyOffset;
        dataBytes = Math.min(chunkSize, Math.max(0, stat.size - bodyOffset));
        break;
      }
      offset = bodyOffset + chunkSize + (chunkSize % 2);
    }
    if (dataOffset < 0 || channels <= 0 || sampleRate <= 0) return null;
    if (!((audioFormat === 1 && bitsPerSample === 16) || (audioFormat === 3 && bitsPerSample === 32))) {
      return null;
    }
    const bytesPerFrame = (bitsPerSample / 8) * channels;
    const totalFrames = Math.floor(dataBytes / bytesPerFrame);
    return {
      sampleRate,
      channels,
      bitsPerSample,
      audioFormat,
      dataOffset,
      dataBytes,
      totalFrames,
      durationSeconds: totalFrames / sampleRate,
    };
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/**
 * 在 WAV 的 centerSeconds ± halfWindowSeconds 范围内按 stepSeconds（默认 10ms）滑窗测 RMS，
 * 只读目标字节窗口，不加载整条大音频；若窗口为空或未能读到完整采样帧则返回 null（避免伪造静音）。
 */
export function probeWavValley(
  wavPath: string,
  header: WavHeaderInfo,
  centerSeconds: number,
  halfWindowSeconds = 0.06,
  stepSeconds = 0.01,
): WavValleyProbe | null {
  const bytesPerSample = header.bitsPerSample / 8;
  const bytesPerFrame = bytesPerSample * header.channels;
  const startFrame = Math.max(0, Math.floor((centerSeconds - halfWindowSeconds) * header.sampleRate));
  const endFrame = Math.min(header.totalFrames, Math.ceil((centerSeconds + halfWindowSeconds) * header.sampleRate));
  if (endFrame <= startFrame) return null;

  const requestedFrames = endFrame - startFrame;
  const buf = Buffer.alloc(requestedFrames * bytesPerFrame);
  const fd = fs.openSync(wavPath, 'r');
  let bytesRead = 0;
  try {
    const baseOffset = header.dataOffset + startFrame * bytesPerFrame;
    while (bytesRead < buf.length) {
      const n = fs.readSync(fd, buf, bytesRead, buf.length - bytesRead, baseOffset + bytesRead);
      if (n <= 0) break;
      bytesRead += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  const frameCount = Math.floor(bytesRead / bytesPerFrame);
  if (frameCount <= 0) return null;

  const stepFrames = Math.max(1, Math.round(stepSeconds * header.sampleRate));
  let minDb = 0;
  let bestCenterFrame = Math.round(centerSeconds * header.sampleRate);
  let silentBins = 0;

  for (let f = 0; f < frameCount; f += stepFrames) {
    const fEnd = Math.min(frameCount, f + stepFrames);
    let sumSq = 0;
    let count = 0;
    for (let i = f; i < fEnd; i++) {
      for (let c = 0; c < header.channels; c++) {
        const pos = i * bytesPerFrame + c * bytesPerSample;
        const sample = header.audioFormat === 1 ? buf.readInt16LE(pos) / 32768.0 : buf.readFloatLE(pos);
        sumSq += sample * sample;
        count++;
      }
    }
    const meanSq = count > 0 ? sumSq / count : 0;
    const db = meanSq <= 1e-10 ? SILENCE_FLOOR_DB : Math.max(SILENCE_FLOOR_DB, 10 * Math.log10(meanSq));
    if (db <= -50) silentBins++;
    const binMidFrame = startFrame + Math.floor((f + fEnd) / 2);
    const betterDb = db < minDb - 0.5;
    const tiedCloser =
      Math.abs(db - minDb) <= 0.5 &&
      Math.abs(binMidFrame - centerSeconds * header.sampleRate) <
        Math.abs(bestCenterFrame - centerSeconds * header.sampleRate);
    if (betterDb || tiedCloser || f === 0) {
      minDb = db;
      bestCenterFrame = binMidFrame;
    }
  }
  return {
    minRmsDb: Math.round(minDb * 10) / 10,
    valleySeconds: Math.round((bestCenterFrame / header.sampleRate) * 1000) / 1000,
    silenceMs: Math.round(silentBins * stepSeconds * 1000),
  };
}
