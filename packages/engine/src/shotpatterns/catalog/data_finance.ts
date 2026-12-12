/**
 * Category 3: Data, Metrics & Finance (9 deterministic shot patterns).
 * Clean-room OnSet HTML/SVG/Canvas/JS blueprints.
 */
import { buildDeterministicSnippet } from '../snippets';
import type { ShotPattern } from '../types';

export const DATA_FINANCE_PATTERNS: readonly ShotPattern[] = [
  {
    id: 'data-kpi-counter-hero',
    title: { zh: '核心 KPI 数字跃升英雄屏', en: 'Animated KPI Counter Hero' },
    category: 'data-finance',
    summary: {
      zh: '用超大等宽数字配合缓出滚动与增长角标，在一秒内建立强记忆的数据冲击。',
      en: 'High-contrast tabular hero numeral rolling up with snappyOut easing and a delta badge pop.',
    },
    intents: ['kpi', 'counter', 'metric', 'big number', 'revenue', 'growth', '核心指标', '数字滚动', '增长', '营收'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [2.5, 5],
    disneyPrinciples: ['exaggeration', 'slow-in-slow-out', 'staging', 'timing'],
    motionTokens: { easing: 'snappyOut', staggerMs: 70, anticipationMs: 60, settleMs: 220, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-hero-number',
      maxTextDensity: '1 big number + 1 metric label <= 12 chars + 1 delta pill',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'data-kpi-counter-hero',
      stageMarkup:
        '<div id="kpi" style="position:absolute;text-align:center;font-variant-numeric:tabular-nums;"><div id="val" style="font:800 96px/1 sans-serif;"></div><div id="lbl" style="margin-top:14px;font:600 26px sans-serif;">Active Users</div></div>',
      initCode:
        "const kpi = document.getElementById('kpi'); Object.assign(kpi.style, { left: `${safe.left}px`, top: `${safe.top + safe.height * 0.36}px`, width: `${safe.width}px`, color: look.ink }); const val = document.getElementById('val'); val.style.color = look.accent;",
      renderCode:
        "const p = K.ease('snappyOut', K.progress(frame, 4, 34)); val.textContent = Math.round(128400 * p).toLocaleString('en-US'); const pop = 1 + 0.05 * Math.sin(K.progress(frame, 30, 42) * Math.PI); val.style.transform = `scale(${pop.toFixed(3)})`;",
    }),
  },
  {
    id: 'data-bar-column-race',
    title: { zh: '动态柱状排名竞速', en: 'Bar & Column Race' },
    category: 'data-finance',
    summary: {
      zh: '横向柱条随时间刻度同步伸长并动态交换排位，呈现份额与基准对比。',
      en: 'Horizontal bars grow deterministically across time ticks and smoothly reorder by live ranking.',
    },
    intents: ['bar chart', 'bar race', 'ranking', 'benchmark', 'comparison', '柱状图', '排名', '跑分', '竞速图'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 8],
    disneyPrinciples: ['slow-in-slow-out', 'follow-through-overlapping', 'timing', 'solid-drawing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 55, anticipationMs: 0, settleMs: 260, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'left-aligned-bars',
      maxTextDensity: '4-6 bars, label <= 10 chars + right value',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'data-bar-column-race',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="bars"></g></svg>',
      initCode:
        "const series = [{ a: 30, b: 92 }, { a: 62, b: 78 }, { a: 45, b: 64 }, { a: 20, b: 51 }]; const g = document.getElementById('bars'); const bars = series.map((_, i) => { const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); r.setAttribute('x', String(safe.left + 40)); r.setAttribute('height', '42'); r.setAttribute('rx', '8'); r.setAttribute('fill', i === 0 ? look.accent : look.surface); g.appendChild(r); return r; });",
      renderCode:
        "const u = K.ease('smoothInOut', t); const vals = series.map((s, i) => ({ i, v: K.lerp(s.a, s.b, u) })); const ranked = [...vals].sort((x, y) => y.v - x.v); ranked.forEach((item) => { let smoothRank = 0; for (const other of vals) { if (other.i !== item.i) smoothRank += 0.5 * (1 + Math.tanh((other.v - item.v) / 6)); } const el = bars[item.i]; el.setAttribute('y', (safe.top + 80 + smoothRank * 68).toFixed(1)); el.setAttribute('width', ((safe.width - 120) * (item.v / 100)).toFixed(1)); });",
    }),
  },
  {
    id: 'data-multiline-trend',
    title: { zh: '多折线趋势对比演进', en: 'Multi-Line Trend Comparison' },
    category: 'data-finance',
    summary: {
      zh: '两条以上曲线按路径进度同步绘出，交点处亮起拐点圆标与差距标注。',
      en: 'Multiple trend lines draw left-to-right via stroke-dashoffset with crossover callout highlights.',
    },
    intents: ['line chart', 'trend', 'time series', 'growth curve', 'crossover', '折线图', '趋势', '曲线对比', '拐点'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7.5],
    disneyPrinciples: ['slow-in-slow-out', 'staging', 'secondary-action', 'solid-drawing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 80, anticipationMs: 0, settleMs: 240, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-plot-grid',
      maxTextDensity: '2-3 series legend pills + 2 axis endpoints',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'data-multiline-trend',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><path id="lineA" fill="none" stroke-width="4" stroke-linecap="round"/><path id="lineB" fill="none" stroke-width="4" stroke-linecap="round"/></svg>',
      initCode:
        "const ptsA = [[0,0.8],[0.3,0.65],[0.65,0.42],[1,0.18]]; const ptsB = [[0,0.72],[0.3,0.68],[0.65,0.58],[1,0.52]]; const toD = (pts) => pts.map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${(safe.left + 40 + px * (safe.width - 80)).toFixed(1)},${(safe.top + 60 + py * (safe.height - 140)).toFixed(1)}`).join(' '); const a = document.getElementById('lineA'); const b = document.getElementById('lineB'); a.setAttribute('d', toD(ptsA)); b.setAttribute('d', toD(ptsB)); a.setAttribute('stroke', look.accent); b.setAttribute('stroke', look.accent_2 || '#94A3B8'); const lenA = a.getTotalLength(); const lenB = b.getTotalLength();",
      renderCode:
        "const p = K.lerp(0.2, 1, K.ease('smoothInOut', K.progress(clamped, 4, Math.max(20, S.frames - 20)))); a.style.strokeDasharray = `${lenA}`; a.style.strokeDashoffset = `${(lenA * (1 - p)).toFixed(1)}`; b.style.strokeDasharray = `${lenB}`; b.style.strokeDashoffset = `${(lenB * (1 - p)).toFixed(1)}`;",
    }),
  },
  {
    id: 'data-funnel-dropoff',
    title: { zh: '漏斗转化与流失拆解', en: 'Funnel Drop-Off Breakdown' },
    category: 'data-finance',
    summary: {
      zh: '自上而下逐层收窄梯形漏斗，清晰标出每一级留存比例与最大瓶颈段。',
      en: 'Top-down tapered funnel tiers revealing step conversion rates and spotlighting the sharpest drop-off.',
    },
    intents: ['funnel', 'conversion', 'retention', 'drop off', 'pipeline', '漏斗图', '转化率', '流失', '瓶颈'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['follow-through-overlapping', 'staging', 'timing', 'solid-drawing'],
    motionTokens: { easing: 'snappyOut', staggerMs: 85, anticipationMs: 50, settleMs: 240, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-vertical-funnel',
      maxTextDensity: '4 tiers: stage name <= 8 chars + percentage',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'data-funnel-dropoff',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="tiers"></g></svg>',
      initCode:
        "const ratios = [1.0, 0.68, 0.41, 0.19]; const g = document.getElementById('tiers'); const cx = safe.left + safe.width / 2; const maxW = safe.width * 0.78; const els = ratios.map((_, i) => { const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); r.setAttribute('y', String(safe.top + 70 + i * 74)); r.setAttribute('height', '52'); r.setAttribute('rx', '10'); r.setAttribute('fill', i === 3 ? (look.accent_2 || look.accent) : look.accent); r.setAttribute('opacity', String(1 - i * 0.14)); g.appendChild(r); return r; });",
      renderCode:
        "ratios.forEach((rv, i) => { const p = i === 0 ? 1 : K.ease('snappyOut', K.progress(clamped, i * 6, i * 6 + 18)); const w = maxW * rv * p; els[i].setAttribute('x', (cx - w / 2).toFixed(1)); els[i].setAttribute('width', w.toFixed(1)); });",
    }),
  },
  {
    id: 'data-radial-gauge-donut',
    title: { zh: '环形进度与占比仪表', en: 'Radial Gauge & Donut' },
    category: 'data-finance',
    summary: {
      zh: '高对比圆环沿顺时针平滑扫出目标占比，中心同步跳出精确百分比。',
      en: 'High-contrast radial donut arc sweeping clockwise to target percentage with a centered tabular readout.',
    },
    intents: [
      'donut',
      'pie chart',
      'radial gauge',
      'percentage',
      'progress ring',
      '环形图',
      '占比',
      '进度环',
      '仪表盘',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3, 5.5],
    disneyPrinciples: ['slow-in-slow-out', 'staging', 'exaggeration', 'appeal'],
    motionTokens: { easing: 'snappyOut', staggerMs: 60, anticipationMs: 60, settleMs: 240, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-ring',
      maxTextDensity: '1 centered percentage + 2-3 legend labels',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'data-radial-gauge-donut',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><circle id="bg" fill="none" stroke-width="24"/><circle id="fg" fill="none" stroke-width="24" stroke-linecap="round"/><text id="pct" text-anchor="middle" dominant-baseline="central" font-size="56" font-weight="800"></text></svg>',
      initCode:
        "const cx = safe.left + safe.width / 2; const cy = safe.top + safe.height / 2; const r = Math.min(safe.width, safe.height) * 0.28; const C = 2 * Math.PI * r; ['bg', 'fg'].forEach((id) => { const el = document.getElementById(id); el.setAttribute('cx', cx); el.setAttribute('cy', cy); el.setAttribute('r', r); }); document.getElementById('bg').setAttribute('stroke', look.surface); const fg = document.getElementById('fg'); fg.setAttribute('stroke', look.accent); fg.setAttribute('transform', `rotate(-90 ${cx} ${cy})`); const pct = document.getElementById('pct'); pct.setAttribute('x', cx); pct.setAttribute('y', cy); pct.setAttribute('fill', look.ink);",
      renderCode:
        "const target = 0.78; const v = target * K.ease('snappyOut', K.progress(frame, 4, 34)); fg.setAttribute('stroke-dasharray', `${C.toFixed(1)}`); fg.setAttribute('stroke-dashoffset', `${(C * (1 - v)).toFixed(1)}`); pct.textContent = `${Math.round(v * 100)}%`;",
    }),
  },
  {
    id: 'data-scatter-cluster',
    title: { zh: '散点分布与聚类浮现', en: 'Scatter & Cluster Reveal' },
    category: 'data-finance',
    summary: {
      zh: '确定性播种数据点分批弹出，随后外圈柔和包络高亮聚类分群与离群点。',
      en: 'Seeded scatter points pop into coordinate space before cluster halos isolate distinct cohorts and outliers.',
    },
    intents: ['scatter', 'cluster', 'correlation', 'distribution', 'outlier', '散点图', '聚类', '相关性', '分布'],
    supportedRatios: ['16:9', '1:1', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['follow-through-overlapping', 'staging', 'appeal', 'solid-drawing'],
    motionTokens: { easing: 'spring(0.42, 0.16)', staggerMs: 35, anticipationMs: 0, settleMs: 240, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-xy-plane',
      maxTextDensity: '2 axis titles + 2-3 cluster tags',
    },
    renderTech: 'canvas2d',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'data-scatter-cluster',
      stageMarkup: '<canvas id="cv" style="position:absolute;inset:0;width:100%;height:100%;"></canvas>',
      initCode:
        "const cv = document.getElementById('cv'); cv.width = S.width_px; cv.height = S.height_px; const ctx = cv.getContext('2d'); const rand = K.rng('scatter-cluster-1'); const pts = Array.from({ length: 28 }, (_, i) => ({ x: safe.left + (i < 14 ? 0.25 : 0.72) * safe.width + (rand() - 0.5) * safe.width * 0.24, y: safe.top + (i < 14 ? 0.65 : 0.34) * safe.height + (rand() - 0.5) * safe.height * 0.24, c: i < 14 ? 0 : 1 }));",
      renderCode:
        "ctx.clearRect(0, 0, cv.width, cv.height); pts.forEach((pt, i) => { const r = 8 * K.ease('snappyOut', K.progress(frame, i, i + 12)); ctx.beginPath(); ctx.arc(pt.x, pt.y, Math.max(0.1, r), 0, Math.PI * 2); ctx.fillStyle = pt.c ? look.accent : (look.accent_2 || '#F59E0B'); ctx.fill(); });",
    }),
  },
  {
    id: 'data-waterfall-breakdown',
    title: { zh: '瀑布图增减归因拆解', en: 'Waterfall Variance Breakdown' },
    category: 'data-finance',
    summary: {
      zh: '从基线逐项叠加正向贡献与负向扣减，用虚线桥接落到最终净值柱。',
      en: 'Step-by-step positive additions and negative deductions connected by bridge lines into the net total.',
    },
    intents: ['waterfall', 'finance', 'profit bridge', 'variance', 'attribution', '瀑布图', '利润拆解', '归因', '财报'],
    supportedRatios: ['16:9', '3:4'],
    recommendedDurationSec: [4.5, 8],
    disneyPrinciples: ['follow-through-overlapping', 'timing', 'solid-drawing', 'staging'],
    motionTokens: { easing: 'snappyOut', staggerMs: 85, anticipationMs: 50, settleMs: 240, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'horizontal-bridge-chart',
      maxTextDensity: '5-6 columns, short label + signed value',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'data-waterfall-breakdown',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="cols"></g></svg>',
      initCode:
        "const steps = [50, 28, -16, 22, 84]; const g = document.getElementById('cols'); const cw = (safe.width - 100) / steps.length; const rects = steps.map((_, i) => { const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); r.setAttribute('x', String(safe.left + 50 + i * cw + 8)); r.setAttribute('width', String(cw - 16)); r.setAttribute('rx', '6'); g.appendChild(r); return r; });",
      renderCode:
        "let acc = 0; const base = safe.bottom - 70; const scale = (safe.height - 160) / 100; steps.forEach((v, i) => { const p = i === 0 ? 1 : K.ease('snappyOut', K.progress(clamped, i * 6, i * 6 + 16)); const isTotal = i === steps.length - 1; const from = isTotal ? 0 : acc; const to = isTotal ? v : acc + v; const yTop = base - Math.max(from, to) * scale; const h = Math.abs(to - from) * scale * p; rects[i].setAttribute('y', (yTop + Math.abs(to - from) * scale * (1 - p)).toFixed(1)); rects[i].setAttribute('height', h.toFixed(1)); rects[i].setAttribute('fill', isTotal ? look.accent : v >= 0 ? '#22C55E' : '#EF4444'); if (!isTotal) acc = to; });",
    }),
  },
  {
    id: 'data-heatmap-matrix',
    title: { zh: '热力图矩阵密度扫描', en: 'Heatmap Matrix Sweep' },
    category: 'data-finance',
    summary: {
      zh: '按对角波纹点亮二维热力格网，快速暴露高密峰值区块与冷区空白。',
      en: 'Diagonal wave illuminates a 2D heatmap grid so peak intensity clusters pop out immediately.',
    },
    intents: ['heatmap', 'matrix', 'grid density', 'cohort', 'intensity', '热力图', '矩阵', '密度分布', '留存矩阵'],
    supportedRatios: ['16:9', '1:1', '3:4'],
    recommendedDurationSec: [3.5, 6.5],
    disneyPrinciples: ['follow-through-overlapping', 'staging', 'appeal'],
    motionTokens: { easing: 'snappyOut', staggerMs: 40, anticipationMs: 0, settleMs: 200, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-grid-matrix',
      maxTextDensity: 'row/col short headers + 1 color-scale legend',
    },
    renderTech: 'canvas2d',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'data-heatmap-matrix',
      stageMarkup: '<canvas id="cv" style="position:absolute;inset:0;width:100%;height:100%;"></canvas>',
      initCode:
        "const cv = document.getElementById('cv'); cv.width = S.width_px; cv.height = S.height_px; const ctx = cv.getContext('2d'); const rows = 5; const cols = 7; const rand = K.rng('heatmap-v1'); const grid = Array.from({ length: rows * cols }, () => 0.15 + rand() * 0.85);",
      renderCode:
        "ctx.clearRect(0, 0, cv.width, cv.height); const cw = (safe.width - 80) / cols; const ch = (safe.height - 120) / rows; for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const p = K.lerp(0.22, 1, K.ease('snappyOut', K.progress(clamped, (r + c) * 2, (r + c) * 2 + 12))); ctx.globalAlpha = grid[r * cols + c] * p; ctx.fillStyle = look.accent; ctx.fillRect(safe.left + 40 + c * cw + 4, safe.top + 60 + r * ch + 4, cw - 8, ch - 8); } ctx.globalAlpha = 1;",
    }),
  },
  {
    id: 'data-candlestick-milestone',
    title: { zh: 'K 线区间与事件锚点', en: 'Candlestick & Milestone Callout' },
    category: 'data-finance',
    summary: {
      zh: '精炼渲染价格 K 线脉冲并在突破点落下垂直事件锚线与关键结论标签。',
      en: 'Clean OHLC candlesticks step across the chart and drop a crisp milestone marker at the breakout candle.',
    },
    intents: ['candlestick', 'stock', 'market', 'price action', 'breakout', 'k线', '金融行情', '股市', '突破点'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['timing', 'exaggeration', 'staging', 'solid-drawing'],
    motionTokens: { easing: 'snappyOut', staggerMs: 45, anticipationMs: 60, settleMs: 220, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-price-chart',
      maxTextDensity: '8-12 candles + 1 highlighted breakout callout <= 14 chars',
    },
    renderTech: 'canvas2d',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'data-candlestick-milestone',
      stageMarkup: '<canvas id="cv" style="position:absolute;inset:0;width:100%;height:100%;"></canvas>',
      initCode:
        "const cv = document.getElementById('cv'); cv.width = S.width_px; cv.height = S.height_px; const ctx = cv.getContext('2d'); const bars = [[42,48,39,51],[48,44,41,50],[44,54,42,57],[54,62,52,66],[62,59,56,64],[59,74,58,78]];",
      renderCode:
        "ctx.clearRect(0, 0, cv.width, cv.height); const step = (safe.width - 80) / bars.length; const toY = (v) => safe.bottom - 70 - (v / 90) * (safe.height - 140); bars.forEach(([o, c, l, h], i) => { const p = K.ease('snappyOut', K.progress(frame, i * 4, i * 4 + 12)); const x = safe.left + 40 + (i + 0.5) * step; const up = c >= o; ctx.strokeStyle = ctx.fillStyle = up ? '#22C55E' : '#EF4444'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, toY(l)); ctx.lineTo(x, K.lerp(toY(l), toY(h), p)); ctx.stroke(); const top = toY(Math.max(o, c)); const bh = Math.max(4, Math.abs(toY(o) - toY(c)) * p); ctx.fillRect(x - step * 0.25, top, step * 0.5, bh); });",
    }),
  },
];
