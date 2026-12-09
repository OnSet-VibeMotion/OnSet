/**
 * 方案 C（「焦点取景 · Director's Cut」）离线确定性 Canvas2D HTML 渲染模板。
 *
 * 严格零网络请求、零远端字体 @import、零随机源、零时钟依赖；
 * 通过虚拟逻辑坐标系等比缩放，原生适配 16:9（横屏）、9:16（竖屏）及任意宽高比画幅；
 * 暴露 `window.__renderBumperFrame(frameIndex)` 供无头浏览器逐帧确定性渲染。
 */
import { OnSetIconCanvasScript } from './template_icon';
import { type BumperKind, bumperFrameCount } from './types';

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

/** 计算导演取景框右上角展示的画幅比标签（如 16:9 ONSET / 9:16 ONSET / 1:1 ONSET）。 */
export function formatAspectHudLabel(widthPx: number, heightPx: number): string {
  const ratio = widthPx / Math.max(1, heightPx);
  if (Math.abs(ratio - 16 / 9) < 0.04) return '16:9  ONSET';
  if (Math.abs(ratio - 9 / 16) < 0.04) return '9:16  ONSET';
  if (Math.abs(ratio - 4 / 3) < 0.03) return '4:3  ONSET';
  if (Math.abs(ratio - 3 / 4) < 0.03) return '3:4  ONSET';
  if (Math.abs(ratio - 1) < 0.03) return '1:1  ONSET';
  const g = gcd(widthPx, heightPx);
  const w = Math.round(widthPx / g);
  const h = Math.round(heightPx / g);
  if (w <= 32 && h <= 32) return `${w}:${h}  ONSET`;
  return `${widthPx}x${heightPx}  ONSET`;
}

