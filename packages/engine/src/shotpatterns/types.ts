/**
 * OnSet Deterministic Shot Pattern Catalog & Disney 12 Principles type definitions.
 *
 * Clean-room TypeScript data model for OnSet's offline HTML/Canvas/SVG/Three.js
 * + SceneKit / motion-kit rendering pipeline.
 * Shot-catalog taxonomy & quantitative motion-rule workflow inspired by the MIT-licensed
 * `vibe-motion/remotion-code-motion-explainer` and `vibe-motion/remotion-starter` projects.
 */

/** Supported canvas aspect ratios for deterministic shot patterns. */
export type ShotAspectRatio = '16:9' | '9:16' | '1:1' | '3:4';

/** Narrative & visual domain categories organizing the shot pattern catalog. */
export type ShotPatternCategoryId =
  | 'ai-agents'
  | 'ui-product'
  | 'data-finance'
  | 'algorithms-systems'
  | 'science-math'
  | 'narrative-editorial'
  | 'storytelling-transitions';

/** Bilingual label pair (Chinese + English). */
export interface BilingualText {
  readonly zh: string;
  readonly en: string;
}

/** Category metadata returned by category listing APIs and CLI commands. */
export interface ShotPatternCategorySpec {
  readonly id: ShotPatternCategoryId;
  readonly title: BilingualText;
  readonly description: BilingualText;
}

/** Category metadata with computed pattern count. */
export interface ShotPatternCategorySummary extends ShotPatternCategorySpec {
  readonly count: number;
}

/** Canonical slugs for the 12 Disney Animation Principles. */
export type DisneyPrincipleId =
  | 'squash-and-stretch'
  | 'anticipation'
  | 'staging'
  | 'straight-ahead-pose-to-pose'
  | 'follow-through-overlapping'
  | 'slow-in-slow-out'
  | 'arcs'
  | 'secondary-action'
  | 'timing'
  | 'exaggeration'
  | 'solid-drawing'
  | 'appeal';

/** Quantitative engineering specification for one Disney Animation Principle in OnSet. */
export interface DisneyPrincipleRule {
  readonly id: DisneyPrincipleId;
  readonly number: number;
  readonly title: BilingualText;
  readonly summary: BilingualText;
  readonly quantitativeRules: readonly string[];
  readonly onsetImplementation: string;
  readonly motionKitApis: readonly string[];
  readonly antiPatterns: readonly string[];
}

/** Quantitative motion-timing tokens for a shot pattern. */
export interface ShotMotionTokens {
  /** Curated easing / spring curve name (e.g. 'snappyOut', 'smoothInOut', 'spring(0.45, 0.18)'). */
  readonly easing: string;
  /** Stagger interval in milliseconds for secondary/list items. */
  readonly staggerMs: number;
  /** Counter-move anticipation window in milliseconds (0 when immediate). */
  readonly anticipationMs: number;
  /** Settle / damping duration in milliseconds after primary impact or reveal. */
  readonly settleMs: number;
  /** Recommended minimum reading hold window in milliseconds (optional, defaults >= 800ms). */
  readonly holdMs?: number;
}

/** Safe-area & editorial density layout specification. */
export interface ShotLayoutSpec {
  /** OnSet `frame.md` safe-area keys consumed via `SceneKit.safeRect(...)`. */
  readonly safeZones: readonly string[];
  /** Primary focal anchor within `main_content`. */
  readonly focalAnchor: string;
  /** Editorial copy budget to prevent text clutter and readability failures. */
  readonly maxTextDensity: string;
}

/** Primary rendering layer technology used by the pattern's offline scaffold. */
export type ShotRenderTech = 'svg' | 'canvas2d' | 'dom-svg' | 'threejs';

