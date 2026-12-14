/**
 * Bilingual enum option metadata (zh + en labels & descriptions) shared across
 * Studio `/api/shot-design/catalog`, Desktop UI pickers, and prompt compilation.
 */
import { goTrimSpace } from '../gofmt';
import type { CameraMove, EnumOptionMeta, PacingMood, ShotSubject, TextDensity, TransitionIn } from './types';

export const SHOT_SUBJECT_META: readonly EnumOptionMeta<ShotSubject>[] = [
  {
    id: 'hero-callout',
    label: { zh: '主角大特写', en: 'Hero Callout' },
    description: { zh: '单核心主体居中，配精炼标注', en: 'Single focal hero with concise callout' },
  },
  {
    id: 'split-compare',
    label: { zh: '左右/上下对比', en: 'Split Compare' },
    description: { zh: 'A/B 优劣、前后反差一眼分明', en: 'Side-by-side or before/after comparison' },
  },
  {
    id: 'process-flow',
    label: { zh: '步骤流程图', en: 'Process Flow' },
    description: { zh: '3–4 步节点串联，讲清因果与链路', en: 'Multi-step nodes connected by directional arrows' },
  },
  {
    id: 'data-chart',
    label: { zh: '数据图表', en: 'Data Chart' },
    description: { zh: '指标大数字、趋势折线或柱状对比', en: 'KPI counters, trend lines, or ranked bars' },
  },
  {
    id: 'ui-focus',
    label: { zh: '界面实操聚焦', en: 'UI Focus' },
    description: { zh: '围绕产品截图/终端局部放大演示', en: 'Product UI or terminal spotlight with callouts' },
  },
  {
    id: 'scene-3d',
    label: { zh: '3D 空间镜头', en: '3D Scene' },
    description: { zh: '地球航线、3D 透视墙或立体纵深', en: 'Three.js or 3D perspective hero stage' },
  },
  {
    id: 'layered-25d',
    label: { zh: '2.5D 分层视差', en: 'Layered 2.5D' },
    description: { zh: '前中后三层错位景深，轻盈立体', en: 'Stacked foreground/midground/background depth layers' },
  },
  {
    id: 'typography-card',
    label: { zh: '大字观点卡', en: 'Typography Card' },
    description: { zh: '核心金句/大标题直接撑满视觉重心', en: 'Kinetic headline or quote card as primary anchor' },
  },
];

export const CAMERA_MOVE_META: readonly EnumOptionMeta<CameraMove>[] = [
  {
    id: 'static',
    label: { zh: '稳机定拍', en: 'Static' },
    description: { zh: '机位不动，靠画内元素编舞推进', en: 'Locked frame; motion lives inside elements' },
  },
  {
    id: 'push-in',
    label: { zh: '缓慢推进', en: 'Push-In' },
    description: { zh: '镜头稳步靠近主角，强化重点', en: 'Smooth zoom-in toward the primary subject' },
  },
  {
    id: 'pull-out',
    label: { zh: '拉远揭示', en: 'Pull-Out' },
    description: { zh: '从局部拉远亮出全局结构', en: 'Reveal full context by pulling back' },
  },
  {
    id: 'focus-zoom',
    label: { zh: '局部特写缩放', en: 'Focus Zoom' },
    description: { zh: '从全图锁定并放大关键局部', en: 'Animate focus box from overview to detail' },
  },
  {
    id: 'orbit',
    label: { zh: '环绕巡航', en: 'Orbit' },
    description: { zh: '3D/2.5D 围绕主体弧线平移观察', en: 'Arc camera orbit around a 3D/layered hero' },
  },
  {
    id: 'pan-slide',
    label: { zh: '横向平移', en: 'Pan Slide' },
    description: { zh: '镜头横移扫过时间轴、流程或数据', en: 'Lateral pan across steps, timelines, or panels' },
  },
  {
    id: 'dolly-zoom',
    label: { zh: '希区柯克变焦', en: 'Dolly Zoom' },
    description: { zh: '主体稳住、背景骤缩，高冲击力', en: 'Vertigo FOV/distance shift for dramatic punch' },
  },
];

