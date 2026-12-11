/**
 * showcase-fx/colorize-swirl.js — B&W -> Color Tyndall Swirl-Blur Reveal Transition.
 * Starts in monochrome with radial swirl blur, sweeps vibrant color left-to-right with
 * directional motion blur, unwinds swirl center-outward, and finishes with golden Tyndall bloom.
 */
import {
  clamp,
  createQuadProgram,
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

const FRAG_SRC = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTexture;
uniform float uProgress;
uniform float uSwirlStrength;
uniform float uBloomStrength;
uniform vec2 uSunPos;

vec2 swirlCoord(vec2 uv, float angle) {
  vec2 c = uv - 0.5;
  float r = length(c);
  float theta = angle * exp(-r * 2.15);
  float s = sin(theta);
  float cs = cos(theta);
  return vec2(c.x * cs - c.y * s, c.x * s + c.y * cs) + 0.5;
}

void main() {
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  float dist = length(uv - 0.5);

  // Phase 3: unwind swirl from center outward
  float unwind = smoothstep(0.18 + dist * 0.42, 0.72 + dist * 0.28, uProgress);
  float swirlAmt = (1.0 - unwind) * uSwirlStrength;

  // Phase 2: left-to-right color sweep wave with directional motion blur at front
  float sweepFront = uProgress * 1.45 - 0.15;
  float waveCoord = uv.x + (uv.y - 0.5) * 0.18;
  float colorMask = smoothstep(sweepFront + 0.18, sweepFront - 0.12, waveCoord);
  float frontBand = exp(-pow((waveCoord - sweepFront) * 6.5, 2.0)) * smoothstep(0.02, 0.16, uProgress) * (1.0 - smoothstep(0.75, 0.98, uProgress));

  // Multi-tap swirl + directional motion blur
  vec3 acc = vec3(0.0);
  float wSum = 0.0;
  for (int i = -3; i <= 3; i++) {
    float fi = float(i) / 3.0;
    vec2 su = swirlCoord(uv, swirlAmt * (1.0 + fi * 0.22));
    su.x += fi * frontBand * 0.032;
    su = clamp(su, 0.002, 0.998);
    float w = 1.0 - abs(fi) * 0.45;
    acc += texture2D(uTexture, su).rgb * w;
    wSum += w;
  }
  vec3 col = acc / max(0.001, wSum);

  // Rec.709 monochrome with filmic contrast -> vibrant color
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  vec3 mono = vec3(pow(clamp(luma, 0.0, 1.0), 0.96) * 0.95);
  vec3 vibrant = mix(vec3(luma), col, 1.18);
  vec3 outCol = mix(mono, vibrant, colorMask);

  // Phase 4: warm golden Tyndall light-shaft bloom
  float tyndallEnv = smoothstep(0.45, 0.78, uProgress) * (1.0 - smoothstep(0.84, 1.0, uProgress) * 0.62);
  vec2 toSun = uv - uSunPos;
  float sunDist = length(toSun);
  float rayAngle = atan(toSun.y, toSun.x);
  float shafts = pow(0.5 + 0.5 * sin(rayAngle * 9.0 + 0.8), 3.0) * 0.65 +
                 pow(0.5 + 0.5 * sin(rayAngle * 15.0 - 1.3), 4.0) * 0.35;
  float radial = exp(-sunDist * 2.1);
  vec3 gold = vec3(1.0, 0.84, 0.48);
  outCol += gold * (shafts * radial * 0.55 + exp(-sunDist * 3.8) * 0.35) * tyndallEnv * uBloomStrength;

  // Sweep front subtle luminous edge
  outCol += vec3(0.75, 0.92, 1.0) * frontBand * 0.16;

  gl_FragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
}
`;

function buildProceduralPoster(width, height, title) {
  const cv = document.createElement('canvas');
  cv.width = width;
  cv.height = height;
  const ctx = get2DContext(cv);

  // Rich sunset sky
  const sky = ctx.createLinearGradient(0, 0, width * 0.3, height);
  sky.addColorStop(0, '#0f172a');
  sky.addColorStop(0.35, '#3b1d5e');
  sky.addColorStop(0.68, '#db5a42');
  sky.addColorStop(1, '#fbbf24');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  // Golden sun disc
  const sx = width * 0.72;
  const sy = height * 0.3;
  const sr = Math.min(width, height) * 0.14;
  const sunGlow = ctx.createRadialGradient(sx, sy, sr * 0.1, sx, sy, sr * 2.6);
  sunGlow.addColorStop(0, 'rgba(254,243,199,0.95)');
  sunGlow.addColorStop(0.38, 'rgba(251,191,36,0.55)');
  sunGlow.addColorStop(1, 'rgba(251,146,60,0)');
  ctx.fillStyle = sunGlow;
  ctx.fillRect(0, 0, width, height);

  // Layered stylized mountain ridges
  const ridges = [
    { y: 0.6, amp: 0.12, freq: 3.2, phase: 0.5, color: '#2b244d' },
    { y: 0.72, amp: 0.09, freq: 4.5, phase: 2.1, color: '#1b2645' },
    { y: 0.84, amp: 0.06, freq: 6.0, phase: 3.9, color: '#0f172a' },
  ];
  for (const r of ridges) {
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let x = 0; x <= width; x += Math.max(8, Math.round(width / 80))) {
      const nx = x / width;
      const py = height * (r.y - Math.sin(nx * Math.PI * r.freq + r.phase) * r.amp - Math.cos(nx * 9) * r.amp * 0.35);
      ctx.lineTo(x, py);
    }
    ctx.lineTo(width, height);
    ctx.closePath();
    ctx.fillStyle = r.color;
    ctx.fill();
  }

  // Hero framing badge
  const bw = Math.round(Math.min(width, height) * 0.64);
  const bh = Math.round(bw * 0.28);
  const bx = Math.round((width - bw) * 0.5);
  const by = Math.round(height * 0.44);
  drawRoundedRect(ctx, bx, by, bw, bh, 20);
  ctx.fillStyle = 'rgba(15,23,42,0.55)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(254,243,199,0.45)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#fffbeb';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `800 ${Math.round(bh * 0.34)}px ${SYSTEM_SANS}`;
  ctx.fillText(title || 'TYNDALL COLORIZE', width * 0.5, by + bh * 0.42);
  ctx.fillStyle = '#fde68a';
  ctx.font = `600 ${Math.round(bh * 0.16)}px ${SYSTEM_MONO}`;
  ctx.fillText('MONOCHROME SWIRL  →  GOLDEN BLOOM', width * 0.5, by + bh * 0.74);
  return cv;
}

function initWebGL(canvas) {
  return createQuadProgram(canvas, FRAG_SRC, ['uTexture', 'uProgress', 'uSwirlStrength', 'uBloomStrength', 'uSunPos']);
}

export function createColorizeSwirl(container, config = {}) {
  let { width, height, fps } = resolveSize(container, config);
  const { canvas, owned } = mountCanvas(container, width, height, config.canvas || null);
  const ctx = get2DContext(canvas);
  const glCanvas = document.createElement('canvas');
  glCanvas.width = width;
  glCanvas.height = height;
  const glState = config.renderer === '2d' ? null : initWebGL(glCanvas);
  let source = config.source || buildProceduralPoster(width, height, config.title);

  function render(tInput) {
    const t = normalizeTime(tInput, fps);
    const start = config.startTime ?? 0;
    const duration = Math.max(0.2, config.duration ?? 2.4);
    const rawP = clamp((t - start) / duration, 0, 1);
    const progress = easeInOutCubic(rawP);
    const swirlStrength = config.swirlStrength ?? 2.2;
    const bloomStrength = config.bloomStrength ?? 0.9;
    const sunX = config.sunPos?.[0] ?? 0.72;
    const sunY = config.sunPos?.[1] ?? 0.3;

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
      gl.uniform1f(u.uProgress, progress);
      gl.uniform1f(u.uSwirlStrength, swirlStrength);
      gl.uniform1f(u.uBloomStrength, bloomStrength);
      gl.uniform2f(u.uSunPos, sunX, sunY);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.flush();
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(glCanvas, 0, 0, width, height);
    } else {
      // Faithful Canvas2D fallback
      ctx.save();
      ctx.filter = `grayscale(100%) blur(${((1 - progress) * 8).toFixed(2)}px)`;
      ctx.drawImage(source, 0, 0, width, height);
      ctx.restore();

      const splitX = width * clamp(progress * 1.15, 0, 1);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, height);
      ctx.clip();
      ctx.drawImage(source, 0, 0, width, height);
      ctx.restore();

      if (progress > 0.45) {
        const alpha = lerp(0, 0.35 * bloomStrength, clamp((progress - 0.45) / 0.35, 0, 1));
        const g = ctx.createRadialGradient(
          sunX * width,
          sunY * height,
          10,
          sunX * width,
          sunY * height,
          Math.max(width, height) * 0.65,
        );
        g.addColorStop(0, `rgba(255,222,130,${alpha.toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,222,130,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, width, height);
      }
    }

    return { time: t, progress };
  }

  function resize(w, h) {
    width = Math.max(64, Math.round(w));
    height = Math.max(64, Math.round(h));
    canvas.width = width;
    canvas.height = height;
    glCanvas.width = width;
    glCanvas.height = height;
    if (!config.source) source = buildProceduralPoster(width, height, config.title);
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
