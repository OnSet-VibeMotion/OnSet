/**
 * 自定义品牌片头 / 片尾（Custom Brand Intro ~1.65s & Outro ~2.45s）离线确定性渲染模板。
 *
 * - 支持 SVG（清洗后的语义分块逐层错峰入场）与光栅 PNG/WebP/JPG（轮廓描边 + 高光扫光揭幕）
 *   以及自定义标题/副标题/强调色；
 * - 严格零外链、零 Math.random()、零系统时钟；
 * - 落版静止帧严格满足 Final Frame Contract，并暴露 window.__verifyBumperContract() 供渲染管道实时验收。
 */
import type { CustomBrandAsset } from './logo_analyze';
import { formatAspectHudLabel } from './template';
import { CustomBumperScenesScript } from './template_custom_scenes';
import { CustomBumperCanvasScript } from './template_custom_script';
import { OnSetIconCanvasScript } from './template_icon';
import { type BumperKind, bumperFrameCount } from './types';

function formatCustomHudLabel(widthPx: number, heightPx: number, title: string): string {
  const base = formatAspectHudLabel(widthPx, heightPx);
  const ratio = base.split(/\s+/)[0] ?? base;
  const cleanTitle = title.trim();
  if (!cleanTitle) return `${ratio}  BRAND`;
  const clipped = cleanTitle.length > 18 ? cleanTitle.slice(0, 17) + '…' : cleanTitle;
  return `${ratio}  ${clipped.toUpperCase()}`;
}

