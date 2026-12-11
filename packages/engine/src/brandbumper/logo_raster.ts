/**
 * 纯 Node 光栅 Logo 校验、尺寸探测与 PNG 确定性色彩采样器（零原生依赖、零 Python）。
 *
 * - 严格魔数校验（PNG / JPEG / WebP），拒绝伪装扩展名或损坏文件；
 * - 精准读取像素宽高与宽高比；
 * - 对标准 8-bit 非交错 PNG 直接用 node:zlib 解码并确定性网格采样提取主强调色与明暗倾向；
 * - 对 JPEG / WebP / 交错 PNG 返回 accentResolved=false，由无头浏览器渲染模板在 Canvas2D 内确定性完成像素分析。
 */
import zlib from 'node:zlib';
import { type RgbSample, selectDominantAccentColor } from './logo_color';

export interface RasterLogoInfo {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
  aspectRatio: number;
  dataUri: string;
  detectedAccent: string | null;
  isDarkLogo: boolean;
  accentResolved: boolean;
}

const MaxRasterDimension = 16_384;
const PngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function checkDimensions(width: number, height: number, kind: string): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MaxRasterDimension ||
    height > MaxRasterDimension
  ) {
    throw new Error(`无效的 ${kind} Logo 尺寸：${width}x${height}`);
  }
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** 对常见 8-bit 非交错 PNG（RGB / RGBA / Palette）进行纯 Node 确定性网格采样。 */
function samplePngColors(
  bytes: Buffer,
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  interlace: number,
): { accent: string | null; isDark: boolean; resolved: boolean } {
  if (bitDepth !== 8 || interlace !== 0 || ![2, 3, 6].includes(colorType)) {
    return { accent: null, isDark: false, resolved: false };
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const idatChunks: Buffer[] = [];
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;

  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;
    if (type === 'IDAT') idatChunks.push(bytes.subarray(dataStart, dataEnd));
    else if (type === 'PLTE') palette = bytes.subarray(dataStart, dataEnd);
    else if (type === 'tRNS') trns = bytes.subarray(dataStart, dataEnd);
    else if (type === 'IEND') break;
    offset = dataEnd + 4;
  }

  if (idatChunks.length === 0 || (colorType === 3 && !palette)) {
    return { accent: null, isDark: false, resolved: false };
  }

  let inflated: Buffer;
  try {
    inflated = zlib.inflateSync(Buffer.concat(idatChunks), { maxOutputLength: 64 * 1024 * 1024 });
  } catch {
    return { accent: null, isDark: false, resolved: false };
  }

  const stride = width * bpp;
  if (inflated.length < (stride + 1) * height) {
    return { accent: null, isDark: false, resolved: false };
  }

  const prevRow = Buffer.alloc(stride);
  const currRow = Buffer.alloc(stride);
  const stepX = Math.max(1, Math.floor(width / 48));
  const stepY = Math.max(1, Math.floor(height / 48));
  const samples: RgbSample[] = [];

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = inflated[rowStart]!;
    for (let x = 0; x < stride; x++) {
      const raw = inflated[rowStart + 1 + x]!;
      const left = x >= bpp ? currRow[x - bpp]! : 0;
      const up = prevRow[x]!;
      const upLeft = x >= bpp ? prevRow[x - bpp]! : 0;
      let val = raw;
      if (filter === 1) val = (raw + left) & 0xff;
      else if (filter === 2) val = (raw + up) & 0xff;
      else if (filter === 3) val = (raw + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      currRow[x] = val;
    }

    if (y % stepY === 0) {
      for (let px = 0; px < width; px += stepX) {
        if (colorType === 6) {
          const i = px * 4;
          const a = currRow[i + 3]!;
          if (a >= 32) samples.push({ r: currRow[i]!, g: currRow[i + 1]!, b: currRow[i + 2]!, weight: a / 255 });
        } else if (colorType === 2) {
          const i = px * 3;
          samples.push({ r: currRow[i]!, g: currRow[i + 1]!, b: currRow[i + 2]!, weight: 1 });
        } else if (colorType === 3 && palette) {
          const idx = currRow[px]!;
          const alpha = trns && idx < trns.length ? trns[idx]! : 255;
          if (alpha >= 32 && idx * 3 + 2 < palette.length) {
            samples.push({
              r: palette[idx * 3]!,
              g: palette[idx * 3 + 1]!,
              b: palette[idx * 3 + 2]!,
              weight: alpha / 255,
            });
          }
        }
      }
    }
    currRow.copy(prevRow);
  }

  const analysis = selectDominantAccentColor(samples);
  return { accent: analysis.accent, isDark: analysis.isDark, resolved: true };
}

