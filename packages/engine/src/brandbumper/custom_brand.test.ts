import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCustomBumperHtml,
  bumperCacheKey,
  bumperCachePath,
  checkMotionContinuity,
  DefaultBrandAccent,
  inspectRasterLogo,
  loadBrandLogoFile,
  resolveCustomBrandAsset,
  sanitizeBrandSvg,
  selectDominantAccentColor,
  verifyFinalFrameContract,
} from './index';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'onset-custom-brand-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

/** 生成合法的最小 8-bit RGBA PNG（纯 Node，零外部依赖）。 */
function makeRgbaPng(width: number, height: number, fill: [number, number, number, number]): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const kind = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([kind, data])), 0);
    return Buffer.concat([len, kind, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 4;
      raw[i] = fill[0];
      raw[i + 1] = fill[1];
      raw[i + 2] = fill[2];
      raw[i + 3] = fill[3];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 生成最小合法 VP8L WebP 文件头以验证维度解析。 */
function makeMinimalWebpVp8x(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

describe('SVG sanitizer & minimal vectorizer', () => {
  it('strips scripts, foreignObject, event handlers, SMIL, external URLs while keeping local #id refs', () => {
    const hostileSvg = `<?xml version="1.0"?>
<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<svg viewBox="0 0 200 100" onload="alert(1)" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
  <defs>
    <linearGradient id="g1"><stop offset="0%" stop-color="#22c55e"/><stop offset="100%" stop-color="#0ea5e9"/></linearGradient>
    <style>@import url("https://evil.example/a.css"); .a { fill: url(#g1); background: url(https://evil.example/b.png); }</style>
  </defs>
  <script>fetch("https://evil.example")</script>
  <foreignObject width="10" height="10"><iframe src="https://evil.example"></iframe></foreignObject>
  <image href="https://evil.example/tracker.png" width="10" height="10"/>
  <a xlink:href="https://evil.example"><rect class="a" x="10" y="10" width="80" height="80" onclick="evil()"/></a>
  <circle cx="150" cy="50" r="30" fill="#0ea5e9" style="filter:url(https://evil.example/x)"><animate attributeName="r" from="10" to="30"/></circle>
  <use href="#g1" xlink:href="javascript:alert(2)"/>
</svg>`;

    const parsed = sanitizeBrandSvg(hostileSvg);
    expect(parsed.viewBox).toEqual([0, 0, 200, 100]);
    expect(parsed.aspectRatio).toBeCloseTo(2, 5);
    expect(parsed.sanitizedSvg).not.toMatch(/<script/i);
    expect(parsed.sanitizedSvg).not.toMatch(/<foreignObject/i);
    expect(parsed.sanitizedSvg).not.toMatch(/<iframe/i);
    expect(parsed.sanitizedSvg).not.toMatch(/<image/i);
    expect(parsed.sanitizedSvg).not.toMatch(/<animate/i);
    expect(parsed.sanitizedSvg).not.toMatch(/onload|onclick/i);
    expect(parsed.sanitizedSvg).not.toMatch(/evil\.example/i);
    expect(parsed.sanitizedSvg).not.toMatch(/javascript:/i);
    expect(parsed.sanitizedSvg).not.toMatch(/<!DOCTYPE/i);
    expect(parsed.sanitizedSvg).toContain('url(#g1)');
    expect(parsed.sanitizedSvg).toContain('href="#g1"');
    expect(parsed.detectedAccent).toMatch(/^#[0-9a-f]{6}$/);
    expect(parsed.parts.length).toBeGreaterThanOrEqual(2);
    for (const part of parsed.parts) {
      expect(part.dataUri.startsWith('data:image/svg+xml;base64,')).toBe(true);
      expect(part.svg).toContain('linearGradient id="g1"');
    }
  });

  it('unwraps a single wrapper <g> and deterministically caps >8 semantic children into ordered buckets', () => {
    const rects = Array.from(
      { length: 12 },
      (_, i) => `<rect x="${i * 10}" y="10" width="8" height="40" fill="#14b8a6"/>`,
    ).join('');
    const svg = `<svg width="160" height="80"><g transform="translate(4,4)">${rects}</g></svg>`;
    const res = sanitizeBrandSvg(svg);
    expect(res.viewBox).toEqual([0, 0, 160, 80]);
    expect(res.parts.length).toBeLessThanOrEqual(8);
    expect(res.parts.length).toBeGreaterThan(1);
    expect(res.parts[0]!.svg).toContain('transform="translate(4,4)"');
    expect(res.detectedAccent).toBe('#14b8a6');
    expect(res.isDarkLogo).toBe(false);
  });

  it('detects monochrome dark SVG logos and falls back accent to null (Medallion contrast mode)', () => {
    const darkSvg = `<svg viewBox="0 0 120 120"><path d="M10 10 H110 V110 H10 Z" fill="#111111"/></svg>`;
    const res = sanitizeBrandSvg(darkSvg);
    expect(res.detectedAccent).toBeNull();
    expect(res.isDarkLogo).toBe(true);
  });
});

describe('Raster logo inspector & color selector', () => {
  it('parses valid PNG dimensions, extracts dominant accent deterministically, and rejects spoofed bytes', () => {
    const png = makeRgbaPng(64, 32, [34, 139, 230, 255]);
    const info = inspectRasterLogo(png, '.png');
    expect(info.mimeType).toBe('image/png');
    expect(info.width).toBe(64);
    expect(info.height).toBe(32);
    expect(info.aspectRatio).toBe(2);
    expect(info.accentResolved).toBe(true);
    expect(info.detectedAccent).toBe('#228be6');
    expect(info.dataUri.startsWith('data:image/png;base64,')).toBe(true);

    expect(() => inspectRasterLogo(Buffer.from('<svg></svg>'), '.png')).toThrow('PNG');
    expect(() => inspectRasterLogo(Buffer.from('not-a-jpeg'), '.jpg')).toThrow('JPEG');
    expect(() => inspectRasterLogo(Buffer.from('not-a-webp'), '.webp')).toThrow('WebP');
  });

  it('parses WebP VP8X dimensions cleanly', () => {
    const webp = makeMinimalWebpVp8x(320, 180);
    const info = inspectRasterLogo(webp, '.webp');
    expect(info.width).toBe(320);
    expect(info.height).toBe(180);
    expect(info.mimeType).toBe('image/webp');
    expect(info.accentResolved).toBe(false);
  });

  it('breaks accent color ties deterministically without randomness', () => {
    const a = selectDominantAccentColor([
      { r: 220, g: 60, b: 60, weight: 5 },
      { r: 60, g: 220, b: 60, weight: 5 },
    ]);
    const b = selectDominantAccentColor([
      { r: 60, g: 220, b: 60, weight: 5 },
      { r: 220, g: 60, b: 60, weight: 5 },
    ]);
    expect(a.accent).toBe(b.accent);
    expect(a.accent).not.toBeNull();
  });
});

describe('Custom brand caching, path safety & offline HTML template', () => {
  it('keeps default OnSet cache key untouched and invalidates custom cache key on logo byte or text change', () => {
    const dir = makeTempDir();
    const svgPath = path.join(dir, 'acme.svg');
    const svgV1 = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#f97316"/></svg>';
    const svgV2 = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="38" fill="#f97316"/></svg>';
    fs.writeFileSync(svgPath, svgV1);

    const baseSpec = { kind: 'intro' as const, widthPx: 1280, heightPx: 720, fps: 24, audio: true };
    const defaultKey = bumperCacheKey(baseSpec);

    const assetV1 = loadBrandLogoFile(svgPath, { title: 'Acme Studio', tagline: 'acme.dev' });
    expect(assetV1.logoSha256).toBe(crypto.createHash('sha256').update(svgV1).digest('hex'));
    expect(assetV1.accentColor).toBe('#f97316');

    const keyV1 = bumperCacheKey({ ...baseSpec, customBrand: assetV1 });
    expect(keyV1).not.toBe(defaultKey);
    expect(bumperCachePath({ ONSET_BRAND_BUMPER_CACHE_DIR: dir }, { ...baseSpec, customBrand: assetV1 })).toContain(
      'custom-intro-',
    );

    const assetTitleChanged = loadBrandLogoFile(svgPath, { title: 'Acme Labs', tagline: 'acme.dev' });
    expect(bumperCacheKey({ ...baseSpec, customBrand: assetTitleChanged })).not.toBe(keyV1);

    const assetAccentChanged = loadBrandLogoFile(svgPath, {
      title: 'Acme Studio',
      tagline: 'acme.dev',
      accentColor: '#38bdf8',
    });
    expect(bumperCacheKey({ ...baseSpec, customBrand: assetAccentChanged })).not.toBe(keyV1);

    fs.writeFileSync(svgPath, svgV2);
    const assetV2 = loadBrandLogoFile(svgPath, { title: 'Acme Studio', tagline: 'acme.dev' });
    expect(bumperCacheKey({ ...baseSpec, customBrand: assetV2 })).not.toBe(keyV1);

    // 默认片场身份必须解析为 undefined，确保 100% 走原版缓存键
    const defaultAsset = resolveCustomBrandAsset({
      logoMode: 'onset',
      rawLogoPath: '',
      logoPath: '',
      title: '',
      tagline: '',
      accentColor: '',
      logoSource: 'default',
      titleSource: 'default',
      taglineSource: 'default',
      accentSource: 'default',
    });
    expect(defaultAsset).toBeUndefined();
    expect(DefaultBrandAccent).toBe('#e5a948');
  });

  it('rejects relative path traversal outside projectRoot', () => {
    const projectDir = makeTempDir();
    expect(() => loadBrandLogoFile('../escape.svg', { projectRoot: projectDir })).toThrow();
  });

  it('builds strictly offline custom HTML templates for SVG and PNG in 16:9 and 9:16', () => {
    const dir = makeTempDir();
    const pngPath = path.join(dir, 'logo.png');
    fs.writeFileSync(pngPath, makeRgbaPng(48, 48, [16, 185, 129, 255]));
    const asset = loadBrandLogoFile(pngPath, { title: 'Emerald Motion', tagline: 'emerald.studio' });

    for (const [kind, w, h] of [
      ['intro', 1280, 720],
      ['outro', 720, 1280],
    ] as const) {
      const html = buildCustomBumperHtml({ kind, widthPx: w, heightPx: h, fps: 24, brand: asset });
      expect(html).not.toMatch(/https?:\/\//i);
      expect(html).not.toContain('@import');
      expect(html).not.toContain('Math.random');
      expect(html).not.toContain('Date.now');
      expect(html).toContain('window.__renderBumperFrame');
      expect(html).toContain('window.__verifyBumperContract');
      expect(html).toContain('data:image/png;base64,');
      expect(html).toContain('Emerald Motion');
    }
  });
});

describe('Final Frame Contract & Motion Continuity utilities', () => {
  it('passes when settled frame matches target with non-blank ink, and fails on blank or drifted frames', () => {
    const w = 20;
    const h = 20;
    const makeFrame = (rect: [number, number, number, number] | null, rgb: [number, number, number]) => {
      const buf = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        buf[i * 4] = 10;
        buf[i * 4 + 1] = 10;
        buf[i * 4 + 2] = 10;
        buf[i * 4 + 3] = 255;
      }
      if (rect) {
        for (let y = rect[1]; y < rect[3]; y++) {
          for (let x = rect[0]; x < rect[2]; x++) {
            const i = (y * w + x) * 4;
            buf[i] = rgb[0];
            buf[i + 1] = rgb[1];
            buf[i + 2] = rgb[2];
          }
        }
      }
      return buf;
    };

    const target = makeFrame([4, 4, 16, 16], [230, 170, 70]);
    const exact = makeFrame([4, 4, 16, 16], [230, 170, 70]);
    const blank = makeFrame(null, [0, 0, 0]);
    const drifted = makeFrame([0, 0, 8, 8], [230, 170, 70]);

    const okReport = verifyFinalFrameContract(exact, target, w, h);
    expect(okReport.ok).toBe(true);
    expect(okReport.pixelSimilarity).toBe(1);
    expect(okReport.boundingBoxIoU).toBe(1);
    expect(okReport.inkCoverage).toBeGreaterThan(0.3);

    const blankReport = verifyFinalFrameContract(blank, target, w, h);
    expect(blankReport.ok).toBe(false);
    expect(blankReport.inkCoverage).toBe(0);

    const driftReport = verifyFinalFrameContract(drifted, target, w, h);
    expect(driftReport.ok).toBe(false);
    expect(driftReport.boundingBoxIoU).toBeLessThan(0.5);
  });

  it('detects mid-sequence black flicker and excessive frame jumps', () => {
    const smooth = checkMotionContinuity([
      { frameIndex: 0, meanLuma: 0.08, frameDiff: 0 },
      { frameIndex: 1, meanLuma: 0.14, frameDiff: 0.06 },
      { frameIndex: 2, meanLuma: 0.22, frameDiff: 0.08 },
      { frameIndex: 3, meanLuma: 0.25, frameDiff: 0.03 },
    ]);
    expect(smooth.ok).toBe(true);
    expect(smooth.flickerFrames).toEqual([]);

    const flickered = checkMotionContinuity([
      { frameIndex: 0, meanLuma: 0.2, frameDiff: 0 },
      { frameIndex: 1, meanLuma: 0.01, frameDiff: 0.19 },
      { frameIndex: 2, meanLuma: 0.21, frameDiff: 0.2 },
    ]);
    expect(flickered.ok).toBe(false);
    expect(flickered.flickerFrames).toEqual([1]);
  });
});
