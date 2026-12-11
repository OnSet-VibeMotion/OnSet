/**
 * showcase-fx/spotlight-reveal.js — Swinging Volumetric Spotlight Text Reveal.
 * Pendulum-swinging overhead volumetric light cone sweeping across bold typography
 * with soft rim bloom, deterministic lens dust motes, and crisp reveal.
 */
import {
  clamp,
  createPRNG,
  easeOutCubic,
  get2DContext,
  lerp,
  mountCanvas,
  normalizeTime,
  resolveSize,
  SYSTEM_MONO,
  SYSTEM_SANS,
} from './common.js';

function createDustMotes(count, seed) {
  const rand = createPRNG(seed);
  const motes = [];
  for (let i = 0; i < count; i++) {
    motes.push({
      x: rand(),
      y: 0.12 + rand() * 0.78,
      r: 1.2 + rand() * 2.8,
      driftX: (rand() - 0.5) * 0.035,
      driftY: -0.01 - rand() * 0.025,
      phase: rand() * Math.PI * 2,
      alpha: 0.3 + rand() * 0.6,
    });
  }
  return motes;
}

function pointInCone(px, py, ox, oy, dirX, dirY, halfCos) {
  const vx = px - ox;
  const vy = py - oy;
  const len = Math.hypot(vx, vy);
  if (len < 1e-4) return 1;
  const dot = (vx * dirX + vy * dirY) / len;
  return clamp((dot - halfCos) / Math.max(0.001, 1 - halfCos), 0, 1);
}