/** 生成自包含、零外链、逐帧确定性的自定义品牌片头 / 片尾 HTML 文档。 */
export function buildCustomBumperHtml(opts: {
  kind: BumperKind;
  widthPx: number;
  heightPx: number;
  fps: number;
  brand: CustomBrandAsset;
}): string {
  const { kind, widthPx, heightPx, fps, brand } = opts;
  const totalFrames = bumperFrameCount(kind, fps);
  const duration = totalFrames / fps;
  const aspectLabel =
    brand.logoKind === 'none' && !brand.title
      ? formatAspectHudLabel(widthPx, heightPx)
      : formatCustomHudLabel(widthPx, heightPx, brand.title);

  const payload = {
    logoKind: brand.logoKind,
    dataUri: brand.dataUri,
    partUris: (brand.svgParts ?? []).map((p) => p.dataUri),
    aspectRatio: brand.aspectRatio,
    accentColor: brand.accentColor,
    accentResolved: brand.accentResolved,
    isDarkLogo: brand.isDarkLogo,
    title: brand.title,
    tagline: brand.tagline,
  };

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<style>
  html, body { margin: 0; padding: 0; width: ${widthPx}px; height: ${heightPx}px; overflow: hidden; background: #090705; }
  canvas { display: block; width: ${widthPx}px; height: ${heightPx}px; }
</style>
</head>
<body>
<canvas id="stage" width="${widthPx}" height="${heightPx}"></canvas>
<script>
(() => {
  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const KIND = ${JSON.stringify(kind)};
  const PX_W = ${widthPx};
  const PX_H = ${heightPx};
  const FPS = ${fps};
  const DURATION = ${duration};
  const ASPECT_LABEL = ${JSON.stringify(aspectLabel)};
  const BRAND = ${JSON.stringify(payload)};
  const SANS = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "WenQuanYi Zen Hei", sans-serif';
  const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);
  const easeOutQuart = (t) => 1 - Math.pow(1 - clamp01(t), 4);
  const easeInOutCubic = (t) => {
    const u = clamp01(t);
    return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
  };
  const easeOutBack = (t) => {
    const u = clamp01(t);
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
  };
${OnSetIconCanvasScript}
${CustomBumperCanvasScript}

  let fullImg = null;
  let partImgs = [];
  let rasterMeta = null;
  let accentHex = BRAND.accentColor || '#e5a948';
  let accentRgb = parseHexRgb(accentHex);
  let isDarkLogo = !!BRAND.isDarkLogo;
  let effectiveAspect = BRAND.aspectRatio || 1;
  let lastLogoBox = null;

  function drawViewfinder(W, H, t, isPortrait, kind) {
    const pad = isPortrait ? 16 : 24;
    const len = isPortrait ? 16 : 22;
    const expand = kind === 'intro'
      ? easeOutQuart(clamp01((t - 0.42) / 0.5)) * 6
      : (1 - easeOutCubic(clamp01(t / 0.5))) * 6;
    const p = pad - expand;
    const hudRgb = mixRgb(accentRgb, [255, 244, 214], 0.35);

    ctx.save();
    ctx.strokeStyle = rgba(hudRgb, 0.44);
    ctx.lineWidth = 1.4;
    for (const [cx, cy, dx, dy] of [
      [p, p, 1, 1],
      [W - p, p, -1, 1],
      [p, H - p, 1, -1],
      [W - p, H - p, -1, -1],
    ]) {
      ctx.beginPath();
      ctx.moveTo(cx + dx * len, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + dy * len);
      ctx.stroke();
    }
    ctx.fillStyle = rgba(hudRgb, 0.64);
    ctx.font = '600 9.5px ' + MONO;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const blink = Math.floor(t * 3) % 2 === 0;
    ctx.fillText(kind === 'intro' ? (blink ? '● REC  24FPS' : '  REC  24FPS') : 'FIN · 24FPS', p + 8, p + 6);
    ctx.textAlign = 'right';
    ctx.fillText(ASPECT_LABEL, W - p - 8, p + 6);
    ctx.restore();
  }

  function drawStaticTargetLogo(c, box) {
    if (BRAND.logoKind === 'raster' && fullImg && rasterMeta) {
      const cr = rasterMeta.crop;
      c.drawImage(fullImg, cr.sx, cr.sy, cr.sw, cr.sh, box.x, box.y, box.w, box.h);
    } else if (BRAND.logoKind === 'svg' && fullImg) {
      c.drawImage(fullImg, box.x, box.y, box.w, box.h);
    }
  }

  function drawCustomLogo(box, t, kind, light) {
    const settleEnd = kind === 'intro' ? 0.78 : 0.92;
    const settled = t >= settleEnd;
    const badgeAlpha = kind === 'intro'
      ? Math.max(0.18, clamp01(t / 0.24)) * 0.92
      : Math.max(0.18, easeOutCubic(clamp01(t / 0.34))) * 0.94;
    drawMedallion(ctx, box, accentRgb, isDarkLogo, badgeAlpha, light);

    if (BRAND.logoKind === 'none') {
      const clapAngle = kind === 'intro'
        ? (t < 0.28 ? lerp(-12, -22, easeOutCubic(t / 0.28)) : t < 0.42 ? lerp(-22, 0, Math.pow((t - 0.28) / 0.14, 3)) : 0)
        : lerp(0, -14, easeOutCubic(clamp01((t - 0.35) / 0.65)));
      drawOnSetIcon(ctx, {
        x: box.cx,
        y: box.cy,
        scale: Math.min(box.w, box.h) / 170,
        clapAngleDeg: clapAngle,
        light,
        badgeAlpha: 0,
        doorBeam: clamp01((t - 0.38) / 0.35) * 0.6,
        alpha: Math.max(0.2, clamp01(t / 0.22)),
      });
      return;
    }

    if (settled) {
      ctx.save();
      drawStaticTargetLogo(ctx, box);
      ctx.restore();
      return;
    }

    if (BRAND.logoKind === 'svg' && partImgs.length > 0) {
      const n = partImgs.length;
      const windowSpan = kind === 'intro' ? 0.36 : 0.44;
      const partDur = kind === 'intro' ? 0.34 : 0.38;
      const step = n > 1 ? windowSpan / (n - 1) : 0;
      const baseStart = kind === 'intro' ? 0.06 : 0.08;

      for (let i = 0; i < n; i++) {
        const local = clamp01((t - (baseStart + i * step)) / partDur);
        if (local <= 0.001) continue;
        const pop = easeOutBack(local);
        const alpha = easeOutCubic(local);
        const sc = lerp(0.84, 1.0, pop);
        const dir = i % 2 === 0 ? -1 : 1;
        const dy = (1 - easeOutQuart(local)) * 8 * dir;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(box.cx, box.cy + dy);
        ctx.scale(sc, sc);
        ctx.drawImage(partImgs[i], -box.w / 2, -box.h / 2, box.w, box.h);
        ctx.restore();
      }
      return;
    }

    if (BRAND.logoKind === 'raster' && fullImg && rasterMeta) {
      const cr = rasterMeta.crop;
      const contourIn = easeOutCubic(clamp01(t / 0.34));
      const revealStart = kind === 'intro' ? 0.32 : 0.22;
      const revealDur = kind === 'intro' ? 0.42 : 0.56;
      const wipe = easeOutQuart(clamp01((t - revealStart) / revealDur));
      const bounce = kind === 'intro'
        ? lerp(0.90, 1.0, easeOutBack(clamp01(t / 0.46)))
        : lerp(0.94, 1.0, easeOutCubic(clamp01(t / 0.48)));

      ctx.save();
      ctx.translate(box.cx, box.cy);
      ctx.scale(bounce, bounce);
      const bx = -box.w / 2, by = -box.h / 2;

      if (wipe < 0.995) {
        ctx.save();
        ctx.globalAlpha = contourIn * (1 - wipe * 0.85) * 0.45;
        ctx.drawImage(rasterMeta.silCanvas, bx, by, box.w, box.h);
        ctx.globalAlpha = contourIn * (1 - wipe * 0.7);
        ctx.drawImage(rasterMeta.edgeCanvas, bx, by, box.w, box.h);
        ctx.restore();
      }

      if (wipe > 0.005) {
        ctx.save();
        const diag = box.w + box.h;
        const cut = -box.h + diag * wipe * 1.15;
        ctx.beginPath();
        ctx.moveTo(bx - 6, by - 6);
        ctx.lineTo(bx + cut + box.h, by - 6);
        ctx.lineTo(bx + cut, by + box.h + 6);
        ctx.lineTo(bx - 6, by + box.h + 6);
        ctx.closePath();
        ctx.clip();
        ctx.globalAlpha = clamp01(wipe * 1.35);
        ctx.drawImage(fullImg, cr.sx, cr.sy, cr.sw, cr.sh, bx, by, box.w, box.h);
        ctx.restore();

        if (wipe > 0.08 && wipe < 0.94) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(bx, by, box.w, box.h);
          ctx.clip();
          const sx = bx + lerp(-box.w * 0.3, box.w * 1.25, wipe);
          const sweep = ctx.createLinearGradient(sx - 28, by, sx + 28, by + box.h);
          sweep.addColorStop(0, 'rgba(255,255,255,0)');
          sweep.addColorStop(0.5, rgba(mixRgb(accentRgb, [255, 255, 255], 0.65), 0.34 * (1 - wipe)));
          sweep.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = sweep;
          ctx.fillRect(bx, by, box.w, box.h);
          ctx.restore();
        }
      }
      ctx.restore();
    }
  }
${CustomBumperScenesScript}

  function renderFrameInternal(frameIndex) {
    const isPortrait = PX_H > PX_W;
    const scale = isPortrait ? Math.min(PX_W / 270, PX_H / 480) : Math.min(PX_W / 680, PX_H / 382.5);
    const W = PX_W / scale;
    const H = PX_H / scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const t = Math.max(0, Math.min(DURATION, frameIndex / FPS));
    if (KIND === 'intro') drawIntro(W, H, t, isPortrait);
    else drawOutro(W, H, t, isPortrait);
    return { scale, W, H };
  }

  window.__bumperReady = false;
  window.__bumperError = '';

  window.__renderBumperFrame = function (frameIndex) {
    if (!window.__bumperReady) throw new Error(window.__bumperError || '自定义品牌资源尚未加载完成');
    renderFrameInternal(frameIndex);
    return canvas.toDataURL('image/png');
  };

  (async () => {
    try {
      if (BRAND.logoKind === 'svg' && BRAND.dataUri) {
        fullImg = await loadImageDataUri(BRAND.dataUri);
        partImgs = [];
        for (const uri of BRAND.partUris || []) {
          partImgs.push(await loadImageDataUri(uri));
        }
      } else if (BRAND.logoKind === 'raster' && BRAND.dataUri) {
        fullImg = await loadImageDataUri(BRAND.dataUri);
        rasterMeta = analyzeRasterCanvas(fullImg, BRAND.accentColor, !!BRAND.accentResolved, !!BRAND.isDarkLogo);
        accentHex = rasterMeta.accent;
        accentRgb = parseHexRgb(accentHex);
        isDarkLogo = rasterMeta.isDark;
        if (rasterMeta.crop.sh > 0) effectiveAspect = rasterMeta.crop.sw / rasterMeta.crop.sh;
      }
      window.__bumperReady = true;
    } catch (err) {
      window.__bumperError = err && err.message ? err.message : String(err);
      window.__bumperReady = false;
    }
  })();
})();
</script>
</body>
</html>`;
}