export const PACING_MOOD_META: readonly EnumOptionMeta<PacingMood>[] = [
  {
    id: 'crisp-explainer',
    label: { zh: '干脆讲解', en: 'Crisp Explainer' },
    description: { zh: '干净利落、清晰易读（默认科普/产品）', en: 'Snappy entrances with generous readable holds' },
  },
  {
    id: 'hypercut',
    label: { zh: '高能快切', en: 'Hypercut' },
    description: { zh: '节奏紧凑、强冲击，适合发布会/钩子', en: 'High-energy punchy cuts and short staggers' },
  },
  {
    id: 'cinematic-breath',
    label: { zh: '电影呼吸感', en: 'Cinematic Breath' },
    description: { zh: '缓入缓出、留白充足，稳重有分量', en: 'Slow deliberate curves and long breathing holds' },
  },
  {
    id: 'playful-spring',
    label: { zh: '轻快微弹', en: 'Playful Spring' },
    description: { zh: '弹性回弹与适度过冲，生动有亲和力', en: 'Elastic spring settle with controlled overshoot' },
  },
];

export const TEXT_DENSITY_META: readonly EnumOptionMeta<TextDensity>[] = [
  {
    id: 'none',
    label: { zh: '纯画面无字', en: 'Visual Only' },
    description: { zh: '画面不放说明字，全靠视觉与字幕', en: 'No on-screen copy; pure visual storytelling' },
  },
  {
    id: 'minimal',
    label: { zh: '极简关键词', en: 'Minimal Keywords' },
    description: { zh: '仅保留 1 句短标题或 2–3 个数字标签', en: 'Short title or 2-3 high-contrast keyword tags' },
  },
  {
    id: 'balanced',
    label: { zh: '图文均衡', en: 'Balanced' },
    description: { zh: '主视觉 + 短标题 + 2–3 条精简要点', en: 'Hero visual paired with title and 2-3 short bullets' },
  },
];

export const TRANSITION_IN_META: readonly EnumOptionMeta<TransitionIn>[] = [
  {
    id: 'auto',
    label: { zh: '自动衔接', en: 'Auto' },
    description: { zh: '由导演按前后镜头上下文决定', en: 'Let director match adjacent shots automatically' },
  },
  {
    id: 'match-cut',
    label: { zh: '匹配剪辑', en: 'Match Cut' },
    description: { zh: '延续上一镜的核心形状或位置变形入场', en: 'Morph shared geometry from previous shot' },
  },
  {
    id: 'smooth-evolve',
    label: { zh: '平滑演进', en: 'Smooth Evolve' },
    description: { zh: '元素柔和展开、无硬跳变', en: 'Gentle layered reveal without hard cut shock' },
  },
  {
    id: 'hard-cut',
    label: { zh: '利落硬切', en: 'Hard Cut' },
    description: { zh: '直接切入第 0 帧满画幅定格开场', en: 'Crisp direct cut into composed frame 0' },
  },
  {
    id: 'wipe-pan',
    label: { zh: '横扫推进', en: 'Wipe Pan' },
    description: { zh: '方向性甩镜/遮罩横扫带入新画面', en: 'Directional whip-pan or mask wipe reveal' },
  },
  {
    id: 'swirl-colorize',
    label: { zh: '旋涡染色揭示', en: 'Swirl Colorize' },
    description: { zh: '单色经光晕旋涡冲刷点亮为全彩', en: 'Tyndall swirl blooming monochrome into color' },
  },
];

export const SHOT_DESIGN_ENUMS = {
  subjects: SHOT_SUBJECT_META,
  cameraMoves: CAMERA_MOVE_META,
  pacingMoods: PACING_MOOD_META,
  textDensities: TEXT_DENSITY_META,
  transitionsIn: TRANSITION_IN_META,
} as const;

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[n]!;
}

/** Suggest the closest valid enum value when a user or agent mistypes a value. */
export function suggestEnumValue(raw: string, allowed: readonly string[]): string | undefined {
  const q = goTrimSpace(raw).toLowerCase();
  if (!q || allowed.length === 0) return undefined;
  const normalizedQ = q.replace(/[_\s]+/g, '-');
  let best: string | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const cand of allowed) {
    const low = cand.toLowerCase();
    if (low === normalizedQ) return cand;
    const dist = editDistance(normalizedQ, low);
    const bonus = low.includes(normalizedQ) || normalizedQ.includes(low) ? -1.5 : 0;
    const score = dist + bonus;
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return bestScore <= Math.max(3, Math.ceil(normalizedQ.length * 0.6)) ? best : undefined;
}