/** One deterministic, intent-searchable shot pattern entry. */
export interface ShotPattern {
  readonly id: string;
  readonly title: BilingualText;
  readonly category: ShotPatternCategoryId;
  readonly summary: BilingualText;
  /** Bilingual searchable intent keywords and scenario tags. */
  readonly intents: readonly string[];
  readonly supportedRatios: readonly ShotAspectRatio[];
  /** Recommended duration range [minSec, maxSec]. */
  readonly recommendedDurationSec: readonly [number, number];
  readonly disneyPrinciples: readonly DisneyPrincipleId[];
  readonly motionTokens: ShotMotionTokens;
  readonly layoutSpec: ShotLayoutSpec;
  readonly renderTech: ShotRenderTech;
  /** Concise deterministic offline HTML/Canvas/SVG/JS blueprint for OnSet. */
  readonly scaffoldSnippet: string;
}

/** Options accepted by `searchShotPatterns`. */
export interface ShotPatternSearchOptions {
  category?: string;
  ratio?: string;
  limit?: number;
}

/** Single ranked result returned by `searchShotPatterns`. */
export interface ShotPatternSearchHit {
  readonly pattern: ShotPattern;
  readonly score: number;
  readonly matchedTerms: readonly string[];
}

/** Authoritative category taxonomy in deterministic display order. */
export const SHOT_PATTERN_CATEGORIES: readonly ShotPatternCategorySpec[] = [
  {
    id: 'ai-agents',
    title: { zh: 'AI 与智能体工作流', en: 'AI & Agent Workflows' },
    description: {
      zh: '工具调用循环、多智能体路由、流式吐字、RAG 检索、上下文仪表、推理树与安全护栏',
      en: 'Tool-call loops, multi-agent routing, token streaming, RAG flows, context gauges, reasoning trees, and guardrails',
    },
  },
  {
    id: 'ui-product',
    title: { zh: 'UI 与产品交互', en: 'UI & Product Interaction' },
    description: {
      zh: '光标点击涟漪、命令面板、前后对比滑块、响应式变形、弹窗抽屉、通知级联与代码 Diff',
      en: 'Cursor clicks, command palettes, before/after sliders, responsive morphs, modals, notifications, and code diffs',
    },
  },
  {
    id: 'data-finance',
    title: { zh: '数据、指标与金融', en: 'Data, Metrics & Finance' },
    description: {
      zh: 'KPI 数字跃升、柱状竞速、多折线趋势、转化漏斗、环形仪表、散点聚类、瀑布图与热力矩阵',
      en: 'KPI counters, bar races, multi-line trends, funnels, radial gauges, scatter clusters, waterfalls, and heatmaps',
    },
  },
  {
    id: 'algorithms-systems',
    title: { zh: '算法、系统与架构', en: 'Algorithms, Systems & Architecture' },
    description: {
      zh: '流水线传送带、队列与栈、树与 DAG 遍历、状态机、时序图、分层架构、缓存路径与一致性环',
      en: 'Pipelines, queues/stacks, tree/DAG traversal, state machines, sequence diagrams, stacks, caches, and consensus',
    },
  },
  {
    id: 'science-math',
    title: { zh: '科学、数学与物理图示', en: 'Science, Math & Physics Diagrams' },
    description: {
      zh: '矢量分解、波的干涉、切线积分坐标系、光学折射路径、粒子流场、轨道机制、剖面标注与公式推导',
      en: 'Vector decomposition, wave interference, tangent/area plots, optics, particle fields, orbits, callouts, and derivations',
    },
  },
  {
    id: 'narrative-editorial',
    title: { zh: '叙事、编辑与排版', en: 'Narrative, Editorial & Typography' },
    description: {
      zh: '动力学论点卡、三要点分隔屏、时间轴里程碑、金句高亮、利弊天平、误区翻转、人物卡与清单推进',
      en: 'Kinetic thesis cards, chapter dividers, timelines, pull-quotes, balance scales, myth-vs-fact flips, and checklists',
    },
  },
  {
    id: 'storytelling-transitions',
    title: { zh: '故事结构、对比与转场', en: 'Storytelling, Comparison & Transitions' },
    description: {
      zh: 'A/B 裁决、四象限矩阵、同心缩放、地图路线、分步配方卡、匹配剪辑、甩镜横扫与光圈揭示',
      en: 'A/B verdicts, 2x2 quadrants, concentric zoom, map routes, recipe cards, match-cuts, whip-pans, and iris reveals',
    },
  },
];
