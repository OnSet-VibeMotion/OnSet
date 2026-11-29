// 零依赖 PNG 解码与灰度统计（仅针对 CDP Page.captureScreenshot 产出的 8-bit 非交错 PNG）。
import zlib from 'node:zlib';
import type { FrameStats } from '../mediaprobe';

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const sampleGridSize = 128;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * 解析 8-bit 非交错 PNG（灰度 / RGB / RGBA）并按最多 128×128 单元格面积均值降采样计算 BT.601 灰度均值与标准差。
 * 对每个网格单元覆盖的全部像素求均值，避免点采样漏掉落在网格中心之间的细横条/细字。
 */
export function decodePngGrayStats(png: Buffer, atSeconds: number): FrameStats {
  if (png.length < 33 || !png.subarray(0, 8).equals(pngSignature)) {
    throw new Error('无效的 PNG 截图数据');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks: Buffer[] = [];
  let offset = 8;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('latin1', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > png.length) break;
    if (type === 'IHDR') {
      width = png.readUInt32BE(dataStart);
      height = png.readUInt32BE(dataStart + 4);
      bitDepth = png[dataStart + 8]!;
      colorType = png[dataStart + 9]!;
      interlace = png[dataStart + 12]!;
    } else if (type === 'IDAT') {
      idatChunks.push(png.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  if (width <= 0 || height <= 0 || bitDepth !== 8 || interlace !== 0) {
    throw new Error(`不支持的 PNG 格式（${width}x${height} depth=${bitDepth} interlace=${interlace}）`);
  }
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (channels === 0) throw new Error(`不支持的 PNG 颜色类型：${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const rowBytes = width * channels;
  const stride = rowBytes + 1;
  if (raw.length < stride * height) {
    throw new Error('PNG 像素数据长度不足');
  }

  let prev = new Uint8Array(rowBytes);
  let curr = new Uint8Array(rowBytes);
  const sampleW = Math.min(width, sampleGridSize);
  const sampleH = Math.min(height, sampleGridSize);
  const totalCells = sampleW * sampleH;
  const cellSum = new Float64Array(totalCells);
  const cellCount = new Uint32Array(totalCells);
  const colToCell = new Int32Array(width);
  for (let x = 0; x < width; x++) {
    colToCell[x] = Math.min(sampleW - 1, Math.floor((x * sampleW) / width));
  }

  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    const filter = raw[rowStart]!;
    for (let i = 0; i < rowBytes; i++) {
      const x = raw[rowStart + 1 + i]!;
      const a = i >= channels ? curr[i - channels]! : 0;
      const b = prev[i]!;
      const c = i >= channels ? prev[i - channels]! : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (x + paeth(a, b, c)) & 0xff;
      curr[i] = val;
    }
    const gy = Math.min(sampleH - 1, Math.floor((y * sampleH) / height));
    const rowOffset = gy * sampleW;
    for (let x = 0; x < width; x++) {
      const px = x * channels;
      const luma =
        channels === 1 || channels === 2
          ? curr[px]!
          : 0.299 * curr[px]! + 0.587 * curr[px + 1]! + 0.114 * curr[px + 2]!;
      const cell = rowOffset + colToCell[x]!;
      cellSum[cell]! += luma;
      cellCount[cell]! += 1;
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }

  let sum = 0;
  let count = 0;
  const values = new Float64Array(totalCells);
  for (let i = 0; i < totalCells; i++) {
    const n = cellCount[i]!;
    if (n === 0) continue;
    const v = cellSum[i]! / n;
    values[count++] = v;
    sum += v;
  }
  if (count === 0) return { at_seconds: atSeconds, mean: 0, stddev: 0 };
  const mean = sum / count;
  let variance = 0;
  for (let i = 0; i < count; i++) {
    const d = values[i]! - mean;
    variance += d * d;
  }
  return { at_seconds: atSeconds, mean, stddev: Math.sqrt(variance / count) };
}
