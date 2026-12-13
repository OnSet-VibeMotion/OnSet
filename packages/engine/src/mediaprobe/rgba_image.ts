// 零依赖 8-bit 非交错 RGBA PNG 编解码、预乘双线性缩放与透明通道统计（供 layered25d 分层对齐与透明质检复用）。
import zlib from 'node:zlib';

const PngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MaxPngDimension = 16384;
const MaxPngPixels = 64_000_000;

export interface RgbaImage {
  width: number;
  height: number;
  /** 长度 = width * height * 4，按行主序排列（R, G, B, A）。 */
  rgba: Uint8Array;
}

export interface AlphaBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PngAlphaReport {
  width: number;
  height: number;
  totalPixels: number;
  transparentPixels: number;
  opaquePixels: number;
  transparentRatio: number;
  opaqueRatio: number;
  hasTransparency: boolean;
  bbox: AlphaBBox | null;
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

function makeChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'latin1');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

/** 解码 8-bit 非交错 PNG（灰度 / RGB / 调色板+tRNS / 灰+透明 / RGBA）为 4 通道 RGBA 缓冲。 */
export function decodePngRgba(png: Buffer): RgbaImage {
  if (png.length < 33 || !png.subarray(0, 8).equals(PngSignature)) {
    throw new Error('无效的 PNG 图像数据');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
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
    } else if (type === 'PLTE') {
      palette = png.subarray(dataStart, dataEnd);
    } else if (type === 'tRNS') {
      trns = png.subarray(dataStart, dataEnd);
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
  if (width > MaxPngDimension || height > MaxPngDimension || width * height > MaxPngPixels) {
    throw new Error(`PNG 尺寸超过安全上限（${width}x${height}，最大允许 ${MaxPngPixels} 像素）`);
  }
  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (channels === 0) throw new Error(`不支持的 PNG 颜色类型：${colorType}`);
  if (colorType === 3 && !palette) throw new Error('调色板 PNG 缺少 PLTE 块');

  const rowBytes = width * channels;
  const stride = rowBytes + 1;
  const expectedRawBytes = stride * height;
  if (!Number.isSafeInteger(expectedRawBytes) || expectedRawBytes <= 0) {
    throw new Error(`无效的 PNG 扫描线字节长度：${expectedRawBytes}`);
  }
  const raw = zlib.inflateSync(Buffer.concat(idatChunks), { maxOutputLength: expectedRawBytes });
  if (raw.length !== expectedRawBytes) {
    throw new Error(`PNG 解压像素数据长度不匹配（期望 ${expectedRawBytes}，实得 ${raw.length}）`);
  }

  let prev = new Uint8Array(rowBytes);
  let curr = new Uint8Array(rowBytes);
  const rgba = new Uint8Array(width * height * 4);
  const trnsGray = colorType === 0 && trns && trns.length >= 2 ? trns.readUInt16BE(0) & 0xff : -1;
  const trnsR = colorType === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(0) & 0xff : -1;
  const trnsG = colorType === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(2) & 0xff : -1;
  const trnsB = colorType === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(4) & 0xff : -1;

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
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 255;
      if (colorType === 0) {
        r = curr[px]!;
        g = r;
        b = r;
        if (trnsGray >= 0 && r === trnsGray) a = 0;
      } else if (colorType === 2) {
        r = curr[px]!;
        g = curr[px + 1]!;
        b = curr[px + 2]!;
        if (trnsR >= 0 && r === trnsR && g === trnsG && b === trnsB) a = 0;
      } else if (colorType === 3) {
        const idx = curr[px]!;
        const pOff = idx * 3;
        r = palette![pOff] ?? 0;
        g = palette![pOff + 1] ?? 0;
        b = palette![pOff + 2] ?? 0;
        a = trns && idx < trns.length ? trns[idx]! : 255;
      } else if (colorType === 4) {
        r = curr[px]!;
        g = r;
        b = r;
        a = curr[px + 1]!;
      } else {
        r = curr[px]!;
        g = curr[px + 1]!;
        b = curr[px + 2]!;
        a = curr[px + 3]!;
      }
      rgba[outIdx++] = r;
      rgba[outIdx++] = g;
      rgba[outIdx++] = b;
      rgba[outIdx++] = a;
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return { width, height, rgba };
}

/** 将 4 通道 RGBA 缓冲编码为确定性 8-bit RGBA PNG（Sub 行滤波）。 */
export function encodePngRgba(image: RgbaImage): Buffer {
  const { width, height, rgba } = image;
  if (width <= 0 || height <= 0 || rgba.length !== width * height * 4) {
    throw new Error(`无效的 RGBA 图像尺寸（${width}x${height}，字节数 ${rgba.length}）`);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowBytes = width * 4;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const srcRow = y * rowBytes;
    const dstRow = y * (rowBytes + 1);
    raw[dstRow] = 1; // Sub filter
    for (let i = 0; i < rowBytes; i++) {
      const curr = rgba[srcRow + i]!;
      const left = i >= 4 ? rgba[srcRow + i - 4]! : 0;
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

/** 确定性预乘 Alpha 双线性缩放，避免抠图边缘黑边或白边渗透。 */
export function resizeRgba(src: RgbaImage, dstWidth: number, dstHeight: number): RgbaImage {
  if (src.width === dstWidth && src.height === dstHeight) {
    return { width: dstWidth, height: dstHeight, rgba: new Uint8Array(src.rgba) };
  }
  const out = new Uint8Array(dstWidth * dstHeight * 4);
  const scaleX = src.width / dstWidth;
  const scaleY = src.height / dstHeight;
  const maxX = src.width - 1;
  const maxY = src.height - 1;

  for (let y = 0; y < dstHeight; y++) {
    const sy = Math.max(0, Math.min(maxY, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxY, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * src.width * 4;
    const row1 = y1 * src.width * 4;
    const dstRow = y * dstWidth * 4;
    for (let x = 0; x < dstWidth; x++) {
      const sx = Math.max(0, Math.min(maxX, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxX, x0 + 1);
      const fx = sx - x0;
      const i00 = row0 + x0 * 4;
      const i10 = row0 + x1 * 4;
      const i01 = row1 + x0 * 4;
      const i11 = row1 + x1 * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const a00 = src.rgba[i00 + 3]!;
      const a10 = src.rgba[i10 + 3]!;
      const a01 = src.rgba[i01 + 3]!;
      const a11 = src.rgba[i11 + 3]!;
      const a = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
      const di = dstRow + x * 4;
      if (a <= 0.5) {
        out[di] = 0;
        out[di + 1] = 0;
        out[di + 2] = 0;
        out[di + 3] = 0;
        continue;
      }
      const invA = 1 / a;
      const pr =
        src.rgba[i00]! * a00 * w00 +
        src.rgba[i10]! * a10 * w10 +
        src.rgba[i01]! * a01 * w01 +
        src.rgba[i11]! * a11 * w11;
      const pg =
        src.rgba[i00 + 1]! * a00 * w00 +
        src.rgba[i10 + 1]! * a10 * w10 +
        src.rgba[i01 + 1]! * a01 * w01 +
        src.rgba[i11 + 1]! * a11 * w11;
      const pb =
        src.rgba[i00 + 2]! * a00 * w00 +
        src.rgba[i10 + 2]! * a10 * w10 +
        src.rgba[i01 + 2]! * a01 * w01 +
        src.rgba[i11 + 2]! * a11 * w11;
      out[di] = Math.min(255, Math.max(0, Math.round(pr * invA)));
      out[di + 1] = Math.min(255, Math.max(0, Math.round(pg * invA)));
      out[di + 2] = Math.min(255, Math.max(0, Math.round(pb * invA)));
      out[di + 3] = Math.min(255, Math.max(0, Math.round(a)));
    }
  }
  return { width: dstWidth, height: dstHeight, rgba: out };
}

/** 统计 RGBA 图像的透明占比与非透明内容包围盒（默认 alpha < 16 视为透明）。 */
export function analyzeRgbaAlpha(img: RgbaImage, alphaThreshold = 16): PngAlphaReport {
  const { width, height, rgba } = img;
  const totalPixels = width * height;
  let transparentPixels = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      const a = rgba[row + x * 4 + 3]!;
      if (a < alphaThreshold) {
        transparentPixels++;
      } else {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const opaquePixels = totalPixels - transparentPixels;
  const transparentRatio = totalPixels > 0 ? transparentPixels / totalPixels : 0;
  const opaqueRatio = totalPixels > 0 ? opaquePixels / totalPixels : 0;
  const bbox: AlphaBBox | null =
    maxX >= minX && maxY >= minY ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null;
  return {
    width,
    height,
    totalPixels,
    transparentPixels,
    opaquePixels,
    transparentRatio,
    opaqueRatio,
    hasTransparency: transparentPixels > 0,
    bbox,
  };
}

/** 纯 Node 检查 PNG 字节缓冲的真实 Alpha 通道分布。 */
export function analyzePngAlpha(png: Buffer, alphaThreshold = 16): PngAlphaReport {
  return analyzeRgbaAlpha(decodePngRgba(png), alphaThreshold);
}