/** 生成自包含、零外链、逐帧确定性的方案 C 渲染 HTML 文档。 */
export function buildBumperHtml(opts: { kind: BumperKind; widthPx: number; heightPx: number; fps: number }): string {
  const { kind, widthPx, heightPx, fps } = opts;
  const totalFrames = bumperFrameCount(kind, fps);
  const duration = totalFrames / fps;
  const aspectLabel = formatAspectHudLabel(widthPx, heightPx);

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
  const ctx = canvas.getContext('2d');
  const KIND = ${JSON.stringify(kind)};
  const PX_W = ${widthPx};
  const PX_H = ${heightPx};
  const FPS = ${fps};
  const DURATION = ${duration};
  const ASPECT_LABEL = ${JSON.stringify(aspectLabel)};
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
  function drawViewfinder(W, H, t, isPortrait, kind) {
    const pad = isPortrait ? 16 : 24;
    const len = isPortrait ? 16 : 22;
    const expand = kind === 'intro'
      ? easeOutQuart(clamp01((t - 0.42) / 0.5)) * 6
      : (1 - easeOutCubic(clamp01(t / 0.5))) * 6;
    const p = pad - expand;

    ctx.save();
    ctx.strokeStyle = 'rgba(244, 206, 134, 0.42)';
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

    ctx.fillStyle = 'rgba(244, 206, 134, 0.6)';
    ctx.font = '600 9.5px ' + MONO;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const blink = Math.floor(t * 3) % 2 === 0;
    ctx.fillText(kind === 'intro' ? (blink ? '● REC  24FPS' : '  REC  24FPS') : 'FIN · 24FPS', p + 8, p + 6);
    ctx.textAlign = 'right';
    ctx.fillText(ASPECT_LABEL, W - p - 8, p + 6);
    ctx.restore();
  }

  function drawIntro(W, H, t, isPortrait) {
    const fadeOut = t > DURATION - 0.24 ? easeInOutCubic((t - (DURATION - 0.24)) / 0.24) : 0;
    const bg = ctx.createRadialGradient(W * 0.5, H * 0.46, 10, W * 0.5, H * 0.5, Math.max(W, H) * 0.72);
    bg.addColorStop(0, '#2a2117');
    bg.addColorStop(0.55, '#130f0b');
    bg.addColorStop(1, '#090705');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    let clapAngle = -20;
    if (t < 0.28) clapAngle = lerp(-12, -22, easeOutCubic(t / 0.28));
    else if (t < 0.42) { const u = (t - 0.28) / 0.14; clapAngle = lerp(-22, 0, u * u * u); }
    else if (t < 0.58) { const u = (t - 0.42) / 0.16; clapAngle = -Math.sin(u * Math.PI) * 3.8; }
    else clapAngle = 0;

    const light = t < 0.42 ? 0.08 * easeOutCubic(t / 0.42) : clamp01(0.2 + 0.8 * easeOutQuart((t - 0.42) / 0.26));

    if (t >= 0.42 && t < 1.1) {
      const u = (t - 0.42) / 0.68;
      const rad = lerp(24, Math.max(W, H) * 0.52, easeOutQuart(u));
      const g = ctx.createRadialGradient(W * 0.5, H * 0.5, rad * 0.1, W * 0.5, H * 0.5, rad);
      g.addColorStop(0, 'rgba(252, 212, 122, ' + ((1 - u) * 0.34) + ')');
      g.addColorStop(0.5, 'rgba(230, 165, 68, ' + ((1 - u) * 0.34 * 0.35) + ')');
      g.addColorStop(1, 'rgba(230, 165, 68, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }

    drawViewfinder(W, H, t, isPortrait, 'intro');

    const shiftT = easeOutQuart(clamp01((t - 0.44) / 0.42));
    const baseScale = isPortrait ? (W / 540) : Math.min(H / 520, (W / 680) * 0.74);
    const introPop = easeOutBack(clamp01(t / 0.34));
    const microShake = (t >= 0.42 && t < 0.52) ? Math.sin((t - 0.42) * 95) * (1 - (t - 0.42) / 0.10) * 2.5 : 0;
    const iconX = isPortrait ? W * 0.5 : lerp(W * 0.5, W * 0.36, shiftT);
    const iconY = isPortrait ? lerp(H * 0.48, H * 0.42, shiftT) + microShake : H * 0.5 + microShake;

    drawOnSetIcon(ctx, {
      x: iconX,
      y: iconY,
      scale: baseScale * lerp(0.84, 1.0, introPop),
      clapAngleDeg: clapAngle,
      light,
      badgeAlpha: 0.85,
      doorBeam: clamp01((t - 0.42) / 0.35) * 0.7,
      alpha: Math.max(0.18, clamp01(t / 0.22)),
    });

    const textP = easeOutQuart(clamp01((t - 0.48) / 0.42));
    if (textP > 0.01) {
      ctx.save();
      ctx.globalAlpha = textP;
      const tx = isPortrait ? W * 0.5 : lerp(W * 0.50, W * 0.47, textP);
      const ty = isPortrait ? lerp(H * 0.62, H * 0.59, textP) : H * 0.5;
      ctx.textAlign = isPortrait ? 'center' : 'left';
      ctx.textBaseline = 'middle';
      const mainSize = isPortrait ? 30 : Math.round(Math.min(H, W * 0.5625) * 0.115);
      const subSize = isPortrait ? 11 : Math.round(Math.min(H, W * 0.5625) * 0.036);

      ctx.fillStyle = '#f8efe0';
      ctx.font = '700 ' + mainSize + 'px ' + SANS;
      ctx.fillText('片场', tx, ty - mainSize * 0.32);

      const lineW = (isPortrait ? 52 : 76) * textP;
      ctx.fillStyle = '#e5a948';
      const lx = isPortrait ? W * 0.5 - lineW / 2 : tx + 2;
      ctx.fillRect(lx, ty + mainSize * 0.22, lineW, 1.8);

      ctx.fillStyle = 'rgba(242, 202, 128, 0.88)';
      ctx.font = '600 ' + subSize + 'px ' + SANS;
      ctx.fillText('O N S E T   ·   S T U D I O', tx + (isPortrait ? 0 : 2), ty + mainSize * 0.50);
      ctx.restore();
    }

    if (fadeOut > 0.001) {
      ctx.fillStyle = 'rgba(12, 9, 6, ' + fadeOut + ')';
      ctx.fillRect(0, 0, W, H);
    }
  }

  function drawOutro(W, H, t, isPortrait) {
    const fadeIn = easeOutCubic(clamp01(t / 0.32));
    const fadeOut = t > DURATION - 0.38 ? easeInOutCubic((t - (DURATION - 0.38)) / 0.38) : 0;

    const bg = ctx.createRadialGradient(W * 0.5, H * 0.38, 12, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
    bg.addColorStop(0, '#2a2117');
    bg.addColorStop(0.55, '#120e0a');
    bg.addColorStop(1, '#070503');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    for (let i = 0; i < 16; i++) {
      const px = ((i * 137.5) % 100) / 100 * W;
      const py = (((i * 61.3) % 100) / 100 * H) - t * (8 + (i % 4) * 4);
      const r = 1 + (i % 3) * 0.7;
      const a = (0.12 + 0.14 * Math.sin(t * 2.5 + i)) * fadeIn * (1 - fadeOut);
      ctx.fillStyle = 'rgba(248, 212, 134, ' + Math.max(0, a) + ')';
      ctx.beginPath();
      ctx.arc(px, ((py % H) + H) % H, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    drawViewfinder(W, H, t, isPortrait, 'outro');

    const openP = easeOutCubic(clamp01((t - 0.35) / 0.65));
    const clapAngle = lerp(0, -14, openP);
    const breath = 0.92 + 0.08 * Math.sin(t * 3.4);
    const dimEnd = t > DURATION - 0.55 ? 1 - clamp01((t - (DURATION - 0.55)) / 0.45) * 0.65 : 1;
    const light = clamp01(fadeIn * breath * dimEnd);

    const iconScale = (isPortrait ? (W / 540) : Math.min(H / 560, (W / 680) * 0.68)) * lerp(0.92, 1.0, fadeIn);
    const iconY = isPortrait ? H * 0.40 : H * 0.39;

    drawOnSetIcon(ctx, {
      x: W * 0.5,
      y: iconY,
      scale: iconScale,
      clapAngleDeg: clapAngle,
      light,
      badgeAlpha: 1,
      doorBeam: clamp01((t - 0.25) / 0.55) * (1 - fadeOut),
      alpha: Math.max(0.18, fadeIn),
    });

    const textIn = easeOutQuart(clamp01((t - 0.42) / 0.52));
    const subIn = easeOutQuart(clamp01((t - 0.68) / 0.48));
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const baseY = isPortrait ? H * 0.58 : H * 0.68;

    ctx.globalAlpha = textIn * (1 - fadeOut);
    ctx.fillStyle = 'rgba(242, 202, 128, 0.85)';
    ctx.font = '500 ' + (isPortrait ? 10 : 12) + 'px ' + SANS;
    ctx.fillText('A  V I D E O  M A D E  W I T H', W * 0.5, baseY - (isPortrait ? 20 : 22));

    ctx.fillStyle = '#faf2e4';
    ctx.font = '700 ' + (isPortrait ? 24 : 30) + 'px ' + SANS;
    ctx.fillText('片场 · OnSet', W * 0.5, baseY + (isPortrait ? 6 : 8));

    ctx.globalAlpha = subIn * (1 - fadeOut);
    ctx.fillStyle = 'rgba(220, 206, 182, 0.65)';
    ctx.font = '400 ' + (isPortrait ? 10 : 11.5) + 'px ' + SANS;
    ctx.fillText('开机即成片 · onset.vibemotion', W * 0.5, baseY + (isPortrait ? 32 : 38));
    ctx.restore();

    if (fadeOut > 0.001) {
      ctx.fillStyle = 'rgba(8, 6, 4, ' + fadeOut + ')';
      ctx.fillRect(0, 0, W, H);
    }
  }

  window.__renderBumperFrame = function (frameIndex) {
    const isPortrait = PX_H > PX_W;
    const scale = isPortrait ? Math.min(PX_W / 270, PX_H / 480) : Math.min(PX_W / 680, PX_H / 382.5);
    const W = PX_W / scale;
    const H = PX_H / scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const t = Math.max(0, Math.min(DURATION, frameIndex / FPS));
    if (KIND === 'intro') drawIntro(W, H, t, isPortrait);
    else drawOutro(W, H, t, isPortrait);
    return canvas.toDataURL('image/png');
  };
})();
</script>
</body>
</html>`;
}