function parsePng(bytes: Buffer): RasterLogoInfo {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PngSignature) || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('无效的 PNG 文件：文件头魔数或 IHDR 块损坏');
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  checkDimensions(width, height, 'PNG');
  const bitDepth = bytes[24]!;
  const colorType = bytes[25]!;
  const interlace = bytes[28]!;
  const sampled = samplePngColors(bytes, width, height, bitDepth, colorType, interlace);
  return {
    mimeType: 'image/png',
    width,
    height,
    aspectRatio: width / height,
    dataUri: 'data:image/png;base64,' + bytes.toString('base64'),
    detectedAccent: sampled.accent,
    isDarkLogo: sampled.isDark,
    accentResolved: sampled.resolved,
  };
}

function parseJpeg(bytes: Buffer): RasterLogoInfo {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    throw new Error('无效的 JPEG 文件：文件头魔数不匹配');
  }
  let offset = 2;
  let width = 0;
  let height = 0;
  while (offset + 4 <= bytes.length) {
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++]!;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) break;
    const segLen = bytes.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > bytes.length) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 7) {
      height = bytes.readUInt16BE(offset + 3);
      width = bytes.readUInt16BE(offset + 5);
      break;
    }
    offset += segLen;
  }
  checkDimensions(width, height, 'JPEG');
  return {
    mimeType: 'image/jpeg',
    width,
    height,
    aspectRatio: width / height,
    dataUri: 'data:image/jpeg;base64,' + bytes.toString('base64'),
    detectedAccent: null,
    isDarkLogo: false,
    accentResolved: false,
  };
}

function parseWebp(bytes: Buffer): RasterLogoInfo {
  if (bytes.length < 30 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('无效的 WebP 文件：RIFF/WEBP 文件头不匹配');
  }
  const chunk = bytes.toString('ascii', 12, 16);
  let width = 0;
  let height = 0;
  if (chunk === 'VP8X' && bytes.length >= 30) {
    width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
  } else if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
    const bits = bytes.readUInt32LE(21);
    width = (bits & 0x3fff) + 1;
    height = ((bits >> 14) & 0x3fff) + 1;
  } else if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    width = bytes.readUInt16LE(26) & 0x3fff;
    height = bytes.readUInt16LE(28) & 0x3fff;
  } else {
    throw new Error(`不支持的 WebP 块格式：${chunk}`);
  }
  checkDimensions(width, height, 'WebP');
  return {
    mimeType: 'image/webp',
    width,
    height,
    aspectRatio: width / height,
    dataUri: 'data:image/webp;base64,' + bytes.toString('base64'),
    detectedAccent: null,
    isDarkLogo: false,
    accentResolved: false,
  };
}

/** 校验并解析 PNG / JPEG / WebP 光栅 Logo 字节。 */
export function inspectRasterLogo(bytes: Buffer, ext: string): RasterLogoInfo {
  const lower = ext.toLowerCase();
  if (lower === '.png') return parsePng(bytes);
  if (lower === '.jpg' || lower === '.jpeg') return parseJpeg(bytes);
  if (lower === '.webp') return parseWebp(bytes);
  throw new Error(`不支持的光栅 Logo 扩展名：${ext}`);
}
