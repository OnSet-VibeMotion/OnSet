/**
 * Category 7 (Part B): Transitions, Pacing & Summary Closers (6 deterministic shot patterns).
 * Clean-room OnSet HTML/SVG/Canvas/JS blueprints.
 */
import { buildDeterministicSnippet } from '../snippets';
import type { ShotPattern } from '../types';

export const STORYTELLING_TRANSITION_PATTERNS: readonly ShotPattern[] = [
  {
    id: 'story-match-cut-anchor',
    title: { zh: '匹配剪辑锚点形态衔接', en: 'Match-Cut Anchor Bridge' },
    category: 'storytelling-transitions',
    summary: {
      zh: '保留同一几何中心锚点（圆形或卡片），跨场景平滑形变为下一镜主体，消除硬切割裂。',
      en: 'Preserves a shared geometric anchor shape that morphs directly into the next scene subject.',
    },
    intents: ['match cut', 'morph transition', 'anchor', 'continuity', 'seamless', '匹配剪辑', '形态衔接', '无痕转场'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [2, 4],
    disneyPrinciples: ['slow-in-slow-out', 'squash-and-stretch', 'solid-drawing', 'appeal'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 0, anticipationMs: 60, settleMs: 240, holdMs: 800 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'exact-center-morph-anchor',
      maxTextDensity: '1 short anchor label <= 10 chars',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-match-cut-anchor',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><rect id="shape"/></svg>',
      initCode:
        "const cx = safe.left + safe.width / 2; const cy = safe.top + safe.height / 2; const sh = document.getElementById('shape'); sh.setAttribute('fill', look.accent);",
      renderCode:
        "const m = K.ease('smoothInOut', K.progress(frame, 6, Math.max(18, S.frames - 12))); const w = K.lerp(120, safe.width * 0.72, m); const h = K.lerp(120, safe.height * 0.42, m); sh.setAttribute('x', (cx - w / 2).toFixed(1)); sh.setAttribute('y', (cy - h / 2).toFixed(1)); sh.setAttribute('width', w.toFixed(1)); sh.setAttribute('height', h.toFixed(1)); sh.setAttribute('rx', K.lerp(60, 18, m).toFixed(1));",
    }),
  },
  {
    id: 'story-whip-pan-wipe',
    title: { zh: '甩镜动态模糊横扫转场', en: 'Whip-Pan Motion Wipe' },
    category: 'storytelling-transitions',
    summary: {
      zh: '高速横向甩镜配合定向色带切屏，在 350–500ms 内利落切换前后两个叙事空间。',
      en: 'Fast horizontal whip-pan ribbon sweep transferring momentum cleanly between two narrative panels.',
    },
    intents: ['whip pan', 'wipe', 'fast transition', 'swipe', 'cut', '甩镜', '横扫转场', '快切', '转场'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [1.5, 3.5],
    disneyPrinciples: ['anticipation', 'slow-in-slow-out', 'exaggeration', 'timing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 40, anticipationMs: 60, settleMs: 180, holdMs: 800 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'full-frame-horizontal-sweep',
      maxTextDensity: '1 incoming headline <= 14 chars',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-whip-pan-wipe',
      stageMarkup:
        '<div id="paneA" style="position:absolute;inset:0;"></div><div id="paneB" style="position:absolute;inset:0;"></div><div id="ribbon" style="position:absolute;top:0;bottom:0;width:96px;"></div>',
      initCode:
        "const a = document.getElementById('paneA'); const b = document.getElementById('paneB'); const rib = document.getElementById('ribbon'); a.style.background = look.background; b.style.background = look.surface; rib.style.background = look.accent;",
      renderCode:
        "const u = K.ease('smoothInOut', K.progress(clamped, 4, Math.min(S.frames - 2, 22))); a.style.transform = `translateX(${(-u * S.width_px).toFixed(1)}px)`; b.style.transform = `translateX(${((1 - u) * S.width_px).toFixed(1)}px)`; rib.style.left = `${K.lerp(S.width_px + 40, -140, u).toFixed(1)}px`;",
    }),
  },
  {
    id: 'story-iris-aperture-reveal',
    title: { zh: '光圈虹膜开合揭示', en: 'Iris & Aperture Reveal' },
    category: 'storytelling-transitions',
    summary: {
      zh: '以居中圆形光圈遮罩从焦点向外打开或向内收束，极具电影感地开启或收尾章节。',
      en: 'Circular iris clip-path expands from or closes onto a focal point for classic cinematic reveals.',
    },
    intents: [
      'iris',
      'aperture',
      'circle reveal',
      'mask reveal',
      'spotlight open',
      '光圈',
      '虹膜转场',
      '圆形遮罩',
      '揭示',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [2, 4.5],
    disneyPrinciples: ['staging', 'slow-in-slow-out', 'anticipation', 'appeal'],
    motionTokens: { easing: 'drawerOut', staggerMs: 0, anticipationMs: 60, settleMs: 240, holdMs: 850 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-circular-aperture',
      maxTextDensity: '1 centered hero motif or short title <= 12 chars',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-iris-aperture-reveal',
      stageMarkup:
        '<div id="scene" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font:800 44px sans-serif;">ONSET</div>',
      initCode:
        "const el = document.getElementById('scene'); el.style.background = look.surface; el.style.color = look.ink;",
      renderCode:
        "const p = K.ease('drawerOut', K.progress(frame, 2, 24)); const rad = K.lerp(8, 78, p); el.style.clipPath = `circle(${rad.toFixed(1)}% at 50% 50%)`;",
    }),
  },
  {
    id: 'story-dual-timeline-split',
    title: { zh: '分屏双时间线同步对照', en: 'Split-Screen Dual Timeline' },
    category: 'storytelling-transitions',
    summary: {
      zh: '上下或左右双轨共用同一时间标尺，直观对比串行与并行、旧流程与新流程的耗时差异。',
      en: 'Synchronized split-screen tracks sharing one clock to contrast serial vs. parallel execution speed.',
    },
    intents: [
      'split screen',
      'dual timeline',
      'parallel vs serial',
      'speedup',
      'race',
      '双时间线',
      '分屏对比',
      '并行加速',
      '耗时对比',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7.5],
    disneyPrinciples: ['timing', 'staging', 'follow-through-overlapping', 'exaggeration'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 50, anticipationMs: 40, settleMs: 220, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'upper-lower-synced-tracks',
      maxTextDensity: '2 track titles + 2 completion duration badges',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-dual-timeline-split',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><rect id="slow" height="44" rx="10"/><rect id="fast" height="44" rx="10"/></svg>',
      initCode:
        "const x = safe.left + 44; const maxW = safe.width - 88; const slow = document.getElementById('slow'); slow.setAttribute('x', x); slow.setAttribute('y', safe.top + safe.height * 0.34); slow.setAttribute('fill', look.surface); const fast = document.getElementById('fast'); fast.setAttribute('x', x); fast.setAttribute('y', safe.top + safe.height * 0.58); fast.setAttribute('fill', look.accent);",
      renderCode:
        "slow.setAttribute('width', (maxW * K.progress(frame, 4, S.frames - 4)).toFixed(1)); fast.setAttribute('width', (maxW * K.ease('snappyOut', K.progress(frame, 4, Math.round(S.frames * 0.38)))).toFixed(1));",
    }),
  },
  {
    id: 'story-dramatic-pause-hold',
    title: { zh: '强停顿呼吸留白注意力框', en: 'Dramatic Pause & Attention Hold' },
    category: 'storytelling-transitions',
    summary: {
      zh: '在密集信息之后主动清空噪声，用极简取景框与 1 秒以上稳定留白放大关键提问或转折。',
      en: 'Intentional stillness frame with minimal viewfinder brackets and >= 1s breathing hold to amplify a pivot.',
    },
    intents: [
      'pause',
      'breathing room',
      'silence',
      'dramatic hold',
      'pivot',
      'rhythm',
      '留白停顿',
      '呼吸感',
      '转折',
      '注意力定格',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [2.5, 5],
    disneyPrinciples: ['appeal', 'timing', 'staging'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 0, anticipationMs: 0, settleMs: 300, holdMs: 1400 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-minimal-frame',
      maxTextDensity: '1 short question or pivot phrase <= 14 chars',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-dramatic-pause-hold',
      stageMarkup:
        '<div id="box" style="position:absolute;border:2px solid;border-radius:18px;display:flex;align-items:center;justify-content:center;font:700 40px/1.3 sans-serif;text-align:center;padding:24px;box-sizing:border-box;"></div>',
      initCode:
        "const box = document.getElementById('box'); Object.assign(box.style, { left: `${safe.left + 48}px`, top: `${safe.top + safe.height * 0.32}px`, width: `${safe.width - 96}px`, height: `${safe.height * 0.36}px`, borderColor: look.accent, color: look.ink }); box.textContent = 'Wait—what happens at scale?';",
      renderCode:
        "const p = K.ease('smoothInOut', K.progress(frame, 0, 14)); box.style.opacity = K.lerp(0.75, 1, p).toFixed(3); box.style.transform = `scale(${K.lerp(0.985, 1, p).toFixed(4)})`;",
    }),
  },
  {
    id: 'story-summary-takeaway-grid',
    title: { zh: '总结要点网格全览收尾', en: 'Summary Takeaway Grid' },
    category: 'storytelling-transitions',
    summary: {
      zh: '用 2x2 卡片网格将全片核心收获一次收拢，方便观众截屏保存与记忆复述。',
      en: 'Clean 2x2 summary grid uniting the episode key lessons into a single screenshot-friendly closing frame.',
    },
    intents: [
      'summary',
      'grid',
      'takeaways',
      'outro',
      'wrap up',
      'cheatsheet',
      '总结网格',
      '全览收尾',
      '截屏总结',
      '复盘卡',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [4, 7.5],
    disneyPrinciples: ['follow-through-overlapping', 'staging', 'solid-drawing', 'appeal'],
    motionTokens: { easing: 'snappyOut', staggerMs: 65, anticipationMs: 40, settleMs: 240, holdMs: 1200 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-2x2-card-grid',
      maxTextDensity: '4 tiles, each title <= 10 chars + 1 short line',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'story-summary-takeaway-grid',
      stageMarkup:
        '<div id="grid" style="position:absolute;display:grid;grid-template-columns:1fr 1fr;gap:16px;"></div>',
      initCode:
        "const grid = document.getElementById('grid'); Object.assign(grid.style, { left: `${safe.left + 28}px`, top: `${safe.top + 64}px`, width: `${safe.width - 56}px` }); const tiles = ['60+ Patterns', 'Disney 12 Rules', '100% Offline', 'Zero Drift'].map((tText) => { const d = document.createElement('div'); d.textContent = tText; Object.assign(d.style, { padding: '24px 18px', borderRadius: '16px', background: look.surface, color: look.ink, font: '800 26px sans-serif', borderBottom: `4px solid ${look.accent}` }); grid.appendChild(d); return d; });",
      renderCode:
        "tiles.forEach((tile, i) => { const off = K.stagger(i, tiles.length, 14, 'sineOut'); const p = K.ease('snappyOut', K.progress(frame, off, off + 16)); tile.style.opacity = p.toFixed(3); tile.style.transform = `scale(${K.lerp(0.92, 1, p).toFixed(3)})`; });",
    }),
  },
];
