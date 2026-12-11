/**
 * Category 7 (Part A): Storytelling & Comparison (6 deterministic shot patterns).
 * Clean-room OnSet HTML/SVG/Canvas/JS blueprints.
 */
import { buildDeterministicSnippet } from '../snippets';
import type { ShotPattern } from '../types';

export const STORYTELLING_COMPARISON_PATTERNS: readonly ShotPattern[] = [
  {
    id: 'story-ab-verdict',
    title: { zh: 'A/B 方案左右同屏裁决', en: 'Side-by-Side A/B Verdict' },
    category: 'storytelling-transitions',
    summary: {
      zh: '并排对比两种方案，随后败选侧降透明度退后，胜出侧高亮放大盖下结论章。',
      en: 'Places Option A vs. Option B side-by-side, dims the losing side, and elevates the winner with a verdict stamp.',
    },
    intents: [
      'a b test',
      'comparison',
      'versus',
      'vs',
      'verdict',
      'winner',
      '方案对比',
      '左右对比',
      '裁决',
      '优劣对比',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['staging', 'exaggeration', 'timing', 'appeal'],
    motionTokens: { easing: 'snappyOut', staggerMs: 70, anticipationMs: 70, settleMs: 240, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'dual-column-verdict',
      maxTextDensity: '2 titles + 2-3 short metrics per side',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-ab-verdict',
      stageMarkup:
        '<div id="colA" style="position:absolute;border-radius:16px;padding:20px;box-sizing:border-box;"></div><div id="colB" style="position:absolute;border-radius:16px;padding:20px;box-sizing:border-box;"></div>',
      initCode:
        "const half = (safe.width - 76) / 2; const a = document.getElementById('colA'); const b = document.getElementById('colB'); Object.assign(a.style, { left: `${safe.left + 28}px`, top: `${safe.top + 80}px`, width: `${half}px`, height: `${safe.height - 160}px`, background: look.surface, color: look.ink, font: '700 28px sans-serif' }); Object.assign(b.style, { left: `${safe.left + 48 + half}px`, top: `${safe.top + 80}px`, width: `${half}px`, height: `${safe.height - 160}px`, background: look.surface, color: look.ink, font: '700 28px sans-serif' }); a.textContent = 'Option A'; b.textContent = 'Option B [WIN]';",
      renderCode:
        "const v = K.ease('snappyOut', K.progress(frame, Math.round(S.frames * 0.45), Math.round(S.frames * 0.7))); a.style.opacity = K.lerp(1, 0.35, v).toFixed(3); b.style.border = `3px solid ${look.accent}`; b.style.transform = `scale(${K.lerp(1, 1.04, v).toFixed(3)})`;",
    }),
  },
  {
    id: 'story-quadrant-matrix',
    title: { zh: '2x2 四象限定位矩阵', en: '2x2 Quadrant Matrix' },
    category: 'storytelling-transitions',
    summary: {
      zh: '十字坐标轴展开四象限，竞品或策略点位依次落点并突出右上甜点区。',
      en: 'Crosshair axes reveal a 2x2 matrix as options plot into position and spotlight the sweet-spot quadrant.',
    },
    intents: [
      'quadrant',
      '2x2 matrix',
      'positioning',
      'strategy',
      'magic quadrant',
      '四象限',
      '矩阵定位',
      '战略图',
      '象限图',
    ],
    supportedRatios: ['16:9', '1:1', '3:4'],
    recommendedDurationSec: [4.5, 8],
    disneyPrinciples: ['staging', 'follow-through-overlapping', 'solid-drawing', 'exaggeration'],
    motionTokens: { easing: 'snappyOut', staggerMs: 75, anticipationMs: 50, settleMs: 240, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-2x2-axes',
      maxTextDensity: '2 axis labels + 4 plotted entity pins <= 8 chars',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-quadrant-matrix',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><rect id="sweet" rx="12"/><line id="ax" stroke-width="2"/><line id="ay" stroke-width="2"/><circle id="hero" r="14"/></svg>',
      initCode:
        "const cx = safe.left + safe.width / 2; const cy = safe.top + safe.height / 2; const ax = document.getElementById('ax'); ax.setAttribute('x1', safe.left + 40); ax.setAttribute('x2', safe.right - 40); ax.setAttribute('y1', cy); ax.setAttribute('y2', cy); ax.setAttribute('stroke', look.ink); const ay = document.getElementById('ay'); ay.setAttribute('x1', cx); ay.setAttribute('x2', cx); ay.setAttribute('y1', safe.top + 40); ay.setAttribute('y2', safe.bottom - 40); ay.setAttribute('stroke', look.ink); const sweet = document.getElementById('sweet'); sweet.setAttribute('x', cx + 8); sweet.setAttribute('y', safe.top + 44); sweet.setAttribute('width', safe.width / 2 - 52); sweet.setAttribute('height', safe.height / 2 - 52); sweet.setAttribute('fill', look.accent); const hero = document.getElementById('hero'); hero.setAttribute('cx', cx + safe.width * 0.24); hero.setAttribute('cy', cy - safe.height * 0.22); hero.setAttribute('fill', look.accent_2 || '#F59E0B');",
      renderCode:
        "const p = K.ease('snappyOut', K.progress(frame, 8, 28)); sweet.setAttribute('opacity', (0.18 * p).toFixed(3)); hero.setAttribute('r', (16 * K.clamp(K.spring(frame, 14, { duration: 0.45, bounce: 0.22 }), 0, 1.1)).toFixed(1));",
    }),
  },
  {
    id: 'story-concentric-zoom',
    title: { zh: '同心圆层级缩放聚焦', en: 'Concentric Zoom-In Hierarchy' },
    category: 'storytelling-transitions',
    summary: {
      zh: '从宏观生态外环层层向内缩放，直抵最内核机制，建立“由大到小”的空间理解。',
      en: 'Zooms smoothly through concentric nested rings from macro ecosystem down to the atomic core.',
    },
    intents: ['concentric', 'zoom in', 'hierarchy', 'nested', 'drill down', '同心圆', '层层深入', '缩放聚焦', '层级'],
    supportedRatios: ['16:9', '1:1', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['slow-in-slow-out', 'staging', 'solid-drawing', 'appeal'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 70, anticipationMs: 60, settleMs: 280, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-concentric-rings',
      maxTextDensity: '3-4 ring labels <= 8 chars each',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-concentric-zoom',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="rings"></g></svg>',
      initCode:
        "const cx = safe.left + safe.width / 2; const cy = safe.top + safe.height / 2; const maxR = Math.min(safe.width, safe.height) * 0.4; const g = document.getElementById('rings'); const radii = [1, 0.68, 0.36]; const rings = radii.map((f, i) => { const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('cx', cx); c.setAttribute('cy', cy); c.setAttribute('fill', i === 2 ? look.accent : look.surface); c.setAttribute('stroke', look.accent); c.setAttribute('stroke-width', '2.5'); g.appendChild(c); return { c, base: maxR * f }; });",
      renderCode:
        "const zoom = K.lerp(1, 1.65, K.ease('smoothInOut', t)); rings.forEach(({ c, base }, i) => { c.setAttribute('r', (base * zoom).toFixed(1)); c.setAttribute('opacity', i < 2 ? K.lerp(0.85, 0.25, t).toFixed(2) : '1'); });",
    }),
  },
  {
    id: 'story-map-route-pins',
    title: { zh: '地图路线与节点图钉推进', en: 'Map & Route Pin Progression' },
    category: 'storytelling-transitions',
    summary: {
      zh: '沿平滑样条路线依次点亮途经坐标图钉，展现旅程、供应链或网络跳数。',
      en: 'Draws a smooth Catmull-Rom spline route popping waypoint pins in sequence for journeys or network hops.',
    },
    intents: ['map', 'route', 'journey', 'waypoints', 'travel', 'supply chain', '地图路线', '路径图钉', '旅程', '轨迹'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4.5, 8],
    disneyPrinciples: ['arcs', 'follow-through-overlapping', 'timing', 'appeal'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 80, anticipationMs: 40, settleMs: 240, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'diagonal-route-path',
      maxTextDensity: '3-4 waypoint pin names <= 8 chars',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-map-route-pins',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><path id="route" fill="none" stroke-width="4" stroke-linecap="round"/><circle id="mover" r="10"/></svg>',
      motionImport: "import { catmullRomSpline } from './camera-rig.js';",
      initCode:
        "const pts = [[safe.left + 60, safe.bottom - 90], [safe.left + safe.width * 0.36, safe.top + safe.height * 0.32], [safe.left + safe.width * 0.68, safe.top + safe.height * 0.64], [safe.right - 60, safe.top + 90]]; const sp = catmullRomSpline(pts); const samples = Array.from({ length: 48 }, (_, i) => sp.at(i / 47)); const route = document.getElementById('route'); route.setAttribute('d', samples.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')); route.setAttribute('stroke', look.accent); const mover = document.getElementById('mover'); mover.setAttribute('fill', look.accent_2 || look.ink);",
      renderCode:
        "const u = K.ease('smoothInOut', t); const pos = sp.at(u); mover.setAttribute('cx', pos[0].toFixed(1)); mover.setAttribute('cy', pos[1].toFixed(1));",
    }),
  },
  {
    id: 'story-step-recipe-cards',
    title: { zh: '分步配方卡片串联展开', en: 'Step-by-Step Recipe Cards' },
    category: 'storytelling-transitions',
    summary: {
      zh: '三到四张编号方法卡以波浪交错节奏展开，直观传达操作步骤或配方清单。',
      en: 'Numbered how-to cards fan in with non-uniform wave stagger to present clear procedural steps.',
    },
    intents: ['steps', 'recipe', 'how to', 'tutorial', 'cards', 'guide', '步骤卡', '教程', '方法论', '三步法'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7.5],
    disneyPrinciples: ['follow-through-overlapping', 'staging', 'timing', 'solid-drawing'],
    motionTokens: { easing: 'snappyOut', staggerMs: 80, anticipationMs: 50, settleMs: 240, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'three-card-row-or-stack',
      maxTextDensity: '3-4 cards: step # + title <= 10 chars + 1 line',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-step-recipe-cards',
      stageMarkup: '<div id="row" style="position:absolute;display:flex;gap:18px;"></div>',
      initCode:
        "const row = document.getElementById('row'); Object.assign(row.style, { left: `${safe.left + 28}px`, top: `${safe.top + safe.height * 0.28}px`, width: `${safe.width - 56}px` }); const cards = ['1. Search', '2. Adapt', '3. Render'].map((label) => { const d = document.createElement('div'); d.textContent = label; Object.assign(d.style, { flex: '1', padding: '24px 16px', borderRadius: '16px', background: look.surface, color: look.ink, font: '800 26px sans-serif', borderTop: `5px solid ${look.accent}` }); row.appendChild(d); return d; });",
      renderCode:
        "cards.forEach((c, i) => { const off = K.stagger(i, cards.length, 14, 'sineOut'); const p = K.ease('snappyOut', K.progress(frame, off, off + 18)); c.style.opacity = p.toFixed(3); c.style.transform = `translateY(${((1 - p) * 36).toFixed(1)}px)`; });",
    }),
  },
  {
    id: 'story-chapter-recap-bumper',
    title: { zh: '章节复盘与收束过场', en: 'Chapter Recap Bumper' },
    category: 'storytelling-transitions',
    summary: {
      zh: '短促利落的章节小结标牌，带进度条与下一章预告词，完成节奏换气。',
      en: 'Brisk chapter-wrap bumper with progress meter and next-chapter teaser for clean pacing reset.',
    },
    intents: ['recap', 'bumper', 'interlude', 'section end', 'next up', '章节复盘', '小结过场', '换气', '预告'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [2, 4],
    disneyPrinciples: ['timing', 'anticipation', 'slow-in-slow-out', 'appeal'],
    motionTokens: { easing: 'drawerOut', staggerMs: 50, anticipationMs: 60, settleMs: 200, holdMs: 850 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-bumper-pill',
      maxTextDensity: '1 recap badge + 1 short summary <= 14 chars',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-chapter-recap-bumper',
      stageMarkup:
        '<div id="bmp" style="position:absolute;text-align:center;border-radius:18px;padding:28px;box-sizing:border-box;"><div style="font:700 20px sans-serif;opacity:0.7;">RECAP</div><div id="cap" style="margin-top:8px;font:800 38px sans-serif;"></div></div>',
      initCode:
        "const bmp = document.getElementById('bmp'); Object.assign(bmp.style, { left: `${safe.left + 44}px`, top: `${safe.top + safe.height * 0.34}px`, width: `${safe.width - 88}px`, background: look.surface, color: look.ink, border: `2px solid ${look.accent}` }); document.getElementById('cap').textContent = 'Next: Automated QA Loop';",
      renderCode:
        "const enter = K.ease('drawerOut', K.progress(frame, 0, 14)); const exit = K.ease('quadIn', K.progress(frame, Math.max(16, S.frames - 12), S.frames - 1)); bmp.style.opacity = (enter * (1 - exit)).toFixed(3); bmp.style.transform = `translateY(${((1 - enter) * 24 - exit * 20).toFixed(1)}px)`;",
    }),
  },
];
