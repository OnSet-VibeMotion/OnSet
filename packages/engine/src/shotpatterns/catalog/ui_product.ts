/**
 * Category 2: UI & Product Interaction (9 deterministic shot patterns).
 * Clean-room OnSet HTML/SVG/Canvas/JS blueprints.
 */
import { buildDeterministicSnippet } from '../snippets';
import type { ShotPattern } from '../types';

export const UI_PRODUCT_PATTERNS: readonly ShotPattern[] = [
  {
    id: 'ui-cursor-click-ripple',
    title: { zh: '光标精准点击与涟漪', en: 'Cursor Click & Ripple' },
    category: 'ui-product',
    summary: {
      zh: '指针沿弧线滑向目标按钮，先微小按压挤压再释放扩散确认涟漪。',
      en: 'Pointer glides along a smooth arc to a target CTA, presses with micro-squash, and emits a crisp ripple.',
    },
    intents: ['cursor', 'click', 'ripple', 'button', 'cta', 'pointer', '光标', '点击', '涟漪', '按钮交互'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [2.5, 5],
    disneyPrinciples: ['arcs', 'anticipation', 'squash-and-stretch', 'timing'],
    motionTokens: { easing: 'snappyOut', staggerMs: 0, anticipationMs: 80, settleMs: 200, holdMs: 800 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-cta',
      maxTextDensity: '1 button label <= 10 chars + optional badge',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ui-cursor-click-ripple',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><rect id="btn" width="220" height="64" rx="14"/><circle id="ripple" fill="none" stroke-width="3"/><polygon id="cursor" points="0,0 0,28 8,21 16,32 20,29 12,18 22,18"/></svg>',
      initCode:
        "const bx = safe.left + safe.width / 2; const by = safe.top + safe.height / 2; const btn = document.getElementById('btn'); btn.setAttribute('x', bx - 110); btn.setAttribute('y', by - 32); btn.setAttribute('fill', look.accent); const rip = document.getElementById('ripple'); rip.setAttribute('cx', bx); rip.setAttribute('cy', by); rip.setAttribute('stroke', look.ink); const cur = document.getElementById('cursor'); cur.setAttribute('fill', look.ink);",
      renderCode:
        "const move = K.ease('smoothInOut', K.progress(frame, 0, 22)); const x = K.lerp(bx + 180, bx, move); const y = K.lerp(by + 120, by, move) - Math.sin(move * Math.PI) * 32; const press = frame >= 24 && frame <= 28 ? 0.94 : 1; cur.setAttribute('transform', `translate(${x.toFixed(1)},${y.toFixed(1)}) scale(${press})`); const rt = K.ease('quadOut', K.progress(frame, 26, 46)); rip.setAttribute('r', (rt * 96).toFixed(1)); rip.setAttribute('opacity', (1 - rt).toFixed(2));",
    }),
  },
  {
    id: 'ui-command-palette-search',
    title: { zh: '命令面板即时检索', en: 'Command Palette Search' },
    category: 'ui-product',
    summary: {
      zh: '快捷键唤起居中命令面板，逐字键入指令并过滤高亮最佳匹配项。',
      en: 'Centered Cmd+K palette pops in, types a deterministic query, filters rows, and highlights the selected hit.',
    },
    intents: ['command palette', 'cmd k', 'search', 'spotlight', 'quick open', '命令面板', '快捷键', '搜索框', '检索'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [3.5, 6],
    disneyPrinciples: ['staging', 'slow-in-slow-out', 'follow-through-overlapping', 'timing'],
    motionTokens: { easing: 'snappyOut', staggerMs: 45, anticipationMs: 60, settleMs: 220, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'upper-center-modal',
      maxTextDensity: '1 query input + 3-4 result rows <= 18 chars',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ui-command-palette-search',
      stageMarkup:
        '<div id="pal" style="position:absolute;border-radius:16px;padding:20px;font:600 22px/1.5 sans-serif;"><div id="q"></div><div id="hit" style="margin-top:12px;padding:10px 14px;border-radius:10px;">Export Timeline</div></div>',
      initCode:
        "const pal = document.getElementById('pal'); Object.assign(pal.style, { left: `${safe.left + 48}px`, top: `${safe.top + safe.height * 0.25}px`, width: `${safe.width - 96}px`, background: look.surface, color: look.ink }); const q = document.getElementById('q'); const hit = document.getElementById('hit'); const query = 'export';",
      renderCode:
        "const open = K.ease('snappyOut', K.progress(frame, 0, 12)); pal.style.transform = `scale(${K.lerp(0.94, 1, open).toFixed(3)})`; pal.style.opacity = open.toFixed(3); const n = Math.floor(K.progress(frame, 10, 32) * (query.length + 0.99)); q.textContent = '> ' + query.slice(0, n); hit.style.background = n >= 3 ? look.accent : 'transparent';",
    }),
  },
  {
    id: 'ui-before-after-slider',
    title: { zh: '前后对比拖动滑块', en: 'Split Before-After Slider' },
    category: 'ui-product',
    summary: {
      zh: '一条清晰分割线与手柄左右平顺扫过画面，即时对比优化前与优化后效果。',
      en: 'Crisp vertical split handle sweeps across a frame to contrast before vs. after states cleanly.',
    },
    intents: ['before after', 'slider', 'compare', 'wipe', 'upgrade', '前后对比', '对比滑块', '优化前后', '拉杆'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3.5, 6.5],
    disneyPrinciples: ['slow-in-slow-out', 'staging', 'solid-drawing', 'appeal'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 0, anticipationMs: 60, settleMs: 240, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'full-stage-split',
      maxTextDensity: '2 corner pills (Before / After <= 8 chars)',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ui-before-after-slider',
      stageMarkup:
        '<div id="wrap" style="position:absolute;overflow:hidden;border-radius:16px;"><div id="before" style="position:absolute;inset:0;"></div><div id="after" style="position:absolute;inset:0;"></div><div id="bar" style="position:absolute;top:0;bottom:0;width:4px;"></div></div>',
      initCode:
        "const wrap = document.getElementById('wrap'); Object.assign(wrap.style, { left: `${safe.left + 20}px`, top: `${safe.top + 40}px`, width: `${safe.width - 40}px`, height: `${safe.height - 80}px` }); document.getElementById('before').style.background = look.surface; const after = document.getElementById('after'); after.style.background = look.accent; const bar = document.getElementById('bar'); bar.style.background = look.ink;",
      renderCode:
        "const pct = K.lerp(18, 84, K.ease('smoothInOut', K.progress(frame, 8, Math.max(18, S.frames - 16)))); after.style.clipPath = `inset(0 ${(100 - pct).toFixed(2)}% 0 0)`; bar.style.left = `${pct.toFixed(2)}%`;",
    }),
  },
  {
    id: 'ui-responsive-morph',
    title: { zh: '移动端到桌面端响应式变形', en: 'Mobile-to-Desktop Responsive Morph' },
    category: 'ui-product',
    summary: {
      zh: '同一设备外框在竖屏手机与宽屏桌面之间流畅形变，内部卡片自动重排栅格。',
      en: 'Single device viewport morphs smoothly from phone portrait to desktop landscape while inner grids reflow.',
    },
    intents: [
      'responsive',
      'mobile',
      'desktop',
      'device morph',
      'cross platform',
      '响应式',
      '多端适配',
      '手机到桌面',
      '变形',
    ],
    supportedRatios: ['16:9', '1:1', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['slow-in-slow-out', 'squash-and-stretch', 'solid-drawing', 'timing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 50, anticipationMs: 80, settleMs: 280, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-device-frame',
      maxTextDensity: '1 viewport label + 3 abstract UI blocks',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ui-responsive-morph',
      stageMarkup:
        '<div id="dev" style="position:absolute;border:3px solid;border-radius:28px;box-sizing:border-box;"></div>',
      initCode:
        "const dev = document.getElementById('dev'); dev.style.borderColor = look.ink; dev.style.background = look.surface;",
      renderCode:
        "const m = K.ease('smoothInOut', K.progress(frame, 12, Math.max(24, S.frames - 24))); const w = K.lerp(safe.width * 0.34, safe.width * 0.84, m); const h = K.lerp(safe.height * 0.72, safe.height * 0.56, m); dev.style.width = `${w.toFixed(1)}px`; dev.style.height = `${h.toFixed(1)}px`; dev.style.left = `${(safe.left + (safe.width - w) / 2).toFixed(1)}px`; dev.style.top = `${(safe.top + (safe.height - h) / 2).toFixed(1)}px`; dev.style.borderRadius = `${K.lerp(34, 16, m).toFixed(1)}px`;",
    }),
  },
  {
    id: 'ui-modal-drawer-reveal',
    title: { zh: '抽屉与弹窗焦距浮现', en: 'Modal & Drawer Reveal' },
    category: 'ui-product',
    summary: {
      zh: '背景微暗退后，主面板以抽屉曲线滑入并聚焦关键配置或审批动作。',
      en: 'Backdrop dims subtly as a crisp drawer or modal glides in with `drawerOut` easing to frame a key action.',
    },
    intents: ['modal', 'drawer', 'sheet', 'dialog', 'popover', '弹窗', '抽屉', '浮层', '确认框'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3, 5.5],
    disneyPrinciples: ['slow-in-slow-out', 'staging', 'secondary-action', 'solid-drawing'],
    motionTokens: { easing: 'drawerOut', staggerMs: 55, anticipationMs: 0, settleMs: 240, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'bottom-or-right-drawer',
      maxTextDensity: '1 title + 2 setting rows + 1 primary action',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ui-modal-drawer-reveal',
      stageMarkup:
        '<div id="dim" style="position:absolute;inset:0;background:#000;"></div><div id="drawer" style="position:absolute;border-radius:18px;padding:24px;box-sizing:border-box;"></div>',
      initCode:
        "const dim = document.getElementById('dim'); const drawer = document.getElementById('drawer'); Object.assign(drawer.style, { left: `${safe.left + 32}px`, width: `${safe.width - 64}px`, height: `${safe.height * 0.48}px`, background: look.surface, border: `2px solid ${look.accent}` });",
      renderCode:
        "const p = K.ease('drawerOut', K.progress(frame, 4, 24)); dim.style.opacity = (p * 0.45).toFixed(3); drawer.style.top = `${K.lerp(safe.bottom + 40, safe.bottom - safe.height * 0.52, p).toFixed(1)}px`;",
    }),
  },
  {
    id: 'ui-notification-cascade',
    title: { zh: '通知消息级联堆叠', en: 'Notification Cascade Stack' },
    category: 'ui-product',
    summary: {
      zh: '多条事件提示以弹性交错节奏依次顶入堆栈，旧条目平滑下移微缩保持层次。',
      en: 'Toast notifications spring into a live stack while older items shift downward and scale subtly.',
    },
    intents: ['notification', 'toast', 'alert', 'feed', 'cascade', '通知', '消息提醒', '级联', '动态流'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3.5, 6],
    disneyPrinciples: ['follow-through-overlapping', 'squash-and-stretch', 'timing', 'secondary-action'],
    motionTokens: { easing: 'spring(0.45, 0.2)', staggerMs: 85, anticipationMs: 40, settleMs: 260, holdMs: 850 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'top-center-stack',
      maxTextDensity: '3-4 compact cards <= 16 chars each',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ui-notification-cascade',
      stageMarkup: '<div id="stack" style="position:absolute;"></div>',
      initCode:
        "const msgs = ['Build passed (1.8s)', '4/4 CI checks green', 'Release v2.6 published']; const stack = document.getElementById('stack'); Object.assign(stack.style, { left: `${safe.left + 40}px`, top: `${safe.top + 60}px`, width: `${safe.width - 80}px` }); const cards = msgs.map((m) => { const d = document.createElement('div'); d.textContent = m; Object.assign(d.style, { padding: '16px 20px', marginBottom: '14px', borderRadius: '14px', background: look.surface, color: look.ink, font: '600 22px sans-serif', borderLeft: `5px solid ${look.accent}` }); stack.appendChild(d); return d; });",
      renderCode:
        'cards.forEach((c, i) => { const s = K.spring(frame, i * 10, { duration: 0.45, bounce: 0.18 }); c.style.opacity = K.clamp(s, 0, 1).toFixed(3); c.style.transform = `translateY(${((1 - s) * -28).toFixed(1)}px) scale(${K.lerp(0.94, 1, K.clamp(s, 0, 1.05)).toFixed(3)})`; });',
    }),
  },
  {
    id: 'ui-code-diff-highlight',
    title: { zh: '代码编辑器 Diff 高亮聚焦', en: 'Code Editor Diff Highlight' },
    category: 'ui-product',
    summary: {
      zh: '在离线编辑器窗口中逐段点亮关键代码行、暗化上下文并标出性能或语义变化。',
      en: 'Offline code pane dims surrounding context while spotlighting target diff hunks with callout pills.',
    },
    intents: [
      'code editor',
      'code highlight',
      'syntax',
      'diff',
      'programming',
      '代码高亮',
      '编辑器',
      '源码讲解',
      '代码对比',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 8],
    disneyPrinciples: ['staging', 'slow-in-slow-out', 'timing', 'solid-drawing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 60, anticipationMs: 0, settleMs: 220, holdMs: 1100 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-code-window',
      maxTextDensity: '5-7 short code lines <= 36 cols',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ui-code-diff-highlight',
      stageMarkup:
        '<div id="ed" style="position:absolute;border-radius:16px;padding:24px;font:500 22px/1.7 monospace;"></div>',
      initCode:
        "const code = ['function render(frame) {', '  const t = SceneKit.progress(frame, 0, 60);', '  const e = SceneKit.ease(\"snappyOut\", t);', '  node.style.opacity = e.toFixed(3);', '}']; const ed = document.getElementById('ed'); Object.assign(ed.style, { left: `${safe.left + 24}px`, top: `${safe.top + 80}px`, width: `${safe.width - 48}px`, background: look.surface, color: look.ink }); const lines = code.map((ln) => { const d = document.createElement('div'); d.textContent = ln; d.style.padding = '4px 10px'; d.style.borderRadius = '6px'; ed.appendChild(d); return d; });",
      renderCode:
        "const focusIdx = t < 0.5 ? 1 : 2; lines.forEach((el, i) => { const on = i === focusIdx; el.style.opacity = on ? '1' : '0.38'; el.style.background = on ? 'rgba(56,189,248,0.18)' : 'transparent'; });",
    }),
  },
  {
    id: 'ui-browser-walkthrough',
    title: { zh: '浏览器窗口聚焦漫游', en: 'Browser Window Walkthrough' },
    category: 'ui-product',
    summary: {
      zh: '用虚拟相机在带地址栏的页面画布上平滑推拉与巡游，依次放大关键功能模块。',
      en: 'Virtual camera pans and zooms across a crisp browser frame to spotlight sequential UI regions.',
    },
    intents: [
      'browser',
      'product tour',
      'walkthrough',
      'screen zoom',
      'ui demo',
      '浏览器',
      '产品演示',
      '界面漫游',
      '局部放大',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4.5, 8],
    disneyPrinciples: ['arcs', 'slow-in-slow-out', 'staging', 'appeal'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 0, anticipationMs: 70, settleMs: 300, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'camera-framed-viewport',
      maxTextDensity: '1 URL bar + 2-3 zoomed feature callouts',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ui-browser-walkthrough',
      stageMarkup:
        '<div id="vp" style="position:absolute;border-radius:16px;border:2px solid;overflow:hidden;"><div id="inner" style="width:100%;height:100%;padding:24px;box-sizing:border-box;"><div id="urlBar" style="height:36px;border-radius:10px;padding:6px 14px;font:600 16px/24px monospace;margin-bottom:20px;">onset.local/workspace</div><div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;"><div id="blkA" style="height:150px;border-radius:12px;padding:16px;font:700 22px sans-serif;">Overview Panel</div><div id="blkB" style="height:150px;border-radius:12px;padding:16px;font:700 22px sans-serif;">Spotlight Feature</div></div></div></div>',
      motionImport: "import { VirtualCamera, blendCameras, applyToDOM } from './camera-rig.js';",
      initCode:
        "const vp = document.getElementById('vp'); Object.assign(vp.style, { left: `${safe.left + 20}px`, top: `${safe.top + 36}px`, width: `${safe.width - 40}px`, height: `${safe.height - 72}px`, borderColor: look.accent, background: look.surface }); const inner = document.getElementById('inner'); Object.assign(document.getElementById('urlBar').style, { background: look.background, color: look.ink }); Object.assign(document.getElementById('blkA').style, { background: look.background, color: look.ink }); Object.assign(document.getElementById('blkB').style, { background: look.accent, color: look.background }); const camA = new VirtualCamera({ position: [0, 0, 1], zoom: 1 }); const camB = new VirtualCamera({ position: [-80, 20, 1], zoom: 1.35 }); const camC = new VirtualCamera({ position: [120, -20, 1], zoom: 1.5 });",
      renderCode:
        "const mid = Math.round(S.frames * 0.45); const cam = clamped < mid ? blendCameras(camA, camB, K.ease('smoothInOut', K.progress(clamped, 6, mid))) : blendCameras(camB, camC, K.ease('smoothInOut', K.progress(clamped, mid, Math.max(mid + 10, S.frames - 12)))); applyToDOM(inner, cam);",
    }),
  },
  {
    id: 'ui-toggle-state-micro',
    title: { zh: '开关与芯片微交互反馈', en: 'Toggle & Chip Micro-Interaction' },
    category: 'ui-product',
    summary: {
      zh: '特写呈现功能开关拨动、标签变色与微幅挤压拉伸反馈，快速传达模式切换。',
      en: 'Close-up toggle switch snap with area-preserving thumb squash and status chip color transition.',
    },
    intents: ['toggle', 'switch', 'feature flag', 'micro interaction', 'enable', '开关', '切换', '启用', '微交互'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [2, 4],
    disneyPrinciples: ['squash-and-stretch', 'anticipation', 'timing', 'secondary-action'],
    motionTokens: { easing: 'spring(0.35, 0.24)', staggerMs: 40, anticipationMs: 60, settleMs: 180, holdMs: 800 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-hero-toggle',
      maxTextDensity: '1 feature title <= 14 chars + ON/OFF state pill',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ui-toggle-state-micro',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><rect id="pill" width="180" height="84" rx="42"/><ellipse id="knob" rx="32" ry="32"/></svg>',
      motionImport: "import { squashStretch } from './game-feel.js';",
      initCode:
        "const cx = safe.left + safe.width / 2; const cy = safe.top + safe.height / 2; const pill = document.getElementById('pill'); pill.setAttribute('x', cx - 90); pill.setAttribute('y', cy - 42); const knob = document.getElementById('knob'); knob.setAttribute('cy', cy); knob.setAttribute('fill', look.ink);",
      renderCode:
        "const s = K.spring(clamped, 14, { duration: 0.38, bounce: 0.22 }); const u = K.clamp(s, 0, 1.06); knob.setAttribute('cx', K.lerp(cx - 46, cx + 46, u).toFixed(1)); pill.setAttribute('fill', u > 0.5 ? look.accent : look.surface); const sq = squashStretch(Math.abs(1 - Math.min(1, u)) * 520, { maxStretch: 1.12 }); knob.setAttribute('rx', (32 * sq.sx).toFixed(1)); knob.setAttribute('ry', (32 * sq.sy).toFixed(1));",
    }),
  },
];
