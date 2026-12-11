/**
 * showcase-fx/fisheye-focus.js — Screen-Capture Fisheye Focus + Curved Highlight Callouts.
 * WebGL barrel distortion + scanline/moire interference + vignette + focus dolly push +
 * perspective-warped highlight callout rectangles & slide-in annotation labels.
 */
import {
  clamp,
  createQuadProgram,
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

const FRAG_SRC = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTexture;
uniform vec2 uFocus;
uniform float uZoom;
uniform float uDistortion;
uniform float uScanline;
uniform float uVignette;
uniform float uChromatic;
uniform vec2 uResolution;
uniform float uTime;

vec2 warpUV(vec2 uv, float k, vec2 focus, float zoom) {
  vec2 centered = uv - 0.5;
  float r2 = dot(centered, centered);
  float factor = 1.0 + k * r2 + k * 0.35 * r2 * r2;
  vec2 fisheye = centered * factor + 0.5;
  vec2 zoomed = (fisheye - 0.5) / max(0.25, zoom) + focus;
  return zoomed;
}

void main() {
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  vec2 sampleUv = warpUV(uv, uDistortion, uFocus, uZoom);
  float edgeMask = step(0.0, sampleUv.x) * step(sampleUv.x, 1.0) * step(0.0, sampleUv.y) * step(sampleUv.y, 1.0);
  vec2 dir = (uv - 0.5) * uChromatic;
  vec2 uvR = clamp(sampleUv + dir, 0.0, 1.0);
  vec2 uvG = clamp(sampleUv, 0.0, 1.0);
  vec2 uvB = clamp(sampleUv - dir, 0.0, 1.0);
  vec3 col = vec3(
    texture2D(uTexture, uvR).r,
    texture2D(uTexture, uvG).g,
    texture2D(uTexture, uvB).b
  ) * edgeMask;

  float scanY = sin(uv.y * uResolution.y * 1.45 + uTime * 2.0) * 0.5 + 0.5;
  float moire = sin((uv.x * 220.0 + uv.y * 80.0) + length(uv - 0.5) * 32.0) * 0.5 + 0.5;
  col *= 1.0 - uScanline * (0.09 * scanY + 0.04 * moire);

  float dist = length((uv - 0.5) * vec2(1.15, 1.0));
  float vig = smoothstep(0.32, 0.92, dist);
  col *= 1.0 - vig * uVignette;
  gl_FragColor = vec4(col, 1.0);
}
`;

function buildProceduralScreen(width, height, title) {
  const cv = document.createElement('canvas');
  cv.width = width;
  cv.height = height;
  const ctx = get2DContext(cv);
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, '#0b1020');
  bg.addColorStop(1, '#151c32');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const pad = Math.round(Math.min(width, height) * 0.045);
  const topH = Math.round(height * 0.075);
  ctx.fillStyle = '#141a2e';
  ctx.fillRect(0, 0, width, topH);
  ctx.strokeStyle = 'rgba(148,163,184,0.18)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, topH);
  ctx.lineTo(width, topH);
  ctx.stroke();

  const colors = ['#ff5f56', '#ffbd2e', '#27c93f'];
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = colors[i];
    ctx.beginPath();
    ctx.arc(pad + i * 22, topH * 0.5, 6.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#e2e8f0';
  ctx.font = `600 ${Math.round(height * 0.022)}px ${SYSTEM_SANS}`;
  ctx.textBaseline = 'middle';
  ctx.fillText(title || 'OnSet Studio — Telemetry & Render Pipeline', pad + 82, topH * 0.5);

  const cols = width > height ? 3 : 2;
  const gap = Math.round(pad * 0.65);
  const cardW = (width - pad * 2 - gap * (cols - 1)) / cols;
  const cardH = Math.round(height * 0.22);
  const metrics = [
    ['FRAME BUDGET', '16.4 ms', '+99.2% OK', '#38bdf8'],
    ['RENDER QUEUE', '12 / 12', 'DETERMINISTIC', '#34d399'],
    ['LUMA STABILITY', '0.004 Δ', 'NO FLICKER', '#a78bfa'],
  ];
  for (let i = 0; i < cols; i++) {
    const x = pad + i * (cardW + gap);
    const y = topH + pad;
    drawRoundedRect(ctx, x, y, cardW, cardH, 16);
    ctx.fillStyle = 'rgba(30,41,59,0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.stroke();
    const [k, v, badge, accent] = metrics[i % metrics.length];
    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 ${Math.round(height * 0.017)}px ${SYSTEM_MONO}`;
    ctx.fillText(k, x + 22, y + 34);
    ctx.fillStyle = '#f8fafc';
    ctx.font = `700 ${Math.round(height * 0.044)}px ${SYSTEM_MONO}`;
    ctx.fillText(v, x + 22, y + cardH * 0.54);
    ctx.fillStyle = accent;
    ctx.font = `600 ${Math.round(height * 0.017)}px ${SYSTEM_MONO}`;
    ctx.fillText(badge, x + 22, y + cardH - 28);
  }

  const panelY = topH + pad * 2 + cardH;
  const panelH = height - panelY - pad;
  drawRoundedRect(ctx, pad, panelY, width - pad * 2, panelH, 18);
  ctx.fillStyle = 'rgba(15,23,42,0.92)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(56,189,248,0.28)';
  ctx.stroke();

  const lines = [
    '01  import { createFisheyeFocus } from "./vendor/showcase-fx/index.js";',
    '02  const fx = createFisheyeFocus(stage, { distortion: 0.24, zoom: 1.38 });',
    '03  // Deterministic frame-driven camera push onto critical UI callout',
    '04  timeline.eventCallback("onUpdate", () => fx.render(timeline.time()));',
    '05  const probe = await analyzeBlinkMap("scene-001.mp4"); // passed: true',
    '06  export const renderContract = { deterministic: true, offline: true };',
  ];
  const lineH = Math.max(24, Math.round(panelH / (lines.length + 2.2)));
  ctx.font = `500 ${Math.round(Math.min(width, height) * 0.022)}px ${SYSTEM_MONO}`;
  for (let i = 0; i < lines.length; i++) {
    const ly = panelY + 42 + i * lineH;
    if (i === 1) {
      ctx.fillStyle = 'rgba(56,189,248,0.14)';
      ctx.fillRect(pad + 14, ly - lineH * 0.55, width - pad * 2 - 28, lineH * 0.95);
    }
    ctx.fillStyle = i === 2 ? '#64748b' : i === 1 ? '#7dd3fc' : '#cbd5e1';
    ctx.fillText(lines[i], pad + 28, ly);
  }
  return cv;
}

