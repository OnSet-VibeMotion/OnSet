/**
 * Authoritative Showcase FX metadata (10 items), intent search,
 * and fuzzy typo suggestions for Shot Design.
 */
import { goTrimSpace } from '../gofmt';
import { compareBytes } from '../gojson';
import type { ShotAspectRatio } from '../shotpatterns';
import type { ShowcaseFxSpec } from './types';

export {
  CAMERA_MOVE_META,
  PACING_MOOD_META,
  SHOT_DESIGN_ENUMS,
  SHOT_SUBJECT_META,
  suggestEnumValue,
  TEXT_DENSITY_META,
  TRANSITION_IN_META,
} from './enums';
export {
  BLOCK_POSITION_PRESETS,
  blockRoleLabel,
  defaultLayoutBlocksFor,
  inferSubjectForPattern,
} from './layouts';

const ALL_RATIOS: readonly ShotAspectRatio[] = ['16:9', '9:16', '1:1', '3:4'];

export const SHOWCASE_FX_CATALOG: readonly ShowcaseFxSpec[] = [
  {
    id: 'fisheye-focus',
    title: { zh: '鱼眼聚焦标注', en: 'Fisheye Focus Callout' },
    summary: {
      zh: '对真实截图或 UI 画面做径向鱼眼放大、扫描线与高光标注框聚焦',
      en: 'Radial fisheye zoom with scanline, chromatic vignette, and animated UI callouts',
    },
    intents: [
      'ui',
      'screenshot',
      'focus',
      'zoom',
      'callout',
      'product',
      '界面',
      '截图',
      '聚焦',
      '鱼眼',
      '放大',
      '标注',
    ],
    defaultSubject: 'ui-focus',
    defaultCamera: 'focus-zoom',
    defaultMood: 'crisp-explainer',
    defaultDensity: 'minimal',
    defaultTransition: 'match-cut',
    needsThree: false,
    modulePath: './vendor/showcase-fx/fisheye-focus.js',
    exportName: 'createFisheyeFocus',
    supportedRatios: ALL_RATIOS,
  },
  {
    id: 'terminal-typer',
    title: { zh: '终端打字机', en: 'Terminal Typer' },
    summary: {
      zh: '高对比 CLI 终端逐字命令输入、加载微调器、进度条与代码 Diff 输出',
      en: 'Deterministic CLI terminal with command typing, spinners, progress bars, and diffs',
    },
    intents: ['cli', 'terminal', 'code', 'command', 'diff', 'dev', 'agent', '终端', '命令行', '代码', '部署', '脚本'],
    defaultSubject: 'ui-focus',
    defaultCamera: 'push-in',
    defaultMood: 'crisp-explainer',
    defaultDensity: 'minimal',
    defaultTransition: 'hard-cut',
    needsThree: false,
    modulePath: './vendor/showcase-fx/terminal-typer.js',
    exportName: 'createTerminalTyper',
    supportedRatios: ALL_RATIOS,
  },
  {
    id: 'candlestick-chart',
    title: { zh: '金融 K 线终端', en: 'Candlestick Chart' },
    summary: {
      zh: '离线确定性 K 线与成交量柱逐根展开，配快慢均线与价格游标',
      en: 'Offline financial candlestick chart with volume bars and fast/slow moving averages',
    },
    intents: [
      'finance',
      'stock',
      'candle',
      'market',
      'revenue',
      'chart',
      'data',
      '金融',
      '股市',
      'k线',
      '行情',
      '数据',
      '走势',
    ],
    defaultSubject: 'data-chart',
    defaultCamera: 'pan-slide',
    defaultMood: 'crisp-explainer',
    defaultDensity: 'balanced',
    defaultTransition: 'smooth-evolve',
    needsThree: false,
    modulePath: './vendor/showcase-fx/candlestick-chart.js',
    exportName: 'createCandlestickChart',
    supportedRatios: ALL_RATIOS,
  },
  {
    id: 'globe-arcs-3d',
    title: { zh: '3D 地球航线', en: '3D Globe Arcs' },
    summary: {
      zh: 'Three.js 3D 旋转地球、大气层光晕与跨洲弧线飞跃（全球化/网络/分发）',
      en: 'Three.js rotating 3D globe with atmospheric rim glow and intercontinental arcs',
    },
    intents: [
      'global',
      'world',
      'network',
      'map',
      '3d',
      'globe',
      'cdn',
      'cloud',
      '全球',
      '地球',
      '航线',
      '网络',
      '分布',
      '跨国',
    ],
    defaultSubject: 'scene-3d',
    defaultCamera: 'orbit',
    defaultMood: 'cinematic-breath',
    defaultDensity: 'minimal',
    defaultTransition: 'smooth-evolve',
    needsThree: true,
    modulePath: './vendor/showcase-fx/globe-arcs-3d.js',
    exportName: 'createGlobeArcs3D',
    supportedRatios: ALL_RATIOS,
  },
  {
    id: 'vinyl-player',
    title: { zh: '黑胶唱片机', en: 'Vinyl Player' },
    summary: {
      zh: '黑胶旋转唱盘、唱臂落针与环形跑马灯文字，适合音乐、故事与氛围开场',
      en: 'Spinning vinyl turntable with tonearm drop and marquee text for music or story moods',
    },
    intents: [
      'music',
      'audio',
      'song',
      'story',
      'retro',
      'podcast',
      '音乐',
      '声音',
      '歌曲',
      '黑胶',
      '播客',
      '复古',
      '氛围',
    ],
    defaultSubject: 'hero-callout',
    defaultCamera: 'push-in',
    defaultMood: 'cinematic-breath',
    defaultDensity: 'minimal',
    defaultTransition: 'smooth-evolve',
    needsThree: false,
    modulePath: './vendor/showcase-fx/vinyl-player.js',
    exportName: 'createVinylPlayer',
    supportedRatios: ALL_RATIOS,
  },
  {
    id: 'spotlight-reveal',
    title: { zh: '体积聚光灯揭示', en: 'Volumetric Spotlight Reveal' },
    summary: {
      zh: '摆动体积光束与微尘颗粒照亮核心大标题，制造强戏剧冲突与金句锚点',
      en: 'Swinging volumetric light beam and dust motes dramatically revealing a hero headline',
    },
    intents: [
      'headline',
      'title',
      'reveal',
      'hook',
      'dramatic',
      'quote',
      'cta',
      '标题',
      '金句',
      '揭示',
      '聚光灯',
      '开场',
      '高潮',
    ],
    defaultSubject: 'typography-card',
    defaultCamera: 'push-in',
    defaultMood: 'cinematic-breath',
    defaultDensity: 'minimal',
    defaultTransition: 'hard-cut',
    needsThree: false,
    modulePath: './vendor/showcase-fx/spotlight-reveal.js',
    exportName: 'createSpotlightReveal',
    supportedRatios: ALL_RATIOS,
  },
  {
    id: 'colorize-swirl',
    title: { zh: '黑白转彩旋涡', en: 'Colorize Swirl Transition' },
    summary: {
      zh: '黑白旧世界经丁达尔光晕旋涡冲刷转为全彩新画面，表达前后巨变与转折',
      en: 'Monochrome-to-full-color Tyndall swirl reveal for dramatic before/after pivots',
    },
    intents: [
      'before',
      'after',
      'transform',
      'transition',
      'pivot',
      'contrast',
      'color',
      '转折',
      '蜕变',
      '黑白',
      '前后',
      '对比',
      '升级',
    ],
    defaultSubject: 'split-compare',
    defaultCamera: 'pull-out',
    defaultMood: 'hypercut',
    defaultDensity: 'none',
    defaultTransition: 'swirl-colorize',
    needsThree: false,
    modulePath: './vendor/showcase-fx/colorize-swirl.js',
    exportName: 'createColorizeSwirl',
    supportedRatios: ALL_RATIOS,
  },
  {
    id: 'dolly-zoom-3d',
    title: { zh: '3D 希区柯克变焦', en: '3D Dolly Zoom' },
    summary: {
      zh: 'Three.js 严格守恒 d·tan(fov/2) 的推拉变焦，前景主体稳住、背景纵深剧烈压缩拉伸',
      en: 'Three.js vertigo dolly zoom locking hero scale while compressing background depth',
    },
    intents: [
      '3d',
      'cinematic',
      'impact',
      'dolly',
      'zoom',
      'depth',
      'reveal',
      '电影感',
      '变焦',
      '纵深',
      '震撼',
      '冲击',
      '立体',
    ],
    defaultSubject: 'scene-3d',
    defaultCamera: 'dolly-zoom',
    defaultMood: 'cinematic-breath',
    defaultDensity: 'none',
    defaultTransition: 'match-cut',
    needsThree: true,
    modulePath: './vendor/showcase-fx/dolly-zoom-3d.js',
    exportName: 'createDollyZoom3D',
    supportedRatios: ALL_RATIOS,
  },
  {
    id: 'photo-ticker-3d',
    title: { zh: '3D 透视照片墙', en: '3D Photo Ticker Wall' },
    summary: {
      zh: '多列交错滚动的 3D 透视卡片墙与景深雾效，适合案例合集、生态矩阵与快切证据',
      en: 'Multi-column tilted 3D perspective card wall for showcases, proof walls, and ecosystems',
    },
    intents: [
      'gallery',
      'showcase',
      'proof',
      'cards',
      'ecosystem',
      'examples',
      '案例',
      '合集',
      '卡片墙',
      '生态',
      '展示',
      '多图',
    ],
    defaultSubject: 'scene-3d',
    defaultCamera: 'pan-slide',
    defaultMood: 'hypercut',
    defaultDensity: 'minimal',
    defaultTransition: 'wipe-pan',
    needsThree: false,
    modulePath: './vendor/showcase-fx/photo-ticker-3d.js',
    exportName: 'createPhotoTicker3D',
    supportedRatios: ALL_RATIOS,
  },
  {
    id: 'layered-25d',
    title: { zh: '2.5D 分层景深视差', en: 'Layered 2.5D Parallax' },
    summary: {
      zh: '前景/中景/背景多层卡片或图形按深度比例错位推进，轻量纯 2D 实现立体空间感',
      en: 'Multi-plane foreground/midground/background depth parallax without WebGL overhead',
    },
    intents: [
      '2.5d',
      '25d',
      'layers',
      'parallax',
      'depth',
      'cards',
      'architecture',
      '分层',
      '景深',
      '视差',
      '层次',
      '立体卡片',
    ],
    defaultSubject: 'layered-25d',
    defaultCamera: 'push-in',
    defaultMood: 'playful-spring',
    defaultDensity: 'balanced',
    defaultTransition: 'smooth-evolve',
    needsThree: false,
    modulePath: './vendor/showcase-fx/layered-25d.js',
    exportName: 'createLayered25D',
    supportedRatios: ALL_RATIOS,
  },
];

