/**
 * Category 6: Narrative, Editorial & Typography (10 deterministic shot patterns).
 * Clean-room OnSet HTML/SVG/Canvas/JS blueprints.
 */
import { buildDeterministicSnippet } from '../snippets';
import type { ShotPattern } from '../types';

export const NARRATIVE_EDITORIAL_PATTERNS: readonly ShotPattern[] = [
  {
    id: 'edit-kinetic-thesis-card',
    title: { zh: '强张力动力学核心论点卡', en: 'Bold Kinetic Thesis Card' },
    category: 'narrative-editorial',
    summary: {
      zh: '用大字重核心金句配合底色横条扫过与微过冲落定，一击确立开篇观点。',
      en: 'High-impact kinetic headline with accent highlight sweep and controlled 1.04 overshoot settle.',
    },
    intents: [
      'thesis',
      'headline',
      'kinetic typography',
      'hook',
      'title card',
      '核心论点',
      '标题卡',
      '动力学排版',
      '开场金句',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [2.5, 5],
    disneyPrinciples: ['exaggeration', 'anticipation', 'staging', 'timing'],
    motionTokens: { easing: 'snappyOut', staggerMs: 55, anticipationMs: 70, settleMs: 220, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-editorial-block',
      maxTextDensity: '1 thesis <= 16 chars + 1 accent keyword',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'edit-kinetic-thesis-card',
      stageMarkup:
        '<div id="card" style="position:absolute;text-align:center;"><div id="title" style="font:800 54px/1.25 sans-serif;"></div><div id="bar" style="height:8px;margin:18px auto 0;border-radius:4px;"></div></div>',
      initCode:
        "const card = document.getElementById('card'); Object.assign(card.style, { left: `${safe.left + 32}px`, top: `${safe.top + safe.height * 0.36}px`, width: `${safe.width - 64}px`, color: look.ink }); document.getElementById('title').textContent = 'Determinism Beats Guesswork'; const bar = document.getElementById('bar'); bar.style.background = look.accent;",
      renderCode:
        "const s = K.spring(frame, 2, { duration: 0.45, bounce: 0.16 }); card.style.transform = `translateY(${((1 - K.clamp(s, 0, 1.05)) * 28).toFixed(1)}px) scale(${K.lerp(0.95, 1, K.clamp(s, 0, 1.05)).toFixed(3)})`; bar.style.width = `${(K.ease('snappyOut', K.progress(frame, 8, 26)) * 240).toFixed(1)}px`;",
    }),
  },
  {
    id: 'edit-three-point-divider',
    title: { zh: '三要点章节转场分隔屏', en: '3-Point Chapter Divider' },
    category: 'narrative-editorial',
    summary: {
      zh: '展示三步章节目录并高亮当前进入的章节编号，给观众清晰的结构路标。',
      en: 'Three-item chapter index that elevates and highlights the active section number as a structural signpost.',
    },
    intents: [
      'chapter divider',
      'agenda',
      'outline',
      'three points',
      'section title',
      '章节分隔',
      '目录',
      '三要点',
      '路标',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3, 5.5],
    disneyPrinciples: ['staging', 'follow-through-overlapping', 'timing', 'appeal'],
    motionTokens: { easing: 'snappyOut', staggerMs: 75, anticipationMs: 50, settleMs: 240, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'left-aligned-chapter-list',
      maxTextDensity: '3 short chapter titles <= 12 chars each',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'edit-three-point-divider',
      stageMarkup: '<div id="list" style="position:absolute;"></div>',
      initCode:
        "const items = ['01  Problem', '02  Mechanism', '03  Proof']; const list = document.getElementById('list'); Object.assign(list.style, { left: `${safe.left + 48}px`, top: `${safe.top + safe.height * 0.28}px`, width: `${safe.width - 96}px` }); const rows = items.map((txt, i) => { const d = document.createElement('div'); d.textContent = txt; Object.assign(d.style, { font: '800 34px/1.6 sans-serif', color: i === 1 ? look.accent : look.ink, padding: '8px 0' }); list.appendChild(d); return d; });",
      renderCode:
        "rows.forEach((el, i) => { const p = K.ease('snappyOut', K.progress(frame, i * 5, i * 5 + 16)); el.style.opacity = ((i === 1 ? 1 : 0.42) * p).toFixed(3); el.style.transform = `translateX(${((1 - p) * -32).toFixed(1)}px)`; });",
    }),
  },
  {
    id: 'edit-timeline-milestone',
    title: { zh: '时间轴里程碑横向推进', en: 'Timeline Milestone Scroll' },
    category: 'narrative-editorial',
    summary: {
      zh: '沿水平时间轴依次点亮年份节点与关键事件胶囊，呈现演进史或产品路线图。',
      en: 'Horizontal timeline rail advancing through dated milestone nodes with staggered event cards.',
    },
    intents: ['timeline', 'history', 'roadmap', 'milestone', 'evolution', '时间轴', '里程碑', '发展史', '路线图'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4.5, 8],
    disneyPrinciples: ['follow-through-overlapping', 'slow-in-slow-out', 'timing', 'solid-drawing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 85, anticipationMs: 40, settleMs: 240, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-horizontal-rail',
      maxTextDensity: '3-4 dated milestones, each <= 10 chars',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'edit-timeline-milestone',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><line id="base" stroke-width="4"/><line id="prog" stroke-width="4"/><g id="pts"></g></svg>',
      initCode:
        "const y = safe.top + safe.height * 0.52; const x0 = safe.left + 56; const x1 = safe.right - 56; const base = document.getElementById('base'); const prog = document.getElementById('prog'); [base, prog].forEach((l) => { l.setAttribute('x1', x0); l.setAttribute('y1', y); l.setAttribute('y2', y); }); base.setAttribute('x2', x1); base.setAttribute('stroke', look.surface); prog.setAttribute('stroke', look.accent); const g = document.getElementById('pts'); const dots = [0, 0.33, 0.66, 1].map((u) => { const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('cx', (x0 + (x1 - x0) * u).toFixed(1)); c.setAttribute('cy', y); c.setAttribute('r', '12'); g.appendChild(c); return { c, u }; });",
      renderCode:
        "const p = K.ease('smoothInOut', K.progress(frame, 4, Math.max(20, S.frames - 16))); prog.setAttribute('x2', K.lerp(x0, x1, p).toFixed(1)); dots.forEach(({ c, u }) => { const on = p >= u - 0.02; c.setAttribute('fill', on ? look.accent : look.surface); c.setAttribute('r', on ? '15' : '10'); });",
    }),
  },
  {
    id: 'edit-quote-callout',
    title: { zh: '金句引用与高亮强调块', en: 'Quote & Callout Emphasis' },
    category: 'narrative-editorial',
    summary: {
      zh: '左侧竖条率先展开，引文与出处稳步显现，随后荧光色底块精准划过核心词。',
      en: 'Accent vertical rule draws in, pull-quote lands crisply, and a highlighter bar sweeps under key words.',
    },
    intents: ['quote', 'callout', 'citation', 'highlight', 'testimonial', '金句', '引用', '名言', '重点强调'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3.5, 6.5],
    disneyPrinciples: ['staging', 'follow-through-overlapping', 'timing', 'appeal'],
    motionTokens: { easing: 'drawerOut', staggerMs: 70, anticipationMs: 0, settleMs: 240, holdMs: 1100 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-left-bar-quote',
      maxTextDensity: '1 quote <= 28 chars + 1 author attribution',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'edit-quote-callout',
      stageMarkup:
        '<div id="qbox" style="position:absolute;display:flex;gap:20px;align-items:stretch;"><div id="rule" style="width:6px;border-radius:3px;"></div><div id="txt" style="font:700 34px/1.45 sans-serif;"></div></div>',
      initCode:
        "const qbox = document.getElementById('qbox'); Object.assign(qbox.style, { left: `${safe.left + 44}px`, top: `${safe.top + safe.height * 0.34}px`, width: `${safe.width - 88}px`, color: look.ink }); const rule = document.getElementById('rule'); rule.style.background = look.accent; const txt = document.getElementById('txt'); txt.textContent = '\"Make the right frame inevitable.\"';",
      renderCode:
        "const r = K.ease('drawerOut', K.progress(frame, 0, 14)); const tp = K.ease('snappyOut', K.progress(frame, 6, 24)); rule.style.transform = `scaleY(${r.toFixed(3)})`; rule.style.transformOrigin = 'top'; txt.style.opacity = tp.toFixed(3); txt.style.transform = `translateX(${((1 - tp) * 20).toFixed(1)}px)`;",
    }),
  },
  {
    id: 'edit-pro-con-balance',
    title: { zh: '利弊权衡动态天平', en: 'Pro-vs-Con Balance Scale' },
    category: 'narrative-editorial',
    summary: {
      zh: '左右托盘分别落入收益与代价筹码，横梁随物理阻尼倾斜定格最终权衡结论。',
      en: 'Pro and con weights drop onto opposing pans as the beam tilts with damped spring physics.',
    },
    intents: ['pro con', 'tradeoff', 'balance', 'scale', 'weigh', '利弊', '权衡', '天平', '优缺点'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['squash-and-stretch', 'anticipation', 'follow-through-overlapping', 'solid-drawing'],
    motionTokens: { easing: 'spring(0.55, 0.22)', staggerMs: 80, anticipationMs: 70, settleMs: 320, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-fulcrum-beam',
      maxTextDensity: '2 pan labels (Pro / Con) + 2 concise bullet pairs',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'edit-pro-con-balance',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><polygon id="base"/><g id="beam"><line id="bar" stroke-width="6" stroke-linecap="round"/><circle id="lpan" r="24"/><circle id="rpan" r="24"/></g></svg>',
      initCode:
        "const cx = safe.left + safe.width / 2; const cy = safe.top + safe.height * 0.54; const hw = safe.width * 0.3; document.getElementById('base').setAttribute('points', `${cx},${cy} ${cx - 24},${cy + 58} ${cx + 24},${cy + 58}`); document.getElementById('base').setAttribute('fill', look.surface); const bar = document.getElementById('bar'); bar.setAttribute('x1', cx - hw); bar.setAttribute('x2', cx + hw); bar.setAttribute('y1', cy); bar.setAttribute('y2', cy); bar.setAttribute('stroke', look.ink); const lp = document.getElementById('lpan'); lp.setAttribute('cx', cx - hw); lp.setAttribute('cy', cy - 28); lp.setAttribute('fill', '#22C55E'); const rp = document.getElementById('rpan'); rp.setAttribute('cx', cx + hw); rp.setAttribute('cy', cy - 28); rp.setAttribute('fill', '#EF4444'); const beam = document.getElementById('beam');",
      renderCode:
        "const tilt = -12 * K.spring(frame, 10, { duration: 0.6, bounce: 0.22 }); beam.setAttribute('transform', `rotate(${tilt.toFixed(2)} ${cx} ${cy})`);",
    }),
  },
  {
    id: 'edit-myth-fact-flip',
    title: { zh: '误区与真相翻转揭晓', en: 'Myth-vs-Fact Card Flip' },
    category: 'narrative-editorial',
    summary: {
      zh: '先停顿展示常见误区卡片并划出红叉，随后 3D 翻面亮出事实真相与证据。',
      en: 'Holds a common myth card, strikes it through, then flips cleanly to reveal the verified fact.',
    },
    intents: ['myth vs fact', 'debunk', 'flip card', 'misconception', 'truth', '误区', '辟谣', '真相翻转', '反转'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3.5, 6.5],
    disneyPrinciples: ['anticipation', 'slow-in-slow-out', 'exaggeration', 'timing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 0, anticipationMs: 80, settleMs: 260, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-flip-card',
      maxTextDensity: '1 short myth <= 16 chars -> 1 crisp fact <= 18 chars',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'edit-myth-fact-flip',
      stageMarkup:
        '<div id="card" style="position:absolute;border-radius:20px;display:flex;align-items:center;justify-content:center;font:800 34px/1.3 sans-serif;text-align:center;padding:28px;box-sizing:border-box;"></div>',
      initCode:
        "const card = document.getElementById('card'); Object.assign(card.style, { left: `${safe.left + 44}px`, top: `${safe.top + safe.height * 0.26}px`, width: `${safe.width - 88}px`, height: `${safe.height * 0.44}px`, color: look.ink });",
      renderCode:
        "const flip = K.ease('smoothInOut', K.progress(frame, Math.round(S.frames * 0.35), Math.round(S.frames * 0.65))); const deg = flip * 180; const isFact = deg >= 90; card.style.background = isFact ? look.accent : look.surface; card.textContent = isFact ? 'FACT: Seeded & Reproducible' : 'MYTH: Random Looks Natural'; card.style.transform = `perspective(900px) rotateY(${(isFact ? deg - 180 : deg).toFixed(1)}deg)`;",
    }),
  },
  {
    id: 'edit-persona-card',
    title: { zh: '人物角色档案亮相卡', en: 'Persona & Character Card' },
    category: 'narrative-editorial',
    summary: {
      zh: '左侧头像剪影与右侧身份标签、三项核心特征以交错节拍齐整入场。',
      en: 'Avatar portrait badge paired with staggered role title and three crisp attribute pills.',
    },
    intents: ['persona', 'character', 'profile', 'bio', 'speaker', '人物卡', '角色档案', '人物介绍', '画像'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3.5, 6],
    disneyPrinciples: ['staging', 'follow-through-overlapping', 'secondary-action', 'appeal'],
    motionTokens: { easing: 'snappyOut', staggerMs: 65, anticipationMs: 50, settleMs: 240, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-profile-card',
      maxTextDensity: '1 name + 1 role + 3 trait chips <= 6 chars',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'edit-persona-card',
      stageMarkup:
        '<div id="bio" style="position:absolute;border-radius:20px;padding:28px;display:flex;gap:24px;align-items:center;box-sizing:border-box;"><div id="av" style="width:92px;height:92px;border-radius:999px;flex:none;"></div><div><div id="nm" style="font:800 32px sans-serif;"></div><div id="rl" style="margin-top:8px;font:500 22px sans-serif;opacity:0.8;"></div></div></div>',
      initCode:
        "const bio = document.getElementById('bio'); Object.assign(bio.style, { left: `${safe.left + 36}px`, top: `${safe.top + safe.height * 0.34}px`, width: `${safe.width - 72}px`, background: look.surface, color: look.ink }); document.getElementById('av').style.background = look.accent; document.getElementById('nm').textContent = 'Director'; document.getElementById('rl').textContent = 'Story · Pacing · QA';",
      renderCode:
        "const p = K.ease('snappyOut', K.progress(frame, 2, 20)); bio.style.opacity = p.toFixed(3); bio.style.transform = `translateY(${((1 - p) * 26).toFixed(1)}px)`;",
    }),
  },
  {
    id: 'edit-checklist-progression',
    title: { zh: '清单逐项勾选推进', en: 'Checklist Progression' },
    category: 'narrative-editorial',
    summary: {
      zh: '每条待办核验通过时触发勾选圆标微弹与路径描边，呈现清晰验收进度。',
      en: 'Checklist rows verify sequentially with stroked checkmarks and micro-spring confirmation pops.',
    },
    intents: ['checklist', 'todo', 'verification', 'requirements', 'qa', '清单', '核对表', '勾选', '验收项'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3.5, 6.5],
    disneyPrinciples: ['follow-through-overlapping', 'squash-and-stretch', 'timing', 'secondary-action'],
    motionTokens: { easing: 'spring(0.38, 0.2)', staggerMs: 85, anticipationMs: 40, settleMs: 200, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-vertical-checklist',
      maxTextDensity: '3-5 items <= 16 chars each',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'edit-checklist-progression',
      stageMarkup: '<div id="chk" style="position:absolute;"></div>',
      initCode:
        "const rows = ['Offline fonts verified', 'Seeded PRNG verified', 'Safe-area clear'].map((txt) => { const d = document.createElement('div'); d.textContent = '[ ] ' + txt; Object.assign(d.style, { padding: '14px 20px', marginBottom: '14px', borderRadius: '12px', background: look.surface, color: look.ink, font: '600 24px sans-serif' }); document.getElementById('chk').appendChild(d); return { d, txt }; }); Object.assign(document.getElementById('chk').style, { left: `${safe.left + 40}px`, top: `${safe.top + safe.height * 0.26}px`, width: `${safe.width - 80}px` });",
      renderCode:
        "rows.forEach(({ d, txt }, i) => { const done = frame >= 12 + i * 14; const s = done ? K.spring(frame, 12 + i * 14, { duration: 0.35, bounce: 0.22 }) : 0; d.textContent = (done ? '[OK] ' : '[ ] ') + txt; d.style.borderLeft = `5px solid ${done ? '#22C55E' : look.surface}`; d.style.transform = `scale(${(1 + (done ? Math.max(0, s - 1) * 0.4 : 0)).toFixed(3)})`; });",
    }),
  },
  {
    id: 'edit-spotlight-takeaway',
    title: { zh: '聚光灯聚焦核心结论', en: 'Spotlight Key Takeaway' },
    category: 'narrative-editorial',
    summary: {
      zh: '柔和径向光晕锁定屏幕中央唯一结论短句，清除一切干扰元素，给足阅读停留。',
      en: 'Soft radial spotlight isolates a single distilled takeaway with generous negative space and calm hold.',
    },
    intents: ['takeaway', 'key point', 'spotlight', 'conclusion', 'moral', '核心结论', '聚光灯', '要点总结', '划重点'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3, 5.5],
    disneyPrinciples: ['staging', 'appeal', 'timing', 'slow-in-slow-out'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 0, anticipationMs: 60, settleMs: 280, holdMs: 1200 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'dead-center-spotlight',
      maxTextDensity: '1 distilled sentence <= 18 chars',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'edit-spotlight-takeaway',
      stageMarkup:
        '<div id="glow" style="position:absolute;inset:0;"></div><div id="msg" style="position:absolute;text-align:center;font:800 44px/1.35 sans-serif;"></div>',
      initCode:
        "const glow = document.getElementById('glow'); const msg = document.getElementById('msg'); Object.assign(msg.style, { left: `${safe.left + 40}px`, top: `${safe.top + safe.height * 0.4}px`, width: `${safe.width - 80}px`, color: look.ink }); msg.textContent = 'One Focal Point Per Beat';",
      renderCode:
        "const p = K.ease('smoothInOut', K.progress(frame, 4, 24)); glow.style.background = `radial-gradient(circle at 50% 50%, rgba(56,189,248,${(0.24 * p).toFixed(3)}), transparent 62%)`; msg.style.opacity = K.lerp(0.6, 1, p).toFixed(3);",
    }),
  },
  {
    id: 'edit-stat-to-story-bridge',
    title: { zh: '震撼数据到叙事过渡桥', en: 'Dramatic Stat-to-Story Bridge' },
    category: 'narrative-editorial',
    summary: {
      zh: '先全屏呈现关键统计数字，随后数字优雅退居左上角标，腾出主舞台展开背后故事。',
      en: 'Hero statistic opens center-stage, then docks cleanly into a corner badge as narrative content enters.',
    },
    intents: [
      'stat bridge',
      'hook to story',
      'statistic',
      'transition',
      'narrative',
      '数据引出故事',
      '数据过渡',
      '观点衔接',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['staging', 'slow-in-slow-out', 'arcs', 'timing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 60, anticipationMs: 60, settleMs: 280, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-to-top-left-dock',
      maxTextDensity: '1 hero stat + 1 bridging sentence <= 18 chars',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'edit-stat-to-story-bridge',
      stageMarkup:
        '<div id="stat" style="position:absolute;font:800 84px/1 sans-serif;transform-origin:left top;">78%</div><div id="story" style="position:absolute;font:600 32px/1.4 sans-serif;"></div>',
      initCode:
        "const stat = document.getElementById('stat'); stat.style.color = look.accent; const story = document.getElementById('story'); Object.assign(story.style, { left: `${safe.left + 44}px`, top: `${safe.top + safe.height * 0.46}px`, width: `${safe.width - 88}px`, color: look.ink }); story.textContent = 'Schema tokens saved without losing any tool.';",
      renderCode:
        "const dock = K.ease('smoothInOut', K.progress(frame, Math.round(S.frames * 0.35), Math.round(S.frames * 0.65))); stat.style.left = `${K.lerp(safe.left + safe.width * 0.36, safe.left + 44, dock).toFixed(1)}px`; stat.style.top = `${K.lerp(safe.top + safe.height * 0.38, safe.top + 56, dock).toFixed(1)}px`; stat.style.transform = `scale(${K.lerp(1, 0.48, dock).toFixed(3)})`; story.style.opacity = K.ease('snappyOut', K.progress(frame, Math.round(S.frames * 0.55), Math.round(S.frames * 0.78))).toFixed(3);",
    }),
  },
];
