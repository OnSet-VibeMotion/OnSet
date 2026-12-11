/**
 * showcase-fx/vinyl-player.js — Vinyl Record Player & Marquee.
 * Spinning vinyl disc with procedural micro-groove specular sheen, pivoted tonearm drop,
 * custom/procedural album cover label, and seamless looping track-title/lyric marquee.
 */
import {
  clamp,
  drawRoundedRect,
  easeInOutCubic,
  get2DContext,
  lerp,
  mountCanvas,
  normalizeTime,
  resolveSize,
  SYSTEM_MONO,
  SYSTEM_SANS,
} from './common.js';

function drawProceduralLabel(ctx, r, title, artist, accent) {
  const grad = ctx.createRadialGradient(-r * 0.25, -r * 0.25, r * 0.1, 0, 0, r);
  grad.addColorStop(0, accent);
  grad.addColorStop(0.68, '#1e1b4b');
  grad.addColorStop(1, '#0f172a');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = Math.max(1.5, r * 0.02);
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.86, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${Math.round(r * 0.22)}px ${SYSTEM_SANS}`;
  ctx.fillText(title.slice(0, 14), 0, -r * 0.42);
  ctx.fillStyle = 'rgba(226,232,240,0.82)';
  ctx.font = `600 ${Math.round(r * 0.14)}px ${SYSTEM_MONO}`;
  ctx.fillText(artist.slice(0, 18), 0, r * 0.46);
  ctx.fillStyle = '#fbbf24';
  ctx.font = `700 ${Math.round(r * 0.12)}px ${SYSTEM_MONO}`;
  ctx.fillText('SIDE A • 33⅓ RPM', 0, r * 0.68);
}

function drawMarquee(ctx, width, y, height, text, t, speed, accent) {
  ctx.save();
  ctx.fillStyle = 'rgba(15,23,42,0.82)';
  ctx.fillRect(0, y, width, height);
  ctx.fillStyle = `${accent}44`;
  ctx.fillRect(0, y, width, 1.5);
  ctx.fillRect(0, y + height - 1.5, width, 1.5);

  const fontSize = Math.round(height * 0.46);
  ctx.font = `600 ${fontSize}px ${SYSTEM_SANS}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const unit = `${text}   ✦   `;
  const unitW = Math.max(120, ctx.measureText(unit).width);
  const offset = -((t * speed) % unitW);
  ctx.fillStyle = '#f1f5f9';
  for (let x = offset; x < width + unitW; x += unitW) {
    ctx.fillText(unit, x, y + height * 0.52);
  }

  // Edge fade masks
  const edgeW = Math.round(width * 0.12);
  const leftFade = ctx.createLinearGradient(0, 0, edgeW, 0);
  leftFade.addColorStop(0, '#090c14');
  leftFade.addColorStop(1, 'rgba(9,12,20,0)');
  ctx.fillStyle = leftFade;
  ctx.fillRect(0, y, edgeW, height);

  const rightFade = ctx.createLinearGradient(width - edgeW, 0, width, 0);
  rightFade.addColorStop(0, 'rgba(9,12,20,0)');
  rightFade.addColorStop(1, '#090c14');
  ctx.fillStyle = rightFade;
  ctx.fillRect(width - edgeW, y, edgeW, height);
  ctx.restore();
}