export function createSpotlightReveal(container, config = {}) {
  let { width, height, fps } = resolveSize(container, config);
  const { canvas, owned } = mountCanvas(container, width, height, config.canvas || null);
  const ctx = get2DContext(canvas);
  const motes = createDustMotes(config.moteCount ?? 64, config.seed ?? 901);
  const title = config.title || 'SPOTLIGHT REVEAL';
  const subtitle = config.subtitle || 'DETERMINISTIC VOLUMETRIC MOTION';
  const kicker = config.kicker || 'ONSET SHOWCASE FX';
  const beamColor = config.beamColor || [255, 232, 178];

  function drawTypography(targetCtx, lit) {
    const portrait = height > width;
    const baseSize = Math.round(Math.min(width, height) * (portrait ? 0.088 : 0.105));
    const subSize = Math.round(baseSize * 0.27);
    const kickSize = Math.round(baseSize * 0.19);
    const cy = height * 0.52;

    targetCtx.textAlign = 'center';
    targetCtx.textBaseline = 'middle';

    if (kicker) {
      targetCtx.font = `700 ${kickSize}px ${SYSTEM_MONO}`;
      targetCtx.fillStyle = lit ? `rgb(${beamColor[0]},${beamColor[1]},${beamColor[2]})` : 'rgba(148,163,184,0.16)';
      targetCtx.fillText(kicker, width * 0.5, cy - baseSize * 0.92);
    }

    targetCtx.font = `900 ${baseSize}px ${SYSTEM_SANS}`;
    if (lit) {
      targetCtx.save();
      targetCtx.shadowColor = `rgba(${beamColor[0]},${beamColor[1]},${beamColor[2]},0.65)`;
      targetCtx.shadowBlur = Math.round(baseSize * 0.35);
      targetCtx.fillStyle = '#ffffff';
      targetCtx.fillText(title, width * 0.5, cy);
      targetCtx.restore();
    } else {
      targetCtx.fillStyle = 'rgba(30,41,59,0.55)';
      targetCtx.fillText(title, width * 0.5, cy);
      targetCtx.strokeStyle = 'rgba(148,163,184,0.16)';
      targetCtx.lineWidth = 1.5;
      targetCtx.strokeText(title, width * 0.5, cy);
    }

    if (subtitle) {
      targetCtx.font = `500 ${subSize}px ${SYSTEM_SANS}`;
      targetCtx.fillStyle = lit ? '#e2e8f0' : 'rgba(100,116,139,0.2)';
      targetCtx.fillText(subtitle, width * 0.5, cy + baseSize * 0.86);
    }
  }

  function render(tInput) {
    const t = normalizeTime(tInput, fps);
    const [r, g, b] = beamColor;

    // Dark stage room
    const bg = ctx.createRadialGradient(width * 0.5, height * 0.15, 20, width * 0.5, height * 0.55, Math.max(width, height));
    bg.addColorStop(0, '#111827');
    bg.addColorStop(0.55, '#070a12');
    bg.addColorStop(1, '#02040a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Damped pendulum swing settling gently toward center
    const omega = config.swingFrequency ?? 2.35;
    const damp = config.damping ?? 0.32;
    const maxAngle = config.maxAngle ?? 0.54;
    const swingAngle = Math.sin(t * omega - 1.15) * maxAngle * Math.exp(-t * damp);
    const intensity = easeOutCubic(clamp(t / Math.max(0.05, config.fadeIn ?? 0.45), 0, 1));

    const ox = width * 0.5;
    const oy = -height * 0.08;
    const reach = height * 1.25;
    const dirX = Math.sin(swingAngle);
    const dirY = Math.cos(swingAngle);
    const spread = config.coneSpread ?? 0.25;
    const leftX = ox + Math.sin(swingAngle - spread) * reach;
    const leftY = oy + Math.cos(swingAngle - spread) * reach;
    const rightX = ox + Math.sin(swingAngle + spread) * reach;
    const rightY = oy + Math.cos(swingAngle + spread) * reach;
    const spotX = ox + Math.tan(swingAngle) * (height * 0.62);
    const spotY = height * 0.54;
    const spotR = Math.min(width, height) * (config.spotRadiusRatio ?? 0.36);

    // Shadowed base typography
    drawTypography(ctx, false);

    // Lit typography revealed inside volumetric light cone + soft radial falloff
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(leftX, leftY);
    ctx.lineTo(rightX, rightY);
    ctx.closePath();
    ctx.clip();
    ctx.globalAlpha = intensity;
    drawTypography(ctx, true);
    ctx.restore();

    // Volumetric atmospheric beam cone (additive)
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = intensity;
    for (const [scale, alpha] of [
      [1.35, 0.11],
      [1.0, 0.2],
      [0.58, 0.16],
    ]) {
      const lx = ox + Math.sin(swingAngle - spread * scale) * reach;
      const ly = oy + Math.cos(swingAngle - spread * scale) * reach;
      const rx = ox + Math.sin(swingAngle + spread * scale) * reach;
      const ry = oy + Math.cos(swingAngle + spread * scale) * reach;
      const coneGrad = ctx.createLinearGradient(ox, oy, ox + dirX * reach, oy + dirY * reach);
      coneGrad.addColorStop(0, `rgba(${r},${g},${b},${alpha * 1.4})`);
      coneGrad.addColorStop(0.55, `rgba(${r},${g},${b},${alpha * 0.65})`);
      coneGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = coneGrad;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(lx, ly);
      ctx.lineTo(rx, ry);
      ctx.closePath();
      ctx.fill();
    }

    // Soft center rim bloom & stage floor pool
    const bloom = ctx.createRadialGradient(spotX, spotY, 8, spotX, spotY, spotR);
    bloom.addColorStop(0, `rgba(${r},${g},${b},0.22)`);
    bloom.addColorStop(0.55, `rgba(${r},${g},${b},0.07)`);
    bloom.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = bloom;
    ctx.fillRect(0, 0, width, height);

    const floorX = ox + Math.tan(swingAngle) * (height * 0.94);
    const floorY = height * 0.87;
    ctx.save();
    ctx.translate(floorX, floorY);
    ctx.scale(1.8, 0.34);
    const floorGrad = ctx.createRadialGradient(0, 0, 4, 0, 0, spotR * 0.85);
    floorGrad.addColorStop(0, `rgba(${r},${g},${b},0.28)`);
    floorGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = floorGrad;
    ctx.beginPath();
    ctx.arc(0, 0, spotR * 0.85, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Deterministic lens dust motes illuminated inside the beam
    const halfCos = Math.cos(spread * 1.15);
    for (const m of motes) {
      const mx = (((m.x + m.driftX * t) % 1) + 1) % 1;
      const my = (((m.y + m.driftY * t) % 1) + 1) % 1;
      const px = mx * width;
      const py = my * height;
      const lit = pointInCone(px, py, ox, oy, dirX, dirY, halfCos);
      if (lit <= 0.02) continue;
      const twinkle = 0.55 + 0.45 * Math.sin(t * 3.1 + m.phase);
      ctx.fillStyle = `rgba(${r},${g},${b},${(lit * m.alpha * twinkle).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(px, py, m.r * lerp(0.8, 1.35, lit), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    return { time: t, swingAngle, spotX, intensity };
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
