/**
 * Deterministic, 0-token, offline standalone HTML/SVG/CSS animated wireframe previewer
 * for `onset shot preview` and visual verification of any ShotDesign.
 */
import type { ShotAspectRatio } from '../shotpatterns';
import { blockRoleLabel, defaultLayoutBlocksFor, getShowcaseFx } from './catalog';
import { mapShotDesignMotion } from './motion_map';
import { formatShotDesignForPrompt } from './prompt';
import type { LayoutBlockRole, ShotDesign } from './types';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const ROLE_COLORS: Readonly<Record<LayoutBlockRole, { fill: string; stroke: string }>> = {
  hero: { fill: 'rgba(224, 168, 72, 0.22)', stroke: '#e0a848' },
  title: { fill: 'rgba(99, 179, 237, 0.20)', stroke: '#63b3ed' },
  bullets: { fill: 'rgba(154, 230, 180, 0.16)', stroke: '#68d391' },
  callout: { fill: 'rgba(246, 135, 179, 0.20)', stroke: '#f687b3' },
  chart: { fill: 'rgba(129, 230, 217, 0.20)', stroke: '#4fd1c5' },
  arrow: { fill: 'rgba(255, 255, 255, 0.14)', stroke: '#cbd5e0' },
};

export interface ShotPreviewOptions {
  ratio?: ShotAspectRatio;
  title?: string;
  narration?: string;
}

/**
 * Render a 100% offline, zero-network standalone HTML wireframe motion preview
 * visualizing layout blocks, camera motion trajectory, focus box, and Disney 12 tokens.
 */
