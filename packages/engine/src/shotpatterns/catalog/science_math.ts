/**
 * Category 5: Science, Math & Physics Diagrams (8 deterministic shot patterns).
 * Clean-room OnSet HTML/SVG/Canvas/JS blueprints.
 */
import { buildDeterministicSnippet } from '../snippets';
import type { ShotPattern } from '../types';

export const SCIENCE_MATH_PATTERNS: readonly ShotPattern[] = [
  {
    id: 'sci-vector-decomposition',
    title: { zh: '矢量力正交分解图解', en: 'Vector Force Decomposition' },
    category: 'science-math',
    summary: {
      zh: '合力矢量随倾角变化，实时投影出正交 Fx / Fy 分量与夹角弧标。',
      en: 'Resultant force vector rotates deterministically while projecting orthogonal Fx/Fy components and angle arc.',
    },
    intents: [
      'vector',
      'force',
      'physics',
      'decomposition',
      'trigonometry',
      '矢量分解',
      '受力分析',
      '物理',
      '正交分量',
    ],
    supportedRatios: ['16:9', '1:1', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['solid-drawing', 'slow-in-slow-out', 'staging', 'secondary-action'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 60, anticipationMs: 40, settleMs: 240, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'lower-left-origin-axes',
      maxTextDensity: '3 vector symbols (F, Fx, Fy) + angle value',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sci-vector-decomposition',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><line id="fx" stroke-width="3"/><line id="fy" stroke-width="3"/><line id="fv" stroke-width="4"/></svg>',
      initCode:
        "const ox = safe.left + safe.width * 0.25; const oy = safe.top + safe.height * 0.72; const len = Math.min(safe.width, safe.height) * 0.45; const fx = document.getElementById('fx'); const fy = document.getElementById('fy'); const fv = document.getElementById('fv'); [fx, fy, fv].forEach((l) => { l.setAttribute('x1', ox); l.setAttribute('y1', oy); }); fx.setAttribute('stroke', '#22C55E'); fy.setAttribute('stroke', look.accent_2 || '#F59E0B'); fv.setAttribute('stroke', look.accent);",
      renderCode:
        "const ang = K.lerp(0.32, 1.12, K.ease('smoothInOut', t)); const tx = ox + Math.cos(ang) * len; const ty = oy - Math.sin(ang) * len; fv.setAttribute('x2', tx.toFixed(1)); fv.setAttribute('y2', ty.toFixed(1)); fx.setAttribute('x2', tx.toFixed(1)); fx.setAttribute('y2', oy.toFixed(1)); fy.setAttribute('x2', ox.toFixed(1)); fy.setAttribute('y2', ty.toFixed(1));",
    }),
  },
  {
    id: 'sci-wave-interference',
    title: { zh: '波的叠加与干涉波形', en: 'Wave Interference Superposition' },
    category: 'science-math',
    summary: {
      zh: '双列正弦波随相位差平滑移动，下方实时合成相长增强与相消抵消波形。',
      en: 'Two phase-shifted sine waves evolve deterministically and sum into constructive or destructive superposition.',
    },
    intents: [
      'wave',
      'interference',
      'sine',
      'superposition',
      'signal',
      'acoustics',
      '波的干涉',
      '正弦波',
      '叠加',
      '信号处理',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7.5],
    disneyPrinciples: ['arcs', 'timing', 'appeal', 'solid-drawing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 0, anticipationMs: 0, settleMs: 220, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'horizontal-wave-band',
      maxTextDensity: '2 wave labels + 1 superposition readout',
    },
    renderTech: 'canvas2d',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sci-wave-interference',
      stageMarkup: '<canvas id="cv" style="position:absolute;inset:0;width:100%;height:100%;"></canvas>',
      initCode:
        "const cv = document.getElementById('cv'); cv.width = S.width_px; cv.height = S.height_px; const ctx = cv.getContext('2d');",
      renderCode:
        'ctx.clearRect(0, 0, cv.width, cv.height); const cy = safe.top + safe.height / 2; const amp = safe.height * 0.14; const phase = t * Math.PI * 2; ctx.strokeStyle = look.accent; ctx.lineWidth = 3.5; ctx.beginPath(); for (let i = 0; i <= 120; i++) { const u = i / 120; const x = safe.left + 30 + u * (safe.width - 60); const y = cy - (Math.sin(u * Math.PI * 4) + Math.sin(u * Math.PI * 4 + phase)) * amp * 0.6; i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); } ctx.stroke();',
    }),
  },
  {
    id: 'sci-coordinate-tangent-area',
    title: { zh: '坐标系切线与积分面积', en: 'Coordinate Plot Tangent & Area' },
    category: 'science-math',
    summary: {
      zh: '在函数曲线上沿 x 轴扫出定积分阴影面积，并同步滑动实时斜率切线。',
      en: 'Sweeps shaded integral area beneath f(x) while sliding a live tangent line along the curve.',
    },
    intents: [
      'calculus',
      'derivative',
      'integral',
      'tangent',
      'graph',
      'math',
      '微积分',
      '切线',
      '积分面积',
      '函数图像',
    ],
    supportedRatios: ['16:9', '1:1', '3:4'],
    recommendedDurationSec: [4.5, 8],
    disneyPrinciples: ['slow-in-slow-out', 'solid-drawing', 'staging', 'timing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 50, anticipationMs: 0, settleMs: 240, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-cartesian-plot',
      maxTextDensity: '1 formula f(x) + live slope/area readout',
    },
    renderTech: 'canvas2d',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sci-coordinate-tangent-area',
      stageMarkup: '<canvas id="cv" style="position:absolute;inset:0;width:100%;height:100%;"></canvas>',
      initCode:
        "const cv = document.getElementById('cv'); cv.width = S.width_px; cv.height = S.height_px; const ctx = cv.getContext('2d'); const f = (u) => 0.15 + 0.7 * u * u; const df = (u) => 1.4 * u;",
      renderCode:
        "ctx.clearRect(0, 0, cv.width, cv.height); const x0 = safe.left + 50; const w = safe.width - 100; const y0 = safe.bottom - 70; const h = safe.height - 140; const curU = K.lerp(0.12, 0.92, K.ease('smoothInOut', t)); ctx.fillStyle = 'rgba(56,189,248,0.22)'; ctx.beginPath(); ctx.moveTo(x0, y0); for (let i = 0; i <= 60; i++) { const u = curU * (i / 60); ctx.lineTo(x0 + u * w, y0 - f(u) * h); } ctx.lineTo(x0 + curU * w, y0); ctx.closePath(); ctx.fill(); const px = x0 + curU * w; const py = y0 - f(curU) * h; const slope = df(curU); ctx.strokeStyle = look.accent_2 || '#F59E0B'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(px - 60, py + slope * 60 * (h / w)); ctx.lineTo(px + 60, py - slope * 60 * (h / w)); ctx.stroke();",
    }),
  },
  {
    id: 'sci-optical-ray-path',
    title: { zh: '光学折射反射光线路径', en: 'Optical Ray Path' },
    category: 'science-math',
    summary: {
      zh: '入射光束击中透镜或棱镜界面，按斯涅尔定律偏折汇聚至焦点。',
      en: 'Incident light rays strike a lens or prism boundary and refract cleanly to a focal convergence point.',
    },
    intents: ['optics', 'refraction', 'reflection', 'lens', 'prism', 'ray', '光学', '折射', '透镜', '光路图'],
    supportedRatios: ['16:9', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['arcs', 'timing', 'solid-drawing', 'staging'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 45, anticipationMs: 40, settleMs: 220, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-lens-axis',
      maxTextDensity: '3 optical labels (n1, n2, F) + angle marker',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sci-optical-ray-path',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><ellipse id="lens" rx="18" fill-opacity="0.25" stroke-width="2.5"/><g id="rays"></g></svg>',
      initCode:
        "const mx = safe.left + safe.width * 0.5; const cy = safe.top + safe.height * 0.5; const fx = safe.left + safe.width * 0.84; const lens = document.getElementById('lens'); lens.setAttribute('cx', mx); lens.setAttribute('cy', cy); lens.setAttribute('ry', safe.height * 0.34); lens.setAttribute('fill', look.accent); lens.setAttribute('stroke', look.accent); const offsets = [-90, 0, 90]; const g = document.getElementById('rays'); const paths = offsets.map((dy) => { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', `M${safe.left + 40},${cy + dy} L${mx},${cy + dy} L${fx},${cy}`); p.setAttribute('fill', 'none'); p.setAttribute('stroke', look.accent_2 || '#F59E0B'); p.setAttribute('stroke-width', '3'); g.appendChild(p); return { p, len: p.getTotalLength() }; });",
      renderCode:
        "const u = K.ease('snappyOut', K.progress(frame, 4, Math.max(20, S.frames - 16))); paths.forEach(({ p, len }) => { p.style.strokeDasharray = `${len}`; p.style.strokeDashoffset = `${(len * (1 - u)).toFixed(1)}`; });",
    }),
  },
  {
    id: 'sci-particle-field-flow',
    title: { zh: '确定性粒子流场矢量线', en: 'Deterministic Particle Field Flow' },
    category: 'science-math',
    summary: {
      zh: '用 `curlField` 无散度旋度场驱动确定性粒子流线，呈现流体、磁场或梯度流动。',
      en: 'Divergence-free `curlField` drives deterministic seeded flow particles for fluid, magnetic, or gradient visuals.',
    },
    intents: [
      'particle',
      'flow field',
      'fluid',
      'magnetic',
      'curl noise',
      'gradient',
      '粒子流场',
      '流体',
      '磁场',
      '矢量场',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [4, 8],
    disneyPrinciples: ['arcs', 'appeal', 'secondary-action', 'straight-ahead-pose-to-pose'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 0, anticipationMs: 0, settleMs: 260, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'full-safe-field',
      maxTextDensity: '1 floating concept title <= 14 chars',
    },
    renderTech: 'canvas2d',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sci-particle-field-flow',
      stageMarkup: '<canvas id="cv" style="position:absolute;inset:0;width:100%;height:100%;"></canvas>',
      motionImport: "import { curlField } from './proc-layout.js';",
      initCode:
        "const cv = document.getElementById('cv'); cv.width = S.width_px; cv.height = S.height_px; const ctx = cv.getContext('2d'); const rand = K.rng('flow-field-7'); const seeds = Array.from({ length: 48 }, () => ({ x: safe.left + rand() * safe.width, y: safe.top + rand() * safe.height }));",
      renderCode:
        'ctx.clearRect(0, 0, cv.width, cv.height); ctx.fillStyle = look.accent; seeds.forEach((pt) => { const v = curlField(pt.x * 0.004, pt.y * 0.004, { seed: 17 }); const x = pt.x + v.vx * t * 140; const y = pt.y + v.vy * t * 140; ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill(); });',
    }),
  },
  {
    id: 'sci-orbital-cycle',
    title: { zh: '轨道周期与齿轮联动机制', en: 'Orbital & Cyclical Mechanism' },
    category: 'science-math',
    summary: {
      zh: '用精准角速度比展现行星轨道、化学循环或正负反馈回路的周期规律。',
      en: 'Phase-locked elliptical orbits or coupled cycles showing periodic feedback or planetary resonance.',
    },
    intents: ['orbit', 'cycle', 'astronomy', 'feedback loop', 'resonance', '轨道', '周期', '循环机制', '共振'],
    supportedRatios: ['16:9', '1:1', '3:4'],
    recommendedDurationSec: [4, 8],
    disneyPrinciples: ['arcs', 'timing', 'solid-drawing', 'appeal'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 60, anticipationMs: 0, settleMs: 240, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-ellipse-system',
      maxTextDensity: '1 core label + 2-3 orbiting node tags',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sci-orbital-cycle',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><ellipse id="orb" fill="none" stroke-width="2" stroke-dasharray="6 6"/><circle id="sun" r="24"/><circle id="sat" r="12"/></svg>',
      initCode:
        "const cx = safe.left + safe.width / 2; const cy = safe.top + safe.height / 2; const rx = safe.width * 0.34; const ry = safe.height * 0.22; const orb = document.getElementById('orb'); orb.setAttribute('cx', cx); orb.setAttribute('cy', cy); orb.setAttribute('rx', rx); orb.setAttribute('ry', ry); orb.setAttribute('stroke', look.surface); const sun = document.getElementById('sun'); sun.setAttribute('cx', cx); sun.setAttribute('cy', cy); sun.setAttribute('fill', look.accent_2 || '#F59E0B'); const sat = document.getElementById('sat'); sat.setAttribute('fill', look.accent);",
      renderCode:
        "const a = t * Math.PI * 2; sat.setAttribute('cx', (cx + Math.cos(a) * rx).toFixed(1)); sat.setAttribute('cy', (cy + Math.sin(a) * ry).toFixed(1));",
    }),
  },
  {
    id: 'sci-cross-section-callout',
    title: { zh: '剖面解剖与引线标注', en: 'Cross-Section Technical Callout' },
    category: 'science-math',
    summary: {
      zh: '核心硬件或生物结构居中剖开，折线引线按顺序伸出并点亮各层构造名称。',
      en: 'Central technical cutaway reveals internal layers while leader lines draw outward to crisp annotations.',
    },
    intents: [
      'cross section',
      'anatomy',
      'callout',
      'cutaway',
      'hardware',
      'diagram',
      '剖面图',
      '解剖',
      '引线标注',
      '结构拆解',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [4.5, 8],
    disneyPrinciples: ['staging', 'follow-through-overlapping', 'solid-drawing', 'timing'],
    motionTokens: { easing: 'snappyOut', staggerMs: 85, anticipationMs: 50, settleMs: 240, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-cutaway-with-side-callouts',
      maxTextDensity: '3-4 leader callouts <= 10 chars each',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sci-cross-section-callout',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><circle id="outer" stroke-width="3" fill="none"/><circle id="inner"/><line id="ldr" stroke-width="2.5"/></svg>',
      initCode:
        "const cx = safe.left + safe.width * 0.42; const cy = safe.top + safe.height * 0.5; const R = Math.min(safe.width, safe.height) * 0.28; const outer = document.getElementById('outer'); outer.setAttribute('cx', cx); outer.setAttribute('cy', cy); outer.setAttribute('r', R); outer.setAttribute('stroke', look.ink); const inner = document.getElementById('inner'); inner.setAttribute('cx', cx); inner.setAttribute('cy', cy); inner.setAttribute('r', R * 0.45); inner.setAttribute('fill', look.accent); const ldr = document.getElementById('ldr'); ldr.setAttribute('x1', cx + R * 0.45); ldr.setAttribute('y1', cy - 16); ldr.setAttribute('y2', cy - 48); ldr.setAttribute('stroke', look.accent_2 || look.ink);",
      renderCode:
        "const p = K.ease('snappyOut', K.progress(frame, 10, 28)); ldr.setAttribute('x2', K.lerp(cx + R * 0.45, safe.right - 60, p).toFixed(1)); inner.setAttribute('opacity', K.lerp(0.5, 1, p).toFixed(2));",
    }),
  },
  {
    id: 'sci-formula-derivation',
    title: { zh: '公式逐步化简与高亮推导', en: 'Formula Step-by-Step Derivation' },
    category: 'science-math',
    summary: {
      zh: '每步高亮被替换或约分的项，平滑推演至下一行最终闭式公式。',
      en: 'Highlights substituted or cancelled terms step-by-step down to the final closed-form equation.',
    },
    intents: ['formula', 'equation', 'derivation', 'math proof', 'algebra', '公式推导', '方程', '证明', '数学化简'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4.5, 8],
    disneyPrinciples: ['staging', 'slow-in-slow-out', 'timing', 'appeal'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 90, anticipationMs: 60, settleMs: 260, holdMs: 1100 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-equation-ladder',
      maxTextDensity: '3-4 concise derivation lines, final box highlighted',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sci-formula-derivation',
      stageMarkup: '<div id="eqs" style="position:absolute;text-align:center;font:700 36px/1.8 serif;"></div>',
      initCode:
        "const steps = ['sx * sy = 1', 'sy = 1 / sx', 'sx = 1 + k * |v|']; const host = document.getElementById('eqs'); Object.assign(host.style, { left: `${safe.left + 24}px`, top: `${safe.top + safe.height * 0.24}px`, width: `${safe.width - 48}px`, color: look.ink }); const rows = steps.map((txt, i) => { const d = document.createElement('div'); d.textContent = txt; d.style.padding = '10px 18px'; d.style.borderRadius = '12px'; d.style.marginBottom = '14px'; if (i === steps.length - 1) d.style.border = `2px solid ${look.accent}`; host.appendChild(d); return d; });",
      renderCode:
        "rows.forEach((el, i) => { const p = i === 0 ? 1 : K.ease('snappyOut', K.progress(clamped, i * 16, i * 16 + 16)); el.style.opacity = p.toFixed(3); el.style.transform = `translateY(${((1 - p) * 20).toFixed(1)}px)`; });",
    }),
  },
];