export function createVinylPlayer(container, config = {}) {
  let { width, height, fps } = resolveSize(container, config);
  const { canvas, owned } = mountCanvas(container, width, height, config.canvas || null);
  const ctx = get2DContext(canvas);
  const title = config.title || 'MIDNIGHT TELEMETRY';
  const artist = config.artist || 'ONSET STUDIO';
  const marqueeText = config.marqueeText || `NOW PLAYING — ${title} — ${artist} — DETERMINISTIC STEREO MIX`;
  const accent = config.accent || '#f97316';
  const rpm = config.rpm ?? 33.33;
  const coverImage = config.coverImage || null;

  function render(tInput) {
    const t = normalizeTime(tInput, fps);
    const portrait = height > width;
    const minDim = Math.min(width, height);

    const bg = ctx.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, config.backdropStart || '#090c14');
    bg.addColorStop(1, config.backdropEnd || '#18131d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Plinth deck
    const deckW = Math.round(portrait ? width * 0.86 : minDim * 1.18);
    const deckH = Math.round(portrait ? minDim * 0.94 : minDim * 0.78);
    const deckX = Math.round((width - deckW) * 0.5);
    const deckY = Math.round((height - deckH) * 0.48);

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.65)';
    ctx.shadowBlur = 44;
    ctx.shadowOffsetY = 20;
    drawRoundedRect(ctx, deckX, deckY, deckW, deckH, 26);
    const plinthGrad = ctx.createLinearGradient(deckX, deckY, deckX + deckW, deckY + deckH);
    plinthGrad.addColorStop(0, '#27272a');
    plinthGrad.addColorStop(0.5, '#18181b');
    plinthGrad.addColorStop(1, '#27201c');
    ctx.fillStyle = plinthGrad;
    ctx.fill();
    ctx.restore();

    drawRoundedRect(ctx, deckX, deckY, deckW, deckH, 26);
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Turntable platter & vinyl disc
    const platterR = Math.round(Math.min(deckW * 0.39, deckH * 0.43));
    const cx = Math.round(deckX + (portrait ? deckW * 0.44 : deckW * 0.42));
    const cy = Math.round(deckY + deckH * 0.5);

    // Metallic platter rim with strobe dots
    ctx.beginPath();
    ctx.arc(cx, cy, platterR + 10, 0, Math.PI * 2);
    ctx.fillStyle = '#3f3f46';
    ctx.fill();
    const spinRad = (t * rpm * Math.PI * 2) / 60;
    ctx.fillStyle = '#a1a1aa';
    const dotCount = 48;
    for (let i = 0; i < dotCount; i++) {
      const a = spinRad + (i / dotCount) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * (platterR + 5), cy + Math.sin(a) * (platterR + 5), 2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Black vinyl body
    ctx.beginPath();
    ctx.arc(cx, cy, platterR, 0, Math.PI * 2);
    ctx.fillStyle = '#09090b';
    ctx.fill();

    // Procedural concentric micro-grooves
    const labelR = Math.round(platterR * 0.36);
    for (let r = labelR + 12; r < platterR - 5; r += 4) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      const isTrackGap = Math.abs(r - platterR * 0.62) < 3 || Math.abs(r - platterR * 0.8) < 3;
      ctx.strokeStyle = isTrackGap ? 'rgba(255,255,255,0.11)' : 'rgba(255,255,255,0.045)';
      ctx.lineWidth = isTrackGap ? 1.5 : 0.9;
      ctx.stroke();
    }

    // Dual-lobe anisotropic specular sheen across grooves
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.55 + Math.sin(t * 0.6) * 0.08);
    for (const sign of [1, -1]) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, platterR, sign > 0 ? -0.28 : Math.PI - 0.28, sign > 0 ? 0.28 : Math.PI + 0.28);
      ctx.closePath();
      const sheen = ctx.createRadialGradient(0, 0, labelR, 0, 0, platterR);
      sheen.addColorStop(0, 'rgba(255,255,255,0)');
      sheen.addColorStop(0.5, 'rgba(255,255,255,0.13)');
      sheen.addColorStop(1, 'rgba(255,255,255,0.02)');
      ctx.fillStyle = sheen;
      ctx.fill();
    }
    ctx.restore();

    // Rotating center album cover label
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(spinRad);
    ctx.beginPath();
    ctx.arc(0, 0, labelR, 0, Math.PI * 2);
    ctx.clip();
    if (coverImage) {
      ctx.drawImage(coverImage, -labelR, -labelR, labelR * 2, labelR * 2);
    } else {
      drawProceduralLabel(ctx, labelR, title, artist, accent);
    }
    ctx.restore();

    // Center metallic spindle
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(5, platterR * 0.036), 0, Math.PI * 2);
    ctx.fillStyle = '#e4e4e7';
    ctx.fill();

    // Pivoted tonearm drop + gradual groove tracking
    const pivotX = Math.round(deckX + deckW * 0.855);
    const pivotY = Math.round(deckY + deckH * 0.24);
    const dropStart = config.armDropStart ?? 0.2;
    const dropDur = Math.max(0.15, config.armDropDuration ?? 0.85);
    const dropP = easeInOutCubic(clamp((t - dropStart) / dropDur, 0, 1));
    const trackFrac = clamp((t - (dropStart + dropDur)) / Math.max(1, config.trackDuration ?? 18), 0, 1);
    const restAngle = 0.06;
    const activeAngle = lerp(0.46, 0.72, trackFrac);
    const armAngle = lerp(restAngle, activeAngle, dropP);
    const armLen = Math.round(platterR * 1.18);

    // Pivot gimbal base
    ctx.beginPath();
    ctx.arc(pivotX, pivotY, platterR * 0.13, 0, Math.PI * 2);
    ctx.fillStyle = '#27272a';
    ctx.fill();
    ctx.strokeStyle = '#71717a';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.save();
    ctx.translate(pivotX, pivotY);
    ctx.rotate(armAngle);
    ctx.strokeStyle = '#d4d4d8';
    ctx.lineWidth = Math.max(5, platterR * 0.032);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -platterR * 0.22);
    ctx.lineTo(0, armLen * 0.68);
    ctx.quadraticCurveTo(0, armLen * 0.88, -platterR * 0.14, armLen);
    ctx.stroke();

    // Counterweight & headshell cartridge
    drawRoundedRect(ctx, -10, -platterR * 0.28, 20, platterR * 0.13, 4);
    ctx.fillStyle = '#52525b';
    ctx.fill();
    ctx.save();
    ctx.translate(-platterR * 0.14, armLen);
    ctx.rotate(0.32);
    drawRoundedRect(ctx, -10, -6, 20, 32, 4);
    ctx.fillStyle = '#18181b';
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.fillRect(-6, 18, 12, 8);
    ctx.restore();
    ctx.restore();

    // Deterministic beat-synced mini LED equalizer on bottom-right plinth
    const eqX = deckX + deckW * 0.76;
    const eqY = deckY + deckH * 0.84;
    const bars = 8;
    for (let i = 0; i < bars; i++) {
      const wave = 0.25 + 0.75 * Math.abs(Math.sin(t * (3.8 + i * 0.65) + i * 1.1));
      const bh = Math.round(wave * deckH * 0.08 * (0.2 + 0.8 * dropP));
      ctx.fillStyle = i > 5 ? accent : '#38bdf8';
      ctx.fillRect(eqX + i * 11, eqY - bh, 7, bh);
    }

    // Seamless looping track-title / lyric marquee strip
    const marqueeH = Math.round(Math.min(width, height) * 0.072);
    const marqueeY = Math.round(height - marqueeH - Math.min(width, height) * 0.035);
    drawMarquee(ctx, width, marqueeY, marqueeH, marqueeText, t, config.marqueeSpeed ?? 125, accent);

    return { time: t, spinRad, armAngle, dropProgress: dropP };
  }

  function resize(w, h) {
    width = Math.max(64, Math.round(w));
    height = Math.max(64, Math.round(h));
    canvas.width = width;
    canvas.height = height;
  }

  function dispose() {
    if (owned && canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  return { canvas, render, resize, dispose };
}