export function renderShotPreviewHtml(design: ShotDesign, opts: ShotPreviewOptions = {}): string {
  const ratio: ShotAspectRatio = opts.ratio ?? '16:9';
  const isVertical = ratio === '9:16' || ratio === '3:4';
  const vw = isVertical ? 360 : 640;
  const vh = isVertical ? 640 : 360;
  const blocks =
    design.layoutBlocks && design.layoutBlocks.length > 0
      ? design.layoutBlocks
      : defaultLayoutBlocksFor(design.subject ?? 'hero-callout', ratio);
  const motion = mapShotDesignMotion(design);
  const fx = design.fxComponent ? getShowcaseFx(design.fxComponent) : undefined;
  const promptBrief = formatShotDesignForPrompt(design);
  const title = opts.title || `Shot Preview · ${design.sceneId}`;

  const blockElements = blocks
    .map((b, idx) => {
      const style = ROLE_COLORS[b.role];
      const bx = Math.round(b.x * vw);
      const by = Math.round(b.y * vh);
      const bw = Math.max(16, Math.round(b.w * vw));
      const bh = Math.max(16, Math.round(b.h * vh));
      const delayMs = motion.anticipationMs + idx * motion.staggerMs;
      const text = escapeHtml(b.label || blockRoleLabel(b.role));
      return `
      <g transform="translate(${bx},${by})">
        <g class="blk" data-delay="${delayMs}">
          <rect width="${bw}" height="${bh}" rx="10" fill="${style.fill}" stroke="${style.stroke}" stroke-width="2" />
          <text x="10" y="20" fill="${style.stroke}" font-size="11" font-family="ui-monospace,monospace">${escapeHtml(b.role.toUpperCase())}</text>
          <text x="${Math.round(bw / 2)}" y="${Math.round(bh / 2) + 5}" text-anchor="middle" fill="#f3f5f8" font-size="13" font-weight="600">${text}</text>
        </g>
      </g>`;
    })
    .join('\n');

  const focusStart = design.focusStart ?? { x: 0.08, y: 0.1, w: 0.84, h: 0.8 };
  const focusEnd = design.focusEnd ?? { x: 0.2, y: 0.2, w: 0.56, h: 0.56 };

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; --bg:#0d1117; --panel:#161b22; --line:#30363d; --text:#e6edf3; --muted:#8b949e; --accent:#e0a848; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: var(--bg); color: var(--text); font: 14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
  .wrap { max-width: 1080px; margin: 0 auto; display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(280px, 1fr); gap: 20px; align-items: start; }
  @media (max-width: 820px) { .wrap { grid-template-columns: 1fr; } }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
  .stage-box { display: grid; place-items: center; background: #070a0f; border: 1px solid var(--line); border-radius: 10px; padding: 12px; overflow: hidden; }
  svg { width: 100%; height: auto; max-height: 520px; display: block; border-radius: 6px; background: radial-gradient(circle at 50% 45%, #162030, #0a0e14); }
  .controls { display: flex; align-items: center; gap: 10px; margin-top: 12px; }
  button { background: #21262d; color: var(--text); border: 1px solid var(--line); border-radius: 6px; padding: 6px 12px; cursor: pointer; }
  button:hover { border-color: var(--accent); }
  input[type=range] { flex: 1; accent-color: var(--accent); }
  .meta { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0; }
  .pill { font: 12px ui-monospace,monospace; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--line); background: #0d1117; color: #c9d1d9; }
  .pill.accent { border-color: var(--accent); color: var(--accent); }
  pre { margin: 10px 0 0; padding: 10px; border-radius: 8px; background: #0d1117; border: 1px solid var(--line); white-space: pre-wrap; font: 12px/1.55 ui-monospace,monospace; color: #c9d1d9; max-height: 300px; overflow: auto; }
  h1 { margin: 0 0 6px; font-size: 18px; }
  .sub { margin: 0 0 12px; color: var(--muted); font-size: 13px; }
</style>
</head>
<body>
<div class="wrap">
  <section class="card">
    <h1>${escapeHtml(title)}</h1>
    <p class="sub">${escapeHtml(opts.narration || '0-Token 离线骨架动态预览 · 实时呈现布局、运镜轨迹与节奏曲线')}</p>
    <div class="stage-box">
      <svg id="stage" viewBox="0 0 ${vw} ${vh}" aria-label="Shot wireframe preview">
        <defs>
          <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
            <path d="M 32 0 L 0 0 0 32" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="1" />
          </pattern>
        </defs>
        <rect width="${vw}" height="${vh}" fill="url(#grid)" />
        <g id="camera">
          ${blockElements}
          <rect id="focusBox" x="${Math.round(focusStart.x * vw)}" y="${Math.round(focusStart.y * vh)}" width="${Math.round(focusStart.w * vw)}" height="${Math.round(focusStart.h * vh)}" rx="6" fill="none" stroke="#e0a848" stroke-width="2" stroke-dasharray="6 4" opacity="${motion.cameraMove === 'focus-zoom' || design.focusEnd ? '0.9' : '0'}" />
        </g>
        <rect x="0" y="${Math.round(vh * 0.86)}" width="${vw}" height="${Math.round(vh * 0.14)}" fill="rgba(0,0,0,0.28)" />
        <text x="${Math.round(vw / 2)}" y="${Math.round(vh * 0.94)}" text-anchor="middle" fill="rgba(255,255,255,0.45)" font-size="11">SUBTITLE SAFE AREA</text>
      </svg>
    </div>
    <div class="controls">
      <button id="toggle" type="button">暂停 / 播放</button>
      <input id="scrub" type="range" min="0" max="1000" value="0" />
      <span id="clock" class="pill">0.00s</span>
    </div>
  </section>
  <aside class="card">
    <div class="meta">
      <span class="pill accent">${escapeHtml(ratio)}</span>
      ${design.patternId ? `<span class="pill">pattern: ${escapeHtml(design.patternId)}</span>` : ''}
      ${fx ? `<span class="pill accent">fx: ${escapeHtml(fx.id)}</span>` : ''}
      <span class="pill">camera: ${escapeHtml(motion.cameraMove)}</span>
      <span class="pill">mood: ${escapeHtml(motion.pacingMood)}</span>
      <span class="pill">easing: ${escapeHtml(motion.primaryEasing)}</span>
      <span class="pill">stagger: ${motion.staggerMs}ms</span>
      <span class="pill">hold: >=${motion.holdFloorMs}ms</span>
    </div>
    <pre>${escapeHtml(promptBrief)}</pre>
  </aside>
</div>
<script>
(() => {
  const DURATION = 3200;
  const move = ${JSON.stringify(motion.cameraMove)};
  const overshoot = ${motion.overshoot};
  const vw = ${vw}, vh = ${vh};
  const fStart = ${JSON.stringify(focusStart)};
  const fEnd = ${JSON.stringify(focusEnd)};
  const cam = document.getElementById('camera');
  const fBox = document.getElementById('focusBox');
  const blocks = [...document.querySelectorAll('.blk')];
  const scrub = document.getElementById('scrub');
  const clock = document.getElementById('clock');
  const toggle = document.getElementById('toggle');
  let playing = true, startTs = performance.now(), pausedT = 0;

  const easeOut = (t) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
  const lerp = (a, b, t) => a + (b - a) * t;

  function renderAt(ms) {
    const t = Math.max(0, Math.min(1, ms / DURATION));
    const e = easeOut(t);
    let sx = 1, sy = 1, tx = 0, ty = 0, rot = 0;
    if (move === 'push-in') { sx = sy = lerp(1, 1.12, e); }
    else if (move === 'pull-out') { sx = sy = lerp(1.18, 1, e); }
    else if (move === 'focus-zoom') { sx = sy = lerp(1, 1.16, e); tx = lerp(0, -vw * 0.04, e); ty = lerp(0, -vh * 0.03, e); }
    else if (move === 'pan-slide') { tx = lerp(vw * 0.06, -vw * 0.06, e); }
    else if (move === 'orbit') { tx = Math.sin(t * Math.PI * 2) * 14; rot = Math.sin(t * Math.PI * 2) * 2.2; }
    else if (move === 'dolly-zoom') { sx = lerp(0.94, 1.14, e); sy = lerp(1.06, 0.96, e); }
    const cx = vw / 2, cy = vh / 2;
    cam.setAttribute('transform', \`translate(\${cx + tx},\${cy + ty}) rotate(\${rot.toFixed(2)}) scale(\${sx.toFixed(3)},\${sy.toFixed(3)}) translate(\${-cx},\${-cy})\`);

    if (fBox) {
      fBox.setAttribute('x', String(Math.round(lerp(fStart.x, fEnd.x, e) * vw)));
      fBox.setAttribute('y', String(Math.round(lerp(fStart.y, fEnd.y, e) * vh)));
      fBox.setAttribute('width', String(Math.round(lerp(fStart.w, fEnd.w, e) * vw)));
      fBox.setAttribute('height', String(Math.round(lerp(fStart.h, fEnd.h, e) * vh)));
    }

    for (const blk of blocks) {
      const delay = Number(blk.getAttribute('data-delay') || 0);
      const local = Math.max(0, Math.min(1, (ms - delay) / 420));
      const p = easeOut(local);
      const bump = local > 0 && local < 1 ? 1 + (overshoot - 1) * Math.sin(local * Math.PI) : 1;
      blk.setAttribute('opacity', p.toFixed(3));
      blk.style.transform = \`scale(\${(0.94 + 0.06 * p) * bump})\`;
      blk.style.transformBox = 'fill-box';
      blk.style.transformOrigin = 'center';
    }
    clock.textContent = (ms / 1000).toFixed(2) + 's';
    scrub.value = String(Math.round(t * 1000));
  }

  function tick(now) {
    if (playing) {
      pausedT = (now - startTs) % DURATION;
      renderAt(pausedT);
    }
    requestAnimationFrame(tick);
  }
  toggle.addEventListener('click', () => {
    playing = !playing;
    if (playing) startTs = performance.now() - pausedT;
  });
  scrub.addEventListener('input', () => {
    playing = false;
    pausedT = (Number(scrub.value) / 1000) * DURATION;
    renderAt(pausedT);
  });
  renderAt(0);
  requestAnimationFrame(tick);
})();
</script>
</body>
</html>
`;
}
