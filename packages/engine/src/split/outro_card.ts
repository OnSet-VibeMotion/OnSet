import fs from 'node:fs';
import path from 'node:path';
import type { Toolchain } from '../mediaprobe';
import { renderSVG } from '../svgimage';

export interface OutroCardOptions {
  projectRoot: string;
  destVideo: string;
  widthPx: number;
  heightPx: number;
  fps: number;
  durationFrames: number;
  bFrames?: number;
  timescale?: number;
  nextEpisodeNumber: number;
  nextEpisodeTitle: string;
  subtitle?: string;
  look?: Record<string, string>;
  toolchain: Toolchain;
  signal?: AbortSignal;
}

function xmlEsc(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function safeColor(raw: string | undefined, fallback: string): string {
  return raw && /^#[0-9a-fA-F]{3,8}$/.test(raw.trim()) ? raw.trim() : fallback;
}

function buildOutroSvg(opts: OutroCardOptions): string {
  const bg = safeColor(opts.look?.background, '#F3EAD8');
  const surface = safeColor(opts.look?.surface, '#FAF6EE');
  const ink = safeColor(opts.look?.ink, '#2E2219');
  const accent = safeColor(opts.look?.accent, '#C94A2F');
  const w = opts.widthPx;
  const h = opts.heightPx;
  const padX = Math.round(w * 0.1);
  const cardW = w - padX * 2;
  const cardH = Math.round(h * 0.44);
  const cardY = Math.round((h - cardH) / 2);
  const nn = String(opts.nextEpisodeNumber).padStart(2, '0');
  const eyebrow = `下一集 · EP${nn}`;
  const titleChars = [...opts.nextEpisodeTitle];
  const titleLine = titleChars.length > 26 ? `${titleChars.slice(0, 26).join('')}…` : opts.nextEpisodeTitle;
  const subtitle = opts.subtitle || '点击合集继续观看下一集';
  const titleSize = Math.round(Math.min(w, h) * 0.052);
  const eyebrowSize = Math.round(titleSize * 0.46);
  const subSize = Math.round(titleSize * 0.42);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <rect width="${w}" height="${h}" fill="${bg}" />
  <rect x="${padX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="28" fill="${surface}" stroke="${ink}" stroke-opacity="0.14" stroke-width="2" />
  <rect x="${padX + 56}" y="${cardY + 56}" width="120" height="8" rx="4" fill="${accent}" />
  <text x="${padX + 56}" y="${cardY + 128}" fill="${accent}" font-size="${eyebrowSize}" font-weight="700" font-family="PingFang SC, Noto Sans SC, sans-serif">${xmlEsc(eyebrow)}</text>
  <text x="${padX + 56}" y="${cardY + Math.round(cardH * 0.56)}" fill="${ink}" font-size="${titleSize}" font-weight="700" font-family="Songti SC, Noto Serif SC, PingFang SC, serif">${xmlEsc(titleLine)}</text>
  <text x="${padX + 56}" y="${cardY + cardH - 56}" fill="${ink}" fill-opacity="0.65" font-size="${subSize}" font-family="PingFang SC, Noto Sans SC, sans-serif">${xmlEsc(subtitle)}</text>
</svg>
`;
}

/**
 * 零 HyperFrames 渲染生成 1.5s 静态「下集预告」引导卡 MP4（H.264 yuv420p BT.709 无音轨），
 * 优先复用 rsvg-convert 渲染 SVG（支持项目自带字体），不可用时退回 ffmpeg 纯色淡入淡出卡。
 */
export async function renderOutroCard(opts: OutroCardOptions): Promise<string> {
  const frames = Math.max(1, Math.round(opts.durationFrames));
  const workDir = path.dirname(opts.destVideo);
  fs.mkdirSync(workDir, { recursive: true });
  const svgPath = path.join(workDir, `.outro-ep${opts.nextEpisodeNumber}.svg`);
  const pngPath = path.join(workDir, `.outro-ep${opts.nextEpisodeNumber}.png`);
  const fadeFrames = Math.min(8, Math.floor(frames / 3));

  try {
    fs.writeFileSync(svgPath, buildOutroSvg(opts), 'utf8');
    const fontsDir = path.join(opts.projectRoot, 'assets/fonts');
    const fontDirs = fs.existsSync(fontsDir) ? [fontsDir] : [];
    let renderedPng = false;
    try {
      renderSVG(svgPath, pngPath, ...fontDirs);
      renderedPng = fs.existsSync(pngPath);
    } catch {
      renderedPng = false;
    }

    const fadeFilter =
      fadeFrames > 0
        ? `fade=t=in:s=0:n=${fadeFrames},fade=t=out:s=${frames - fadeFrames}:n=${fadeFrames},format=yuv420p`
        : 'format=yuv420p';

    const timescale =
      opts.timescale && opts.timescale > 0 ? opts.timescale : Math.max(1000, Math.round(opts.fps) * 512);
    const bfArgs = opts.bFrames !== undefined ? ['-bf', String(Math.max(0, opts.bFrames))] : ['-bf', '0'];
    const args = renderedPng
      ? [
          '-y',
          '-loop',
          '1',
          '-framerate',
          String(opts.fps),
          '-i',
          pngPath,
          '-vf',
          `scale=${opts.widthPx}:${opts.heightPx},${fadeFilter}`,
          '-frames:v',
          String(frames),
          '-r',
          String(opts.fps),
          '-fps_mode',
          'cfr',
          '-video_track_timescale',
          String(timescale),
          '-c:v',
          'libx264',
          '-preset',
          'superfast',
          ...bfArgs,
          '-pix_fmt',
          'yuv420p',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          '-colorspace',
          'bt709',
          '-an',
          '-movflags',
          '+faststart',
          opts.destVideo,
        ]
      : [
          '-y',
          '-f',
          'lavfi',
          '-i',
          `color=c=${safeColor(opts.look?.background, '#F3EAD8')}:s=${opts.widthPx}x${opts.heightPx}:r=${opts.fps}`,
          '-vf',
          fadeFilter,
          '-frames:v',
          String(frames),
          '-r',
          String(opts.fps),
          '-fps_mode',
          'cfr',
          '-video_track_timescale',
          String(timescale),
          '-c:v',
          'libx264',
          '-preset',
          'superfast',
          ...bfArgs,
          '-pix_fmt',
          'yuv420p',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          '-colorspace',
          'bt709',
          '-an',
          '-movflags',
          '+faststart',
          opts.destVideo,
        ];

    const res = await opts.toolchain.runAsync(opts.toolchain.ffmpegPath(), args, { signal: opts.signal });
    if (res.error) throw new Error(`下集引导卡编码失败：${res.stderr.toString('utf8').trim() || res.error}`);
    return opts.destVideo;
  } finally {
    fs.rmSync(svgPath, { force: true });
    fs.rmSync(pngPath, { force: true });
  }
}
