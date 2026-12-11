/**
 * showcase-fx/candlestick-chart.js — Animated Financial K-Line / Candlestick Terminal.
 * Dark trading-terminal styling, deterministic OHLCV reveal, MA ribbons, volume bars,
 * animated price crosshair callout & badge.
 */
import {
  clamp,
  createPRNG,
  drawRoundedRect,
  easeInOutCubic,
  easeOutBack,
  easeOutCubic,
  get2DContext,
  lerp,
  mountCanvas,
  normalizeTime,
  resolveSize,
  SYSTEM_MONO,
  SYSTEM_SANS,
} from './common.js';

function generateDefaultCandles(count = 36, seed = 2026) {
  const rand = createPRNG(seed);
  const out = [];
  let price = 142.5;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.28) * 1.8 + (i > count * 0.58 ? 2.15 : 0.35);
    const open = price;
    const delta = (rand() - 0.44) * 5.2 + wave;
    const close = Math.max(40, open + delta);
    const high = Math.max(open, close) + rand() * 3.1 + 0.4;
    const low = Math.min(open, close) - rand() * 3.1 - 0.4;
    const volume = Math.round(180 + rand() * 520 + Math.abs(delta) * 75);
    out.push({ open, high, low, close, volume, label: `T+${String(i + 1).padStart(2, '0')}` });
    price = close;
  }
  return out;
}

function computeSMA(candles, period) {
  const res = [];
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += candles[i].close;
    if (i >= period) sum -= candles[i - period].close;
    res.push(sum / Math.min(i + 1, period));
  }
  return res;
}

