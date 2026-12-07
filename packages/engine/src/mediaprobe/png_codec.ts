// 零依赖 8-bit 非交错 PNG 解码、编码与确定性双线性缩放（供联系表拼图与徽章渲染复用）。
import zlib from 'node:zlib';

const PngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface RgbImage {
  width: number;
  height: number;
  /** 长度 = width * height * 3，按行主序排列（R, G, B）。 */
  rgb: Uint8Array;
}

const CrcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CrcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** 解码 8-bit 非交错 PNG（灰度 / 灰+透明 / RGB / RGBA）为 3 通道 RGB 缓冲。 */
export function decodePngRgb(png: Buffer): RgbImage {
  if (png.length < 33 || !png.subarray(0, 8).equals(PngSignature)) {
    throw new Error('无效的 PNG 图像数据');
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
  if (raw.length < stride * height) throw new Error('PNG 像素数据长度不足');

  let prev = new Uint8Array(rowBytes);
  let curr = new Uint8Array(rowBytes);
  const rgb = new Uint8Array(width * height * 3);
  let outIdx = 0;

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
    for (let x = 0; x < width; x++) {
      const px = x * channels;
      const r = curr[px]!;
      const g = channels === 1 || channels === 2 ? r : curr[px + 1]!;
      const b = channels === 1 || channels === 2 ? r : curr[px + 2]!;
      rgb[outIdx++] = r;
      rgb[outIdx++] = g;
      rgb[outIdx++] = b;
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return { width, height, rgb };
}

function makeChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'latin1');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

/** 将 3 通道 RGB 缓冲编码为确定性 8-bit RGB PNG（使用 Sub 行滤波压缩，体积极小且跨平台逐字节一致）。 */
export function encodePngRgb(image: RgbImage): Buffer {
  const { width, height, rgb } = image;
  if (width <= 0 || height <= 0 || rgb.length !== width * height * 3) {
    throw new Error(`无效的 RGB 图像尺寸（${width}x${height}，字节数 ${rgb.length}）`);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowBytes = width * 3;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const srcRow = y * rowBytes;
    const dstRow = y * (rowBytes + 1);
    raw[dstRow] = 1; // PNG Sub filter
    for (let i = 0; i < rowBytes; i++) {
      const curr = rgb[srcRow + i]!;
      const left = i >= 3 ? rgb[srcRow + i - 3]! : 0;
      raw[dstRow + 1 + i] = (curr - left) & 0xff;
    }
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PngSignature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 确定性双线性缩放 RGB 图像到目标宽高。 */
export function resizeRgb(src: RgbImage, dstWidth: number, dstHeight: number): RgbImage {
  if (src.width === dstWidth && src.height === dstHeight) {
    return { width: dstWidth, height: dstHeight, rgb: new Uint8Array(src.rgb) };
  }
  const out = new Uint8Array(dstWidth * dstHeight * 3);
  const scaleX = src.width / dstWidth;
  const scaleY = src.height / dstHeight;
  const maxX = src.width - 1;
  const maxY = src.height - 1;

  for (let y = 0; y < dstHeight; y++) {
    const sy = Math.max(0, Math.min(maxY, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxY, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * src.width * 3;
    const row1 = y1 * src.width * 3;
    const dstRow = y * dstWidth * 3;
    for (let x = 0; x < dstWidth; x++) {
      const sx = Math.max(0, Math.min(maxX, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxX, x0 + 1);
      const fx = sx - x0;
      const i00 = row0 + x0 * 3;
      const i10 = row0 + x1 * 3;
      const i01 = row1 + x0 * 3;
      const i11 = row1 + x1 * 3;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const di = dstRow + x * 3;
      out[di] = Math.round(src.rgb[i00]! * w00 + src.rgb[i10]! * w10 + src.rgb[i01]! * w01 + src.rgb[i11]! * w11);
      out[di + 1] = Math.round(
        src.rgb[i00 + 1]! * w00 + src.rgb[i10 + 1]! * w10 + src.rgb[i01 + 1]! * w01 + src.rgb[i11 + 1]! * w11,
      );
      out[di + 2] = Math.round(
        src.rgb[i00 + 2]! * w00 + src.rgb[i10 + 2]! * w10 + src.rgb[i01 + 2]! * w01 + src.rgb[i11 + 2]! * w11,
      );
    }
  }
  return { width: dstWidth, height: dstHeight, rgb: out };
}
