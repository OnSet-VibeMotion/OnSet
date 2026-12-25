/**
 * Clean-room portrait matte typography inspired by aminulzisan/kinetic-reel-editor (MIT License).
 * No upstream source was copied. Offline ESM: no fetches, font downloads, or dependencies.
 */

const Styles = Object.freeze({
  kinetic: { fps: 12, entrance: 0.55, stagger: 0.07, color: '#ffffff', accent: '#ff3158', background: '#101014', weight: 900, italic: true, rise: 54, rotate: -0.055, scale: 1.04, stroke: 2 },
  neon: { fps: 12, entrance: 0.45, stagger: 0.05, color: '#8fffff', accent: '#ff4fd8', background: '#070714', weight: 800, italic: false, rise: 28, rotate: 0, scale: 1, stroke: 3, shadow: 28 },
  glow: { fps: 10, entrance: 0.65, stagger: 0.08, color: '#fff8dc', accent: '#ffba5c', background: '#17100d', weight: 800, italic: false, rise: 34, rotate: 0.025, scale: 1.08, stroke: 1, shadow: 24 },
  canvas: { fps: 8, entrance: 0.5, stagger: 0.06, color: '#f5f0e6', accent: '#e34d37', background: '#292723', weight: 900, italic: true, rise: 42, rotate: -0.035, scale: 1.02, stroke: 5 },
  studio: { fps: 6, entrance: 0.7, stagger: 0.1, color: '#f7f7f5', accent: '#b9b9b2', background: '#181918', weight: 700, italic: false, rise: 24, rotate: 0, scale: 1, stroke: 0 },
  aqua: { fps: 12, entrance: 0.6, stagger: 0.06, color: '#d8ffff', accent: '#35ccec', background: '#071d28', weight: 800, italic: false, rise: 46, rotate: 0.035, scale: 1.03, stroke: 2, shadow: 16 },
});

export function listPortraitStyles() {
  return Object.keys(Styles);
}

export function quantizePortraitTime(timeSec, style = 'kinetic') {
  const spec = Styles[style];
  if (!spec) throw new Error(`Unknown portrait typography style: ${style}`);
  const safeTime = Number.isFinite(timeSec) ? Math.max(0, timeSec) : 0;
  return Math.floor(safeTime * spec.fps + 1e-9) / spec.fps;
}

function imageSize(image, dimension, fallback) {
  if (dimension === 'width') return image?.naturalWidth || image?.videoWidth || image?.width || fallback;
  return image?.naturalHeight || image?.videoHeight || image?.height || fallback;
}

function drawCover(ctx, image, width, height, rect) {
  if (!image) return;
  const target = rect || { x: 0, y: 0, width, height };
  if (rect) {
    ctx.drawImage(image, target.x, target.y, target.width, target.height);
    return;
  }
  const sw = imageSize(image, 'width', width);
  const sh = imageSize(image, 'height', height);
  const scale = Math.max(width / sw, height / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  ctx.drawImage(image, 0, 0, sw, sh, (width - dw) / 2, (height - dh) / 2, dw, dh);
}

function typographyLines(state) {
  if (Array.isArray(state.lines)) return state.lines.map(String).filter((line) => line.length > 0);
  return String(state.text ?? '').split(/\r?\n/).filter((line) => line.length > 0);
}

function drawTypography(ctx, state, spec, quantized, width, height) {
  const lines = typographyLines(state);
  const fontSize = Number.isFinite(state.fontSize) ? state.fontSize : Math.min(width * 0.12, height * 0.065);
  const lineHeight = fontSize * 1.08;
  const centerY = Number.isFinite(state.y) ? state.y : height * 0.48;
  const startY = centerY - ((lines.length - 1) * lineHeight) / 2;
  const flicker = [0.72, 1, 0.86, 1][Math.round(quantized * spec.fps) % 4];
  for (let index = 0; index < lines.length; index++) {
    const raw = Math.max(0, Math.min(1, (quantized - index * spec.stagger) / spec.entrance));
    const eased = 1 - (1 - raw) ** 3;
    const direction = index % 2 === 0 ? 1 : -1;
    const x = width / 2 + (1 - eased) * direction * width * 0.2;
    const y = startY + index * lineHeight + (1 - eased) * spec.rise;
    const scale = spec.scale * (0.86 + eased * 0.14);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((1 - eased) * spec.rotate * direction);
    ctx.scale(scale, scale);
    ctx.globalAlpha = (0.25 + eased * 0.75) * (state.style === 'neon' ? flicker : 1);
    ctx.font = `${spec.italic ? 'italic ' : ''}${spec.weight} ${fontSize}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.fillStyle = state.color || spec.color;
    ctx.strokeStyle = state.accent || spec.accent;
    ctx.lineWidth = spec.stroke;
    ctx.shadowColor = state.accent || spec.accent;
    ctx.shadowBlur = spec.shadow || 0;
    if (state.style === 'kinetic' || state.style === 'canvas') {
      ctx.save();
      ctx.globalAlpha *= 0.32;
      ctx.translate(-5 * direction, 3);
      if (spec.stroke) ctx.strokeText(lines[index], 0, 0, width * 0.92);
      ctx.restore();
    }
    if (spec.stroke) ctx.strokeText(lines[index], 0, 0, width * 0.92);
    ctx.fillText(lines[index], 0, 0, width * 0.92);
    ctx.restore();
  }
  return lines.length;
}

/** Composite in strict order: background plate → behind-subject typography → foreground matte. */
export function renderPortraitTypography(ctx, state = {}) {
  if (!ctx || typeof ctx.save !== 'function') throw new Error('A CanvasRenderingContext2D-compatible context is required');
  const style = state.style || 'kinetic';
  const spec = Styles[style];
  if (!spec) throw new Error(`Unknown portrait typography style: ${style}`);
  const width = state.width || ctx.canvas?.width || 1080;
  const height = state.height || ctx.canvas?.height || 1920;
  const quantizedTimeSec = quantizePortraitTime(state.timeSec || 0, style);
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
  ctx.fillStyle = state.backgroundColor || spec.background;
  ctx.fillRect(0, 0, width, height);
  if (state.backgroundPlate) drawCover(ctx, state.backgroundPlate, width, height);
  const lineCount = drawTypography(ctx, state, spec, quantizedTimeSec, width, height);
  const matte = state.subjectMatte || state.foregroundMatte || state.cutout;
  if (matte) {
    ctx.save();
    ctx.globalAlpha = Number.isFinite(state.matteOpacity) ? state.matteOpacity : 1;
    drawCover(ctx, matte, width, height, state.subjectRect);
    ctx.restore();
  }
  ctx.restore();
  return {
    style,
    quantizedTimeSec,
    lineCount,
    layers: ['background-plate', 'behind-subject-typography', 'foreground-subject-matte'],
  };
}