export function createCandlestickChart(container, config = {}) {
  let { width, height, fps } = resolveSize(container, config);
  const { canvas, owned } = mountCanvas(container, width, height, config.canvas || null);
  const ctx = get2DContext(canvas);
  const candles =
    Array.isArray(config.candles) && config.candles.length > 0
      ? config.candles
      : generateDefaultCandles(config.count ?? 36, config.seed ?? 2026);
  const maFast = computeSMA(candles, config.fastPeriod ?? 5);
  const maSlow = computeSMA(candles, config.slowPeriod ?? 12);
  const symbol = config.symbol || 'ONSET / USD';
  const upColor = config.upColor || '#22c55e';
  const downColor = config.downColor || '#f43f5e';

  let minP = Infinity;
  let maxP = -Infinity;
  let maxVol = 1;
  for (const c of candles) {
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
    if (c.volume > maxVol) maxVol = c.volume;
  }
  const padP = (maxP - minP) * 0.14 || 1;
  minP -= padP;
  maxP += padP;

  function render(tInput) {
    const t = normalizeTime(tInput, fps);
    const portrait = height > width;
    const revealDur = Math.max(0.2, config.revealDuration ?? 2.6);
    const revealFrac = easeInOutCubic(clamp(t / revealDur, 0, 1));
    const shownFloat = revealFrac * candles.length;

    ctx.fillStyle = config.background || '#090d16';
    ctx.fillRect(0, 0, width, height);

    const padX = Math.round(width * (portrait ? 0.06 : 0.055));
    const padTop = Math.round(height * (portrait ? 0.12 : 0.11));
    const padBottom = Math.round(height * 0.1);
    const headerH = Math.round(height * (portrait ? 0.08 : 0.095));
    const chartX = padX;
    const chartY = padTop + headerH;
    const chartW = width - padX * 2 - Math.round(width * 0.065);
    const totalH = height - chartY - padBottom;
    const priceH = Math.round(totalH * 0.74);
    const volY = chartY + priceH + Math.round(totalH * 0.05);
    const volH = totalH - priceH - Math.round(totalH * 0.05);

    const yOf = (p) => chartY + priceH * (1 - (p - minP) / (maxP - minP));
    const stepX = chartW / candles.length;
    const xOf = (idx) => chartX + (idx + 0.5) * stepX;

    // Gridlines and right price axis
    ctx.strokeStyle = 'rgba(148,163,184,0.12)';
    ctx.lineWidth = 1;
    const gridRows = 5;
    const axisFont = Math.round(Math.min(width, height) * 0.017);
    ctx.font = `500 ${axisFont}px ${SYSTEM_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= gridRows; i++) {
      const gy = chartY + (priceH * i) / gridRows;
      const gp = lerp(maxP, minP, i / gridRows);
      ctx.beginPath();
      ctx.moveTo(chartX, gy);
      ctx.lineTo(chartX + chartW, gy);
      ctx.stroke();
      ctx.fillStyle = '#64748b';
      ctx.fillText(gp.toFixed(1), chartX + chartW + 12, gy);
    }

    // Volume bars & candlesticks
    const bodyW = Math.max(4, stepX * 0.58);
    const visibleCount = Math.min(candles.length, Math.ceil(shownFloat));
    for (let i = 0; i < visibleCount; i++) {
      const c = candles[i];
      const localP = easeOutCubic(clamp(shownFloat - i, 0, 1));
      const bullish = c.close >= c.open;
      const color = bullish ? upColor : downColor;
      const cx = xOf(i);

      const vh = (c.volume / maxVol) * volH * localP;
      ctx.fillStyle = bullish ? 'rgba(34,197,94,0.34)' : 'rgba(244,63,94,0.34)';
      ctx.fillRect(cx - bodyW * 0.5, volY + volH - vh, bodyW, vh);

      const midY = yOf((c.open + c.close) * 0.5);
      const hiY = lerp(midY, yOf(c.high), localP);
      const loY = lerp(midY, yOf(c.low), localP);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, bodyW * 0.14);
      ctx.beginPath();
      ctx.moveTo(cx, hiY);
      ctx.lineTo(cx, loY);
      ctx.stroke();

      const oY = lerp(midY, yOf(c.open), localP);
      const cY = lerp(midY, yOf(c.close), localP);
      const topY = Math.min(oY, cY);
      const rectH = Math.max(2, Math.abs(cY - oY));
      ctx.fillStyle = color;
      ctx.fillRect(cx - bodyW * 0.5, topY, bodyW, rectH);
    }

    // Moving average ribbons
    const drawMA = (series, stroke) => {
      if (visibleCount < 2) return;
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Math.max(2, Math.min(width, height) * 0.0026);
      ctx.beginPath();
      for (let i = 0; i < visibleCount; i++) {
        const px = xOf(i);
        const py = yOf(series[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
    };
    drawMA(maSlow, '#38bdf8');
    drawMA(maFast, '#fbbf24');

    // Header ticker strip
    const activeIdx = Math.max(0, Math.min(candles.length - 1, visibleCount - 1));
    const active = candles[activeIdx];
    const first = candles[0];
    const pct = ((active.close - first.open) / Math.max(1e-6, first.open)) * 100;
    const isUp = pct >= 0;

    ctx.fillStyle = '#f8fafc';
    ctx.font = `700 ${Math.round(Math.min(width, height) * 0.032)}px ${SYSTEM_SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(symbol, chartX, padTop + headerH * 0.36);

    const priceStr = `$${active.close.toFixed(2)}`;
    const pctStr = `${isUp ? '+' : ''}${pct.toFixed(2)}%`;
    ctx.font = `700 ${Math.round(Math.min(width, height) * 0.03)}px ${SYSTEM_MONO}`;
    const symW = ctx.measureText(symbol).width + 32;
    ctx.fillStyle = isUp ? upColor : downColor;
    ctx.fillText(priceStr, chartX + symW, padTop + headerH * 0.36);

    const badgeX = chartX + symW + ctx.measureText(priceStr).width + 18;
    const badgeFont = Math.round(Math.min(width, height) * 0.019);
    ctx.font = `700 ${badgeFont}px ${SYSTEM_MONO}`;
    const bw = ctx.measureText(pctStr).width + 22;
    const bh = Math.round(badgeFont * 1.75);
    drawRoundedRect(ctx, badgeX, padTop + headerH * 0.36 - bh * 0.5, bw, bh, bh * 0.5);
    ctx.fillStyle = isUp ? 'rgba(34,197,94,0.18)' : 'rgba(244,63,94,0.18)';
    ctx.fill();
    ctx.fillStyle = isUp ? '#4ade80' : '#fb7185';
    ctx.textAlign = 'center';
    ctx.fillText(pctStr, badgeX + bw * 0.5, padTop + headerH * 0.36 + 1);

    // Animated crosshair & focal callout card
    const focusX = xOf(activeIdx);
    const focusY = yOf(active.close);
    ctx.save();
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = 'rgba(226,232,240,0.45)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(focusX, chartY);
    ctx.lineTo(focusX, volY + volH);
    ctx.moveTo(chartX, focusY);
    ctx.lineTo(chartX + chartW, focusY);
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(focusX, focusY, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = isUp ? upColor : downColor;
    ctx.lineWidth = 3;
    ctx.stroke();

    const cardP = easeOutBack(clamp((t - 0.3) / 0.5, 0, 1));
    if (cardP > 0) {
      const cw = Math.round(Math.min(width, height) * 0.28);
      const ch = Math.round(cw * 0.38);
      const cx = clamp(focusX - cw - 18, chartX + 12, chartX + chartW - cw - 12);
      const cy = clamp(focusY - ch - 18, chartY + 12, chartY + priceH - ch - 12);
      ctx.save();
      ctx.globalAlpha = clamp(cardP, 0, 1);
      drawRoundedRect(ctx, cx, cy, cw, ch, 12);
      ctx.fillStyle = 'rgba(15,23,42,0.94)';
      ctx.fill();
      ctx.strokeStyle = isUp ? upColor : downColor;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'left';
      ctx.font = `600 ${Math.round(ch * 0.21)}px ${SYSTEM_MONO}`;
      ctx.fillText(`O ${active.open.toFixed(1)}  H ${active.high.toFixed(1)}`, cx + 14, cy + ch * 0.34);
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(`L ${active.low.toFixed(1)}  C ${active.close.toFixed(1)}`, cx + 14, cy + ch * 0.68);
      ctx.restore();
    }

    return { time: t, visibleCandles: visibleCount, close: active.close };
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