const FX_BY_ID = new Map<string, ShowcaseFxSpec>(SHOWCASE_FX_CATALOG.map((item) => [item.id, item]));

export function getShowcaseFx(id: string): ShowcaseFxSpec | undefined {
  return FX_BY_ID.get(goTrimSpace(id).toLowerCase());
}

export function searchShowcaseFx(
  query: string,
  ratio?: ShotAspectRatio | null,
): Array<{ fx: ShowcaseFxSpec; score: number; matchedTerms: string[] }> {
  const q = goTrimSpace(query).toLowerCase();
  const pool = ratio ? SHOWCASE_FX_CATALOG.filter((f) => f.supportedRatios.includes(ratio)) : [...SHOWCASE_FX_CATALOG];
  if (!q) return pool.map((fx) => ({ fx, score: 1, matchedTerms: [] }));

  const terms = new Set<string>();
  for (const m of q.matchAll(/[a-z0-9.-]+/g)) terms.add(m[0]);
  for (const m of q.matchAll(/[\u4e00-\u9fff]+/g)) {
    const seg = m[0];
    terms.add(seg);
    for (let i = 0; i <= seg.length - 2; i++) terms.add(seg.slice(i, i + 2));
  }

  const hits: Array<{ fx: ShowcaseFxSpec; score: number; matchedTerms: string[] }> = [];
  for (const fx of pool) {
    let score = 0;
    const matched = new Set<string>();
    const titleZh = fx.title.zh.toLowerCase();
    const titleEn = fx.title.en.toLowerCase();
    const summaryZh = fx.summary.zh.toLowerCase();
    const summaryEn = fx.summary.en.toLowerCase();
    if (fx.id === q) {
      score += 120;
      matched.add(fx.id);
    }
    for (const t of terms) {
      let s = 0;
      if (fx.id.includes(t)) s = Math.max(s, 40);
      if (fx.intents.some((intent) => intent === t)) s = Math.max(s, 44);
      if (titleZh.includes(t) || titleEn.includes(t)) s = Math.max(s, 32);
      if (fx.intents.some((intent) => intent.includes(t))) s = Math.max(s, 22);
      if (summaryZh.includes(t) || summaryEn.includes(t)) s = Math.max(s, 14);
      if (s > 0) {
        score += s;
        matched.add(t);
      }
    }
    if (score > 0) hits.push({ fx, score, matchedTerms: [...matched] });
  }
  hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : compareBytes(a.fx.id, b.fx.id)));
  return hits;
}