/** Map source-normalized point (sx, sy) into distorted screen UV space via Newton refinement. */
function sourceToScreenUV(sx, sy, k, focusX, focusY, zoom) {
  const targetX = (sx - focusX) * zoom + 0.5;
  const targetY = (sy - focusY) * zoom + 0.5;
  let cx = targetX - 0.5;
  let cy = targetY - 0.5;
  for (let i = 0; i < 6; i++) {
    const r2 = cx * cx + cy * cy;
    const f = 1 + k * r2 + k * 0.35 * r2 * r2;
    const errX = cx * f - (targetX - 0.5);
    const errY = cy * f - (targetY - 0.5);
    const df = Math.max(0.25, f + 2 * k * r2);
    cx -= errX / df;
    cy -= errY / df;
  }
  return [cx + 0.5, cy + 0.5];
}

function initWebGL(canvas) {
  return createQuadProgram(canvas, FRAG_SRC, [
    'uTexture',
    'uFocus',
    'uZoom',
    'uDistortion',
    'uScanline',
    'uVignette',
    'uChromatic',
    'uResolution',
    'uTime',
  ]);
}

function drawCurvedCallout(ctx, width, height, callout, k, fx, fy, zoom, t) {
  const start = callout.startTime ?? 0.4;
  const p = clamp((t - start) / (callout.enterDuration ?? 0.55), 0, 1);
  if (p <= 0) return;
  const ep = easeOutBack(p, 1.25);
  const x0 = callout.x ?? 0.14;
  const y0 = callout.y ?? 0.52;
  const cw = callout.w ?? 0.44;
  const ch = callout.h ?? 0.1;
  const color = callout.color || '#38bdf8';
  const segs = 12;

  const pts = [];
  for (let i = 0; i <= segs; i++) pts.push(sourceToScreenUV(x0 + (cw * i) / segs, y0, k, fx, fy, zoom));
  for (let i = 1; i <= segs; i++) pts.push(sourceToScreenUV(x0 + cw, y0 + (ch * i) / segs, k, fx, fy, zoom));
  for (let i = 1; i <= segs; i++) pts.push(sourceToScreenUV(x0 + cw - (cw * i) / segs, y0 + ch, k, fx, fy, zoom));
  for (let i = 1; i < segs; i++) pts.push(sourceToScreenUV(x0, y0 + ch - (ch * i) / segs, k, fx, fy, zoom));

  ctx.save();
  ctx.globalAlpha = clamp(p * 1.4, 0, 1);
  ctx.beginPath();
  pts.forEach(([ux, uy], idx) => {
    const px = ux * width;
    const py = uy * height;
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.fillStyle = `${color}22`;
  ctx.fill();
  ctx.lineWidth = Math.max(2.5, Math.min(width, height) * 0.0038);
  ctx.strokeStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 14;
  ctx.stroke();
  ctx.shadowBlur = 0;

  if (callout.label) {
    const [ax, ay] = sourceToScreenUV(x0 + cw * 0.5, y0, k, fx, fy, zoom);
    const anchorX = ax * width;
    const anchorY = ay * height;
    const slideOffset = (1 - easeOutCubic(p)) * 36;
    const fontSize = Math.round(Math.min(width, height) * 0.025);
    ctx.font = `700 ${fontSize}px ${SYSTEM_SANS}`;
    const labelW = ctx.measureText(callout.label).width + 38;
    const labelH = Math.round(fontSize * 1.95);
    const lx = clamp(anchorX - labelW * 0.5 + slideOffset, 24, width - labelW - 24);
    const ly = clamp(anchorY - labelH - 28, 24, height - labelH - 24);

    ctx.beginPath();
    ctx.moveTo(anchorX, anchorY);
    ctx.lineTo(lx + labelW * 0.5, ly + labelH);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.save();
    ctx.translate(lx + labelW * 0.5, ly + labelH * 0.5);
    ctx.scale(lerp(0.9, 1, ep), lerp(0.9, 1, ep));
    drawRoundedRect(ctx, -labelW * 0.5, -labelH * 0.5, labelW, labelH, labelH * 0.5);
    ctx.fillStyle = 'rgba(15,23,42,0.94)';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(callout.label, 0, 1);
    ctx.restore();
  }
  ctx.restore();
}

export function createFisheyeFocus(container, config = {}) {
  let { width, height, fps } = resolveSize(container, config);
  const { canvas, owned } = mountCanvas(container, width, height, config.canvas || null);
  const ctx = get2DContext(canvas);
  const glCanvas = document.createElement('canvas');
  glCanvas.width = width;
  glCanvas.height = height;
  const glState = config.renderer === '2d' ? null : initWebGL(glCanvas);
  let source = config.source || buildProceduralScreen(width, height, config.screenTitle);
  const callouts = config.callouts || [
    { x: 0.06, y: 0.56, w: 0.72, h: 0.09, label: 'Deterministic Frame Hook', startTime: 0.45, color: '#38bdf8' },
  ];

  const evalFocus = (t) => {
    const startZoom = config.startZoom ?? 1.02;
    const endZoom = config.endZoom ?? 1.42;
    const pushStart = config.pushStart ?? 0.2;
    const pushDuration = config.pushDuration ?? 2.2;
    const p = easeInOutCubic(clamp((t - pushStart) / Math.max(0.01, pushDuration), 0, 1));
    const fromX = config.fromFocus?.[0] ?? 0.5;
    const fromY = config.fromFocus?.[1] ?? 0.5;
    const toX = config.toFocus?.[0] ?? 0.44;
    const toY = config.toFocus?.[1] ?? 0.58;
    return {
      fx: lerp(fromX, toX, p),
      fy: lerp(fromY, toY, p),
      zoom: lerp(startZoom, endZoom, p),
      k: lerp(config.startDistortion ?? 0.14, config.distortion ?? 0.28, p),
    };
  };

  function render(tInput) {
    const t = normalizeTime(tInput, fps);
    const { fx, fy, zoom, k } = evalFocus(t);
    const scanline = config.scanline ?? 0.75;
    const vignette = config.vignette ?? 0.58;
    const chromatic = config.chromatic ?? 0.0045;

    if (glState) {
      const { gl, prog, buf, tex, aPos, u } = glState;
      gl.viewport(0, 0, width, height);
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.uniform1i(u.uTexture, 0);
      gl.uniform2f(u.uFocus, fx, fy);
      gl.uniform1f(u.uZoom, zoom);
      gl.uniform1f(u.uDistortion, k);
      gl.uniform1f(u.uScanline, scanline);
      gl.uniform1f(u.uVignette, vignette);
      gl.uniform1f(u.uChromatic, chromatic);
      gl.uniform2f(u.uResolution, width, height);
      gl.uniform1f(u.uTime, t);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.flush();
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(glCanvas, 0, 0, width, height);
    } else {
      ctx.fillStyle = '#060913';
      ctx.fillRect(0, 0, width, height);
      ctx.save();
      ctx.translate(width * 0.5, height * 0.5);
      ctx.scale(zoom, zoom);
      ctx.drawImage(source, -fx * width, -fy * height, width, height);
      ctx.restore();
      const grad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.5,
        Math.min(width, height) * 0.25,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.72,
      );
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(0,0,0,${vignette})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }

    for (const c of callouts) drawCurvedCallout(ctx, width, height, c, k, fx, fy, zoom, t);
    return { time: t, focus: [fx, fy], zoom, distortion: k };
  }

  function resize(w, h) {
    width = Math.max(64, Math.round(w));
    height = Math.max(64, Math.round(h));
    canvas.width = width;
    canvas.height = height;
    glCanvas.width = width;
    glCanvas.height = height;
    if (!config.source) source = buildProceduralScreen(width, height, config.screenTitle);
  }

  function dispose() {
    if (glState) {
      glState.gl.deleteTexture(glState.tex);
      glState.gl.deleteBuffer(glState.buf);
      glState.gl.deleteProgram(glState.prog);
    }
    if (owned && canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  return { canvas, render, resize, dispose };
}
