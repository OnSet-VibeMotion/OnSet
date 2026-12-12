/**
 * Category 1: AI & Agent Workflows (9 deterministic shot patterns).
 * Clean-room OnSet HTML/SVG/Canvas/JS blueprints.
 */
import { buildDeterministicSnippet } from '../snippets';
import type { ShotPattern } from '../types';

export const AI_AGENT_PATTERNS: readonly ShotPattern[] = [
  {
    id: 'ai-tool-call-loop',
    title: { zh: 'AI 工具调用循环', en: 'Agent Tool-Call Loop' },
    category: 'ai-agents',
    summary: {
      zh: '展示模型规划、发出工具调用、接收结果并迭代收敛的环形闭环。',
      en: 'Circular loop illustrating LLM plan, tool invocation, observation return, and answer convergence.',
    },
    intents: [
      'tool call',
      'agent loop',
      'function calling',
      'react',
      'mcp',
      '工具调用',
      '智能体循环',
      '闭环',
      '函数调用',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [4, 8],
    disneyPrinciples: ['arcs', 'anticipation', 'follow-through-overlapping', 'timing'],
    motionTokens: { easing: 'snappyOut', staggerMs: 65, anticipationMs: 80, settleMs: 240, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-ring',
      maxTextDensity: '4 node labels <= 8 chars + 1 active payload tag',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ai-tool-call-loop',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%" aria-label="tool-call-loop"><circle id="ring" fill="none" stroke-width="3"/><g id="pulseWrap"><circle id="pulse" cx="0" cy="0" r="10"/></g></svg>',
      motionImport: "import { squashStretch } from './game-feel.js';",
      initCode:
        "const ring = document.getElementById('ring'); const pulseWrap = document.getElementById('pulseWrap'); const pulse = document.getElementById('pulse'); const cx = safe.left + safe.width / 2; const cy = safe.top + safe.height / 2; const r = Math.min(safe.width, safe.height) * 0.28; ring.setAttribute('cx', cx); ring.setAttribute('cy', cy); ring.setAttribute('r', r); ring.setAttribute('stroke', look.accent);",
      renderCode:
        "const phase = K.ease('smoothInOut', (t * 2) % 1); const angle = phase * Math.PI * 2 - Math.PI / 2; pulseWrap.setAttribute('transform', `translate(${(cx + Math.cos(angle) * r).toFixed(2)}, ${(cy + Math.sin(angle) * r).toFixed(2)})`); const sq = squashStretch(320 * Math.sin(phase * Math.PI), { maxStretch: 1.12 }); pulse.setAttribute('fill', look.accent_2 || look.accent); pulse.setAttribute('transform', `scale(${sq.sx.toFixed(3)}, ${sq.sy.toFixed(3)})`);",
    }),
  },
  {
    id: 'ai-multi-agent-routing',
    title: { zh: '多智能体路由分发', en: 'Multi-Agent Routing Hub' },
    category: 'ai-agents',
    summary: {
      zh: '主控路由节点按任务意图将请求沿弧线分发给多个专家智能体并汇总结果。',
      en: 'Coordinator hub dispatching intents along Bezier arcs to specialized worker agents and merging outputs.',
    },
    intents: ['multi-agent', 'router', 'orchestrator', 'swarm', 'dispatch', '多智能体', '路由', '分发', '编排', '协作'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['arcs', 'staging', 'follow-through-overlapping', 'secondary-action'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 75, anticipationMs: 70, settleMs: 260, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'left-to-right-fan',
      maxTextDensity: '1 router badge + 3-4 specialist cards <= 10 chars each',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ai-multi-agent-routing',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="routes"></g><g id="packets"></g></svg>',
      motionImport: "import { spring2D } from './game-feel.js';",
      initCode:
        "const routes = [0.22, 0.5, 0.78].map((vy) => ({ x0: safe.left + safe.width * 0.18, y0: safe.top + safe.height * 0.5, x1: safe.left + safe.width * 0.82, y1: safe.top + safe.height * vy })); const g = document.getElementById('packets'); const dots = routes.map(() => { const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('r', '9'); c.setAttribute('fill', look.accent); g.appendChild(c); return c; });",
      renderCode:
        "routes.forEach((rt, i) => { const p = spring2D(frame, i * 4, [rt.x0, rt.y0], [rt.x1, rt.y1], { duration: 0.65, bounce: 0.14 }); const lift = Math.sin(K.progress(frame, i * 4, i * 4 + 20) * Math.PI) * -36; dots[i].setAttribute('cx', p.x.toFixed(1)); dots[i].setAttribute('cy', (p.y + lift).toFixed(1)); });",
    }),
  },
  {
    id: 'ai-token-streaming',
    title: { zh: '流式 Token 生成吐字', en: 'Token Streaming Typewriter' },
    category: 'ai-agents',
    summary: {
      zh: '以离散 Token 块与光标脉冲确定性逐词呈现模型生成过程与吞吐速率。',
      en: 'Deterministic chunk-by-chunk token stream with crisp block reveals and steady cursor cadence.',
    },
    intents: ['token', 'streaming', 'llm output', 'typewriter', 'generation', '流式输出', '吐字', '生成', '打字机'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3, 6],
    disneyPrinciples: ['timing', 'staging', 'secondary-action'],
    motionTokens: { easing: 'snappyOut', staggerMs: 45, anticipationMs: 0, settleMs: 160, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-terminal',
      maxTextDensity: '3-5 lines <= 22 chars per line + tok/s meter',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ai-token-streaming',
      stageMarkup:
        '<div id="box" style="position:absolute;padding:24px;border-radius:16px;font:600 28px/1.5 sans-serif;"></div>',
      initCode:
        "const tokens = ['Plan', ' -> ', 'Search', ' -> ', 'Verify', ' -> ', 'Ship']; const box = document.getElementById('box'); Object.assign(box.style, { left: `${safe.left + 32}px`, top: `${safe.top + 80}px`, width: `${safe.width - 64}px`, background: look.surface, color: look.ink });",
      renderCode:
        "const count = Math.min(tokens.length, Math.floor(K.ease('quadOut', t) * (tokens.length + 0.99))); const blink = (frame % 16) < 8 ? '|' : ' '; box.textContent = tokens.slice(0, count).join('') + (count < tokens.length ? blink : '');",
    }),
  },
  {
    id: 'ai-rag-retrieval-flow',
    title: { zh: 'RAG 向量检索增强链路', en: 'RAG Retrieval Flow' },
    category: 'ai-agents',
    summary: {
      zh: '展示提问向量化、知识切片召回打分、重排注入上下文与最终回答的四段链路。',
      en: 'Four-stage RAG flow: query embedding, vector chunk recall, rerank highlight, and grounded answer.',
    },
    intents: [
      'rag',
      'retrieval',
      'embedding',
      'vector search',
      'knowledge base',
      '检索增强',
      '向量检索',
      '知识库',
      '召回',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [5, 9],
    disneyPrinciples: ['staging', 'follow-through-overlapping', 'slow-in-slow-out', 'solid-drawing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 80, anticipationMs: 60, settleMs: 260, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'four-column-flow',
      maxTextDensity: '4 stage titles + 3 retrieved chunk snippets <= 12 chars',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ai-rag-retrieval-flow',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="chunks"></g></svg>',
      initCode:
        "const g = document.getElementById('chunks'); const scores = [0.94, 0.87, 0.42, 0.91]; const rects = scores.map((_, i) => { const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); r.setAttribute('x', String(safe.left + 40)); r.setAttribute('y', String(safe.top + 80 + i * 74)); r.setAttribute('height', '48'); r.setAttribute('rx', '10'); g.appendChild(r); return r; });",
      renderCode:
        "scores.forEach((sc, i) => { const p = i === 0 ? 1 : K.ease('snappyOut', K.progress(clamped, i * 4, i * 4 + 18)); const hit = sc > 0.8; rects[i].setAttribute('width', ((safe.width - 120) * sc * p).toFixed(1)); rects[i].setAttribute('fill', hit ? look.accent : look.surface); rects[i].setAttribute('opacity', hit ? '1' : '0.45'); });",
    }),
  },
  {
    id: 'ai-context-window-gauge',
    title: { zh: '上下文窗口占用仪表', en: 'Context Window Gauge' },
    category: 'ai-agents',
    summary: {
      zh: '用分段计量条直观对比系统提示、工具定义、历史对话与压缩释放后的上下文余量。',
      en: 'Segmented capacity bar contrasting system prompt, tool schemas, history, and compacted headroom.',
    },
    intents: [
      'context window',
      'token budget',
      'compaction',
      'kv cache',
      'memory limit',
      '上下文窗口',
      'token预算',
      '压缩',
      '缓存',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['squash-and-stretch', 'timing', 'exaggeration', 'staging'],
    motionTokens: { easing: 'drawerOut', staggerMs: 60, anticipationMs: 80, settleMs: 240, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-meter',
      maxTextDensity: '1 headline stat + 4 segment legend tags',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ai-context-window-gauge',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><rect id="track" rx="14"/><rect id="used" rx="14"/></svg>',
      initCode:
        "const track = document.getElementById('track'); const used = document.getElementById('used'); const w = safe.width - 80; const x = safe.left + 40; const y = safe.top + safe.height * 0.48; track.setAttribute('x', x); track.setAttribute('y', y); track.setAttribute('width', w); track.setAttribute('height', '44'); track.setAttribute('fill', look.surface); used.setAttribute('x', x); used.setAttribute('y', y); used.setAttribute('height', '44');",
      renderCode:
        "const fill = t < 0.55 ? K.lerp(0.2, 0.92, K.ease('quadOut', t / 0.55)) : K.lerp(0.92, 0.34, K.ease('snappyOut', (t - 0.55) / 0.45)); used.setAttribute('width', (w * fill).toFixed(1)); used.setAttribute('fill', fill > 0.8 ? (look.accent_2 || '#F59E0B') : look.accent);",
    }),
  },
  {
    id: 'ai-prompt-diff-transform',
    title: { zh: '提示词到代码差异变换', en: 'Prompt-to-Diff Transform' },
    category: 'ai-agents',
    summary: {
      zh: '上部呈现自然语言指令，下部同步展开红删绿增的代码补丁差异与通过标记。',
      en: 'Natural-language instruction card triggering deterministic red/green code patch diff lines.',
    },
    intents: [
      'prompt to code',
      'coding agent',
      'diff',
      'patch',
      'refactor',
      '提示词生成代码',
      '补丁',
      '重构',
      '代码修改',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['anticipation', 'slow-in-slow-out', 'follow-through-overlapping'],
    motionTokens: { easing: 'snappyOut', staggerMs: 55, anticipationMs: 70, settleMs: 220, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'vertical-two-pane',
      maxTextDensity: '1 short prompt <= 20 chars + 5 diff lines',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ai-prompt-diff-transform',
      stageMarkup:
        '<div id="panel" style="position:absolute;font:500 22px/1.6 monospace;"><div id="promptBar" style="padding:10px 16px;border-radius:10px;margin-bottom:14px;font:700 22px sans-serif;">Prompt: Memoize slowCalc</div></div>',
      initCode:
        "const lines = ['- const v = slowCalc(x);', '+ const v = cachedCalc(x);', '+ assertDeterministic(v);']; const panel = document.getElementById('panel'); Object.assign(panel.style, { left: `${safe.left + 32}px`, top: `${safe.top + 88}px`, width: `${safe.width - 64}px` }); Object.assign(document.getElementById('promptBar').style, { background: look.surface, color: look.ink, borderLeft: `4px solid ${look.accent}` }); const rows = lines.map((txt) => { const d = document.createElement('div'); d.textContent = txt; d.style.padding = '8px 14px'; d.style.borderRadius = '8px'; d.style.marginBottom = '8px'; d.style.background = txt.startsWith('+') ? 'rgba(34,197,94,0.2)' : 'rgba(239,68,68,0.2)'; d.style.color = look.ink; panel.appendChild(d); return d; });",
      renderCode:
        "rows.forEach((row, i) => { const p = i === 0 ? 1 : K.ease('snappyOut', K.progress(clamped, 4 + i * 5, 20 + i * 5)); row.style.opacity = p.toFixed(3); row.style.transform = `translateX(${((1 - p) * 28).toFixed(1)}px)`; });",
    }),
  },
  {
    id: 'ai-reasoning-tree',
    title: { zh: '思维链与推理分支树', en: 'Reasoning Tree Explorer' },
    category: 'ai-agents',
    summary: {
      zh: '展开多条假设分支、剪枝低分路径并高亮最终收敛的正确推理链。',
      en: 'Tree-of-thought expansion showing candidate branches, pruned dead ends, and winning path highlight.',
    },
    intents: [
      'reasoning',
      'chain of thought',
      'tree of thought',
      'pruning',
      'mcts',
      '思维链',
      '推理树',
      '剪枝',
      '决策树',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [5, 8],
    disneyPrinciples: ['staging', 'follow-through-overlapping', 'appeal', 'solid-drawing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 70, anticipationMs: 60, settleMs: 260, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'top-down-tree',
      maxTextDensity: '1 root + 6-7 branch nodes <= 8 chars each',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ai-reasoning-tree',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="edges"></g><g id="nodes"></g></svg>',
      initCode:
        "const nodes = [{ x: 0.5, y: 0.18, win: true }, { x: 0.28, y: 0.52, win: false }, { x: 0.72, y: 0.52, win: true }, { x: 0.72, y: 0.84, win: true }]; const g = document.getElementById('nodes'); const els = nodes.map((n) => { const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('cx', String(safe.left + safe.width * n.x)); c.setAttribute('cy', String(safe.top + safe.height * n.y)); c.setAttribute('r', '18'); g.appendChild(c); return c; });",
      renderCode:
        "nodes.forEach((n, i) => { const grow = i === 0 ? 1 : K.ease('snappyOut', K.progress(clamped, i * 6, i * 6 + 16)); const prune = !n.win ? K.lerp(1, 0.25, K.progress(clamped, 30, 48)) : 1; els[i].setAttribute('r', (18 * grow).toFixed(1)); els[i].setAttribute('fill', n.win ? look.accent : look.surface); els[i].setAttribute('opacity', prune.toFixed(2)); });",
    }),
  },
  {
    id: 'ai-guardrail-gate',
    title: { zh: '安全护栏过滤闸门', en: 'Guardrail Policy Gate' },
    category: 'ai-agents',
    summary: {
      zh: '演示输入输出请求经过规则闸门：合规信号绿灯放行、风险载荷拦截偏转。',
      en: 'Policy checkpoint inspecting payloads: safe packets pass straight through while blocked items deflect.',
    },
    intents: [
      'guardrail',
      'safety',
      'policy gate',
      'filter',
      'sandbox',
      'permission',
      '安全护栏',
      '拦截',
      '沙箱',
      '权限过滤',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['anticipation', 'squash-and-stretch', 'arcs', 'exaggeration'],
    motionTokens: { easing: 'snappyOut', staggerMs: 80, anticipationMs: 80, settleMs: 220, holdMs: 850 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-vertical-gate',
      maxTextDensity: '1 gate title + 2 status labels (PASS / BLOCK)',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ai-guardrail-gate',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><rect id="gate" width="14" rx="7"/><circle id="bad" r="14"/><circle id="ok" r="14"/></svg>',
      initCode:
        "const gx = safe.left + safe.width * 0.5; const gy = safe.top + safe.height * 0.5; const gate = document.getElementById('gate'); gate.setAttribute('x', gx - 7); gate.setAttribute('y', safe.top + safe.height * 0.2); gate.setAttribute('height', safe.height * 0.6); gate.setAttribute('fill', look.accent);",
      renderCode:
        "const badT = K.progress(frame, 0, Math.round(S.frames * 0.55)); const bx = badT < 0.5 ? K.lerp(safe.left + 40, gx - 24, K.ease('quadIn', badT * 2)) : K.lerp(gx - 24, safe.left + 90, K.ease('quadOut', (badT - 0.5) * 2)); const by = gy + (badT >= 0.5 ? Math.sin((badT - 0.5) * Math.PI) * 110 : 0); const bad = document.getElementById('bad'); bad.setAttribute('cx', bx.toFixed(1)); bad.setAttribute('cy', by.toFixed(1)); bad.setAttribute('fill', '#EF4444'); const ok = document.getElementById('ok'); ok.setAttribute('cx', K.lerp(safe.left + 40, safe.right - 40, K.ease('smoothInOut', K.progress(frame, Math.round(S.frames * 0.35), S.frames - 4))).toFixed(1)); ok.setAttribute('cy', (gy - 48).toFixed(1)); ok.setAttribute('fill', '#22C55E');",
    }),
  },
  {
    id: 'ai-memory-consolidation',
    title: { zh: '短期到长期记忆沉淀', en: 'Memory Consolidation Funnel' },
    category: 'ai-agents',
    summary: {
      zh: '将散落的会话碎片按权重筛选聚合，蒸馏为结构化的长期偏好与经验卡片。',
      en: 'Scattered episodic fragments converge and distill into durable structured long-term memory cards.',
    },
    intents: [
      'memory',
      'consolidation',
      'distill',
      'experience',
      'knowledge',
      '长期记忆',
      '记忆沉淀',
      '经验提炼',
      '蒸馏',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['arcs', 'follow-through-overlapping', 'staging', 'appeal'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 65, anticipationMs: 60, settleMs: 280, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'top-scatter-to-bottom-card',
      maxTextDensity: '5 fragment chips -> 1 distilled rule <= 18 chars',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'ai-memory-consolidation',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="chips"></g><rect id="vault" rx="14"/></svg>',
      motionImport: "import { poissonDisc } from './proc-layout.js';",
      initCode:
        "const pts = poissonDisc({ rect: { left: safe.left + 24, top: safe.top + 30, width: safe.width - 48, height: safe.height * 0.45 }, minDist: 90, maxPoints: 6, seed: 42 }); const g = document.getElementById('chips'); const dots = pts.map(() => { const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('r', '10'); c.setAttribute('fill', look.accent); g.appendChild(c); return c; }); const vx = safe.left + safe.width / 2; const vy = safe.top + safe.height * 0.78;",
      renderCode:
        "pts.forEach((pt, i) => { const p = K.ease('smoothInOut', K.progress(frame, i * 3, S.frames * 0.65)); dots[i].setAttribute('cx', K.lerp(pt.x, vx, p).toFixed(1)); dots[i].setAttribute('cy', K.lerp(pt.y, vy, p).toFixed(1)); dots[i].setAttribute('opacity', (1 - p * 0.7).toFixed(2)); });",
    }),
  },
];
