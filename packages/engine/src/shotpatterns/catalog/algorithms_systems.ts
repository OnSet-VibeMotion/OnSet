/**
 * Category 4: Algorithms, Systems & Architecture (10 deterministic shot patterns).
 * Clean-room OnSet HTML/SVG/Canvas/JS blueprints.
 */
import { buildDeterministicSnippet } from '../snippets';
import type { ShotPattern } from '../types';

export const ALGORITHMS_SYSTEMS_PATTERNS: readonly ShotPattern[] = [
  {
    id: 'sys-pipeline-conveyor',
    title: { zh: '流水线阶段传送带', en: 'Pipeline Stage Conveyor' },
    category: 'algorithms-systems',
    summary: {
      zh: '数据工件沿等速流水线依次穿过各处理工位，每过一站完成状态变换。',
      en: 'Work items glide across deterministic pipeline stations, transforming shape or badge at each stage.',
    },
    intents: ['pipeline', 'workflow', 'etl', 'ci cd', 'conveyor', 'stages', '流水线', '工作流', '传送带', '阶段处理'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7.5],
    disneyPrinciples: ['timing', 'follow-through-overlapping', 'solid-drawing', 'staging'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 75, anticipationMs: 50, settleMs: 220, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'horizontal-station-track',
      maxTextDensity: '3-5 stage boxes <= 8 chars each',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sys-pipeline-conveyor',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><line id="rail" stroke-width="3"/><g id="stations"></g><rect id="job" width="28" height="28" rx="6"/></svg>',
      initCode:
        "const y = safe.top + safe.height / 2; const x0 = safe.left + 60; const x1 = safe.right - 60; const rail = document.getElementById('rail'); rail.setAttribute('x1', x0); rail.setAttribute('y1', y); rail.setAttribute('x2', x1); rail.setAttribute('y2', y); rail.setAttribute('stroke', look.surface); const job = document.getElementById('job'); job.setAttribute('y', y - 14); job.setAttribute('fill', look.accent);",
      renderCode:
        "const x = K.lerp(x0, x1 - 28, t); job.setAttribute('x', x.toFixed(1)); job.setAttribute('rx', (6 + K.progress(t, 0.45, 0.55) * 8).toFixed(1));",
    }),
  },
  {
    id: 'sys-queue-stack-ops',
    title: { zh: '队列与栈入队出栈演进', en: 'Queue & Stack Push-Pop' },
    category: 'algorithms-systems',
    summary: {
      zh: '直观对比 FIFO 队列与 LIFO 栈的元素压入、排队推进与弹出顺序。',
      en: 'Visualizes deterministic push/pop or enqueue/dequeue operations with crisp slot shifts and spring settle.',
    },
    intents: ['queue', 'stack', 'fifo', 'lifo', 'buffer', 'data structure', '队列', '栈', '数据结构', '入队出栈'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [3.5, 6.5],
    disneyPrinciples: ['anticipation', 'squash-and-stretch', 'follow-through-overlapping', 'timing'],
    motionTokens: { easing: 'spring(0.42, 0.18)', staggerMs: 70, anticipationMs: 60, settleMs: 240, holdMs: 850 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-slot-container',
      maxTextDensity: '4-6 indexed blocks + IN / OUT labels',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sys-queue-stack-ops',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="slots"></g></svg>',
      initCode:
        "const g = document.getElementById('slots'); const items = [0, 1, 2, 3].map((i) => { const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); r.setAttribute('width', '88'); r.setAttribute('height', '48'); r.setAttribute('rx', '10'); r.setAttribute('fill', i === 3 ? (look.accent_2 || look.accent) : look.accent); g.appendChild(r); return r; });",
      renderCode:
        "const cx = safe.left + safe.width / 2 - 44; items.forEach((el, i) => { const s = K.spring(frame, i * 8, { duration: 0.42, bounce: 0.16 }); const pop = i === 3 ? K.ease('snappyOut', K.progress(frame, S.frames - 24, S.frames - 6)) : 0; const y = safe.bottom - 90 - i * 62 - pop * 120; el.setAttribute('x', cx.toFixed(1)); el.setAttribute('y', K.lerp(safe.top - 60, y, K.clamp(s, 0, 1.05)).toFixed(1)); el.setAttribute('opacity', (1 - pop).toFixed(2)); });",
    }),
  },
  {
    id: 'sys-tree-dag-traversal',
    title: { zh: '树与 DAG 节点遍历高亮', en: 'Tree & DAG Traversal' },
    category: 'algorithms-systems',
    summary: {
      zh: '按 BFS / DFS 或拓扑依赖序依次点亮节点与有向边，呈现算法搜索波前。',
      en: 'Highlights vertices and directed edges in deterministic BFS, DFS, or topological order.',
    },
    intents: ['tree', 'dag', 'graph', 'bfs', 'dfs', 'topological', 'traversal', '树遍历', '有向无环图', '图算法'],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [4.5, 8],
    disneyPrinciples: ['follow-through-overlapping', 'staging', 'timing', 'solid-drawing'],
    motionTokens: { easing: 'snappyOut', staggerMs: 80, anticipationMs: 40, settleMs: 220, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'balanced-graph-center',
      maxTextDensity: '5-8 short node IDs + current step badge',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sys-tree-dag-traversal',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="nodes"></g></svg>',
      initCode:
        "const coords = [[0.5,0.2],[0.3,0.48],[0.7,0.48],[0.2,0.78],[0.45,0.78],[0.75,0.78]]; const g = document.getElementById('nodes'); const circles = coords.map(([nx, ny]) => { const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('cx', String(safe.left + nx * safe.width)); c.setAttribute('cy', String(safe.top + ny * safe.height)); c.setAttribute('r', '22'); g.appendChild(c); return c; });",
      renderCode:
        "const active = Math.floor(t * coords.length); circles.forEach((c, i) => { const visited = i <= active; c.setAttribute('fill', visited ? look.accent : look.surface); c.setAttribute('r', i === active ? '26' : '20'); });",
    }),
  },
  {
    id: 'sys-state-machine',
    title: { zh: '有限状态机迁移图', en: 'State Machine Transition' },
    category: 'algorithms-systems',
    summary: {
      zh: '高亮当前活跃状态节点，触发事件标签亮起并沿有向弧切换至下一状态。',
      en: 'Active state badge triggers a labeled event arc and transitions cleanly into the next finite state.',
    },
    intents: ['state machine', 'fsm', 'lifecycle', 'transition', 'status', '状态机', '生命周期', '状态迁移'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['anticipation', 'arcs', 'staging', 'timing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 70, anticipationMs: 70, settleMs: 240, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'triangle-or-row-states',
      maxTextDensity: '3-4 state pills + 1 active event trigger label',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sys-state-machine',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="states"></g><circle id="token" r="10"/></svg>',
      initCode:
        "const xs = [0.2, 0.5, 0.8].map((u) => safe.left + u * safe.width); const cy = safe.top + safe.height / 2; const g = document.getElementById('states'); const boxes = xs.map((x) => { const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); r.setAttribute('x', x - 52); r.setAttribute('y', cy - 28); r.setAttribute('width', '104'); r.setAttribute('height', '56'); r.setAttribute('rx', '14'); g.appendChild(r); return r; }); const tok = document.getElementById('token'); tok.setAttribute('fill', look.accent_2 || look.ink);",
      renderCode:
        "const seg = t < 0.5 ? 0 : 1; const local = K.ease('smoothInOut', K.clamp(t * 2 - seg, 0, 1)); const x = K.lerp(xs[seg], xs[seg + 1], local); const y = cy - Math.sin(local * Math.PI) * 58; tok.setAttribute('cx', x.toFixed(1)); tok.setAttribute('cy', y.toFixed(1)); boxes.forEach((b, i) => b.setAttribute('fill', i === (local > 0.85 ? seg + 1 : seg) ? look.accent : look.surface));",
    }),
  },
  {
    id: 'sys-sequence-diagram',
    title: { zh: '客户端服务端时序交互', en: 'Client-Server Sequence Diagram' },
    category: 'algorithms-systems',
    summary: {
      zh: '三条生命线自上而下依次发出请求与响应箭头，呈现握手、鉴权或 RPC 往返。',
      en: 'Vertical lifelines animate chronological request/response arrows for handshakes, auth, or RPC calls.',
    },
    intents: [
      'sequence diagram',
      'rpc',
      'http',
      'api',
      'client server',
      'handshake',
      '时序图',
      '接口调用',
      '握手',
      '前后端',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4.5, 8],
    disneyPrinciples: ['timing', 'follow-through-overlapping', 'solid-drawing', 'staging'],
    motionTokens: { easing: 'snappyOut', staggerMs: 90, anticipationMs: 40, settleMs: 200, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'three-lifeline-columns',
      maxTextDensity: '3 actor headers + 4-5 concise arrow labels',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sys-sequence-diagram',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="lifelines"></g><g id="msgs"></g></svg>',
      initCode:
        "const cols = [0.2, 0.5, 0.8].map((u) => safe.left + u * safe.width); const lg = document.getElementById('lifelines'); cols.forEach((x) => { const l = document.createElementNS('http://www.w3.org/2000/svg', 'line'); l.setAttribute('x1', x); l.setAttribute('x2', x); l.setAttribute('y1', safe.top + 48); l.setAttribute('y2', safe.bottom - 48); l.setAttribute('stroke', look.surface); l.setAttribute('stroke-width', '2'); l.setAttribute('stroke-dasharray', '6 6'); lg.appendChild(l); }); const hops = [[0,1],[1,2],[2,1],[1,0]]; const mg = document.getElementById('msgs'); const arrows = hops.map(([a, b], i) => { const l = document.createElementNS('http://www.w3.org/2000/svg', 'line'); const y = safe.top + 100 + i * 68; l.setAttribute('x1', cols[a]); l.setAttribute('y1', y); l.setAttribute('y2', y); l.setAttribute('stroke', look.accent); l.setAttribute('stroke-width', '3'); mg.appendChild(l); return { l, x1: cols[a], x2: cols[b] }; });",
      renderCode:
        "arrows.forEach((a, i) => { const p = K.ease('snappyOut', K.progress(frame, i * 10, i * 10 + 16)); a.l.setAttribute('x2', K.lerp(a.x1, a.x2, p).toFixed(1)); a.l.setAttribute('opacity', p > 0.01 ? '1' : '0'); });",
    }),
  },
  {
    id: 'sys-layered-stack',
    title: { zh: '分层系统架构堆叠展开', en: 'Layered Architecture Stack' },
    category: 'algorithms-systems',
    summary: {
      zh: '以斜角或分层卡片自底向上展开内核、运行时、协议与界面层，并可单独抽出焦点层。',
      en: 'Stacked architecture slabs rise bottom-to-top and slide out the active spotlight layer.',
    },
    intents: [
      'architecture',
      'layered stack',
      'layers',
      'system design',
      'platform',
      '分层架构',
      '技术栈',
      '系统架构',
      '解耦',
    ],
    supportedRatios: ['16:9', '9:16', '1:1', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['solid-drawing', 'follow-through-overlapping', 'staging', 'appeal'],
    motionTokens: { easing: 'drawerOut', staggerMs: 80, anticipationMs: 60, settleMs: 280, holdMs: 1000 },
    layoutSpec: {
      safeZones: ['main_content', 'critical_text'],
      focalAnchor: 'center-vertical-stack',
      maxTextDensity: '4 layer slabs, title <= 12 chars + 1 short role tag',
    },
    renderTech: 'dom-svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sys-layered-stack',
      stageMarkup: '<div id="layers" style="position:absolute;"></div>',
      initCode:
        "const names = ['UI / Surface', 'CLI & MCP Ops', 'TypeScript Engine', 'Offline Runtime']; const host = document.getElementById('layers'); Object.assign(host.style, { left: `${safe.left + 44}px`, top: `${safe.top + 70}px`, width: `${safe.width - 88}px` }); const slabs = names.map((nm, i) => { const d = document.createElement('div'); d.textContent = nm; Object.assign(d.style, { padding: '18px 24px', marginBottom: '16px', borderRadius: '14px', background: i === 2 ? look.accent : look.surface, color: look.ink, font: '700 24px sans-serif' }); host.appendChild(d); return d; });",
      renderCode:
        "slabs.forEach((el, i) => { const idx = slabs.length - 1 - i; const p = idx === 0 ? 1 : K.ease('drawerOut', K.progress(clamped, idx * 6, idx * 6 + 18)); el.style.opacity = p.toFixed(3); el.style.transform = `translateY(${((1 - p) * 34).toFixed(1)}px)`; });",
    }),
  },
  {
    id: 'sys-cache-hit-miss',
    title: { zh: '缓存命中与穿透分叉路径', en: 'Cache Hit-Miss Path' },
    category: 'algorithms-systems',
    summary: {
      zh: '同一查询分叉对比快路径缓存直出与慢路径回源数据库，量化延迟差距。',
      en: 'Forked flow contrasting fast short-circuit cache hits against deeper origin-DB fallback trips.',
    },
    intents: [
      'cache',
      'hit miss',
      'latency',
      'cdn',
      'kv cache',
      'database',
      '缓存命中',
      '缓存穿透',
      '延迟优化',
      '回源',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['timing', 'arcs', 'staging', 'exaggeration'],
    motionTokens: { easing: 'snappyOut', staggerMs: 70, anticipationMs: 60, settleMs: 220, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'left-fork-comparison',
      maxTextDensity: '3 nodes (App / Cache / DB) + 2 latency pills (2ms vs 90ms)',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sys-cache-hit-miss',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><circle id="hit" r="12"/><circle id="miss" r="12"/></svg>',
      initCode:
        "const x0 = safe.left + 60; const xMid = safe.left + safe.width * 0.5; const xEnd = safe.right - 60; const yTop = safe.top + safe.height * 0.36; const yBot = safe.top + safe.height * 0.68; const hit = document.getElementById('hit'); hit.setAttribute('fill', '#22C55E'); const miss = document.getElementById('miss'); miss.setAttribute('fill', look.accent_2 || '#F59E0B');",
      renderCode:
        "const hT = K.ease('snappyOut', K.progress(frame, 4, 24)); const hx = hT < 0.5 ? K.lerp(x0, xMid, hT * 2) : K.lerp(xMid, x0, (hT - 0.5) * 2); hit.setAttribute('cx', hx.toFixed(1)); hit.setAttribute('cy', yTop.toFixed(1)); const mT = K.ease('smoothInOut', K.progress(frame, 4, Math.max(30, S.frames - 10))); const mx = mT < 0.5 ? K.lerp(x0, xEnd, mT * 2) : K.lerp(xEnd, x0, (mT - 0.5) * 2); miss.setAttribute('cx', mx.toFixed(1)); miss.setAttribute('cy', yBot.toFixed(1));",
    }),
  },
  {
    id: 'sys-consensus-ring',
    title: { zh: '分布式一致性环形心跳', en: 'Distributed Consensus Ring' },
    category: 'algorithms-systems',
    summary: {
      zh: '多节点环形集群中主节点广播心跳与日志提案，达到多数派法定票数即提交。',
      en: 'Cluster nodes in a ring broadcast Raft/quorum heartbeats and commit once majority votes lock in.',
    },
    intents: ['distributed', 'consensus', 'raft', 'quorum', 'cluster', 'heartbeat', '分布式', '一致性', '集群', '共识'],
    supportedRatios: ['16:9', '1:1', '3:4'],
    recommendedDurationSec: [4.5, 8],
    disneyPrinciples: ['arcs', 'follow-through-overlapping', 'timing', 'solid-drawing'],
    motionTokens: { easing: 'smoothInOut', staggerMs: 65, anticipationMs: 60, settleMs: 240, holdMs: 950 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-node-ring',
      maxTextDensity: '5 node badges + 1 quorum counter (3/5)',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sys-consensus-ring',
      stageMarkup:
        '<svg id="stage" width="100%" height="100%"><circle id="wave" fill="none" stroke-width="3"/><g id="peers"></g></svg>',
      initCode:
        "const cx = safe.left + safe.width / 2; const cy = safe.top + safe.height / 2; const R = Math.min(safe.width, safe.height) * 0.3; const g = document.getElementById('peers'); const peers = Array.from({ length: 5 }, (_, i) => { const a = (i / 5) * Math.PI * 2 - Math.PI / 2; const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('cx', (cx + Math.cos(a) * R).toFixed(1)); c.setAttribute('cy', (cy + Math.sin(a) * R).toFixed(1)); c.setAttribute('r', i === 0 ? '24' : '18'); g.appendChild(c); return c; }); const wave = document.getElementById('wave'); wave.setAttribute('cx', cx); wave.setAttribute('cy', cy - R); wave.setAttribute('stroke', look.accent);",
      renderCode:
        "const p = K.ease('quadOut', (t * 2) % 1); wave.setAttribute('r', (p * R * 1.9).toFixed(1)); wave.setAttribute('opacity', (1 - p).toFixed(2)); peers.forEach((c, i) => { const ack = i === 0 || t > 0.25 + i * 0.12; c.setAttribute('fill', ack ? look.accent : look.surface); });",
    }),
  },
  {
    id: 'sys-memory-buffer-layout',
    title: { zh: '内存页与环形缓冲区布局', en: 'Memory & Ring-Buffer Layout' },
    category: 'algorithms-systems',
    summary: {
      zh: '将连续内存槽位与读写双指针清晰可视化，展示零拷贝复用或内存碎片整理。',
      en: 'Contiguous memory cells with read/write pointers showing zero-copy ring buffering or compaction.',
    },
    intents: ['memory', 'ring buffer', 'zero copy', 'allocator', 'bytes', '内存布局', '环形缓冲区', '指针', '零拷贝'],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [4, 7],
    disneyPrinciples: ['timing', 'solid-drawing', 'staging', 'secondary-action'],
    motionTokens: { easing: 'snappyOut', staggerMs: 45, anticipationMs: 40, settleMs: 200, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-cell-strip',
      maxTextDensity: '8-12 memory cells + R/W pointer tags',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sys-memory-buffer-layout',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="cells"></g></svg>',
      initCode:
        "const N = 8; const cw = (safe.width - 80) / N; const cy = safe.top + safe.height * 0.45; const g = document.getElementById('cells'); const cells = Array.from({ length: N }, (_, i) => { const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); r.setAttribute('x', (safe.left + 40 + i * cw + 3).toFixed(1)); r.setAttribute('y', cy.toFixed(1)); r.setAttribute('width', (cw - 6).toFixed(1)); r.setAttribute('height', '64'); r.setAttribute('rx', '8'); r.setAttribute('stroke', look.ink); r.setAttribute('stroke-width', '1.5'); g.appendChild(r); return r; });",
      renderCode:
        "const head = Math.floor(t * (N + 2)) % N; const tail = (head + 3) % N; cells.forEach((c, i) => { const filled = tail > head ? i >= head && i < tail : i >= head || i < tail; c.setAttribute('fill', filled ? look.accent : look.surface); });",
    }),
  },
  {
    id: 'sys-binary-search-partition',
    title: { zh: '二分查找区间折半收束', en: 'Binary Search Partition' },
    category: 'algorithms-systems',
    summary: {
      zh: '左右边界指针每次精准丢弃一半无效区间，中点高亮锁定目标元素。',
      en: 'Left/right search bounds halve the sorted array deterministically until midpoint locks the target.',
    },
    intents: [
      'binary search',
      'algorithm',
      'divide and conquer',
      'log n',
      'sorted array',
      '二分查找',
      '折半',
      '算法可视化',
      '分治',
    ],
    supportedRatios: ['16:9', '9:16', '3:4'],
    recommendedDurationSec: [3.5, 6.5],
    disneyPrinciples: ['staging', 'timing', 'exaggeration', 'follow-through-overlapping'],
    motionTokens: { easing: 'snappyOut', staggerMs: 40, anticipationMs: 60, settleMs: 220, holdMs: 900 },
    layoutSpec: {
      safeZones: ['main_content'],
      focalAnchor: 'center-array-strip',
      maxTextDensity: '8-10 sorted cells + L/M/R markers',
    },
    renderTech: 'svg',
    scaffoldSnippet: buildDeterministicSnippet({
      patternId: 'sys-binary-search-partition',
      stageMarkup: '<svg id="stage" width="100%" height="100%"><g id="arr"></g></svg>',
      initCode:
        "const N = 9; const target = 6; const ranges = [[0, 8, 4], [5, 8, 6], [6, 6, 6]]; const cw = (safe.width - 80) / N; const g = document.getElementById('arr'); const boxes = Array.from({ length: N }, (_, i) => { const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); r.setAttribute('x', (safe.left + 40 + i * cw + 4).toFixed(1)); r.setAttribute('y', (safe.top + safe.height * 0.44).toFixed(1)); r.setAttribute('width', (cw - 8).toFixed(1)); r.setAttribute('height', '68'); r.setAttribute('rx', '8'); g.appendChild(r); return r; });",
      renderCode:
        "const step = Math.min(ranges.length - 1, Math.floor(t * ranges.length)); const [lo, hi, mid] = ranges[step]; boxes.forEach((b, i) => { const inRange = i >= lo && i <= hi; b.setAttribute('opacity', inRange ? '1' : '0.22'); b.setAttribute('fill', i === mid ? (i === target ? '#22C55E' : (look.accent_2 || look.accent)) : look.accent); });",
    }),
  },
];
