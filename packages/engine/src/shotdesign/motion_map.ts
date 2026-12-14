/**
 * Maps ShotDesign pacingMood + cameraMove + optional ShotPattern motion tokens
 * to concrete Disney 12 Animation Principles quantitative parameters.
 */
import { type DisneyPrincipleId, getShotPattern } from '../shotpatterns';
import type { CameraMove, DisneyMotionMapping, PacingMood, ShotDesign } from './types';

interface MoodBaseline {
  anticipationMs: number;
  primaryEasing: string;
  staggerMs: number;
  overshoot: number;
  holdFloorMs: number;
  settleMs: number;
  principles: readonly DisneyPrincipleId[];
}

const MOOD_BASELINES: Readonly<Record<PacingMood, MoodBaseline>> = {
  'crisp-explainer': {
    anticipationMs: 80,
    primaryEasing: 'snappyOut',
    staggerMs: 55,
    overshoot: 1.03,
    holdFloorMs: 900,
    settleMs: 200,
    principles: ['staging', 'slow-in-slow-out', 'follow-through-overlapping', 'timing'],
  },
  hypercut: {
    anticipationMs: 50,
    primaryEasing: 'drawerOut',
    staggerMs: 35,
    overshoot: 1.06,
    holdFloorMs: 700,
    settleMs: 150,
    principles: ['anticipation', 'timing', 'exaggeration', 'appeal'],
  },
  'cinematic-breath': {
    anticipationMs: 120,
    primaryEasing: 'smoothInOut',
    staggerMs: 85,
    overshoot: 1.0,
    holdFloorMs: 1400,
    settleMs: 300,
    principles: ['slow-in-slow-out', 'staging', 'solid-drawing', 'appeal'],
  },
  'playful-spring': {
    anticipationMs: 95,
    primaryEasing: 'spring(0.45, 0.22)',
    staggerMs: 65,
    overshoot: 1.08,
    holdFloorMs: 950,
    settleMs: 260,
    principles: ['squash-and-stretch', 'anticipation', 'follow-through-overlapping', 'exaggeration'],
  },
};

const CAMERA_GUIDES: Readonly<Record<CameraMove, string>> = {
  static: '保持稳机定拍，将动势集中在画内元素分层入场与交错节奏，避免无意义背景抖动。',
  'push-in': '沿主焦点缓慢推进（约 1.00 -> 1.08–1.14 缩放），用 smoothInOut / snappyOut 强化核心强调点。',
  'pull-out': '从高饱和局部特写平稳拉远（约 1.18 -> 1.00），在稳定期亮出全局结构与留白关系。',
  'focus-zoom':
    '使用 VirtualCamera / composerFrame 或 fisheye-focus 在 focusStart -> focusEnd 区间平滑变焦锁定局部细节并附带清晰标注。',
  orbit: '沿平滑弧线或 catmullRomSpline 绕 3D / 2.5D 主体巡航观察，保持统一主光与地平线稳定。',
  'pan-slide': '沿水平/流程方向平滑横移扫过各节点，每处关键信息保留 >= holdFloorMs 阅读停留。',
  'dolly-zoom': '保持主角屏幕占比恒定（严格守恒 d * tan(fov/2) = const 或前景稳/背景缩），营造强空间纵深冲击。',
};

const CAMERA_EXTRA_PRINCIPLES: Readonly<Record<CameraMove, readonly DisneyPrincipleId[]>> = {
  static: ['staging'],
  'push-in': ['staging', 'slow-in-slow-out'],
  'pull-out': ['staging', 'appeal'],
  'focus-zoom': ['staging', 'anticipation'],
  orbit: ['arcs', 'solid-drawing'],
  'pan-slide': ['arcs', 'timing'],
  'dolly-zoom': ['exaggeration', 'solid-drawing'],
};

/** Compute concrete Disney 12 motion parameters for a ShotDesign. */
export function mapShotDesignMotion(design: ShotDesign): DisneyMotionMapping {
  const pacingMood: PacingMood = design.pacingMood ?? 'crisp-explainer';
  const cameraMove: CameraMove = design.cameraMove ?? 'static';
  const base = MOOD_BASELINES[pacingMood];
  const pattern = design.patternId ? getShotPattern(design.patternId) : undefined;

  // Blend pattern motion tokens delicately while letting explicit pacingMood remain decisive.
  const anticipationMs = pattern
    ? Math.round((base.anticipationMs + pattern.motionTokens.anticipationMs) / 2)
    : base.anticipationMs;
  const staggerMs = pattern ? Math.round((base.staggerMs + pattern.motionTokens.staggerMs) / 2) : base.staggerMs;
  const holdFloorMs = pattern?.motionTokens.holdMs
    ? Math.max(base.holdFloorMs, Math.min(pattern.motionTokens.holdMs, 1600))
    : base.holdFloorMs;
  const settleMs = pattern ? Math.round((base.settleMs + pattern.motionTokens.settleMs) / 2) : base.settleMs;
  const primaryEasing = design.pacingMood ? base.primaryEasing : (pattern?.motionTokens.easing ?? base.primaryEasing);

  const principleSet = new Set<DisneyPrincipleId>([
    ...base.principles,
    ...CAMERA_EXTRA_PRINCIPLES[cameraMove],
    ...(pattern?.disneyPrinciples ?? []),
    'straight-ahead-pose-to-pose',
  ]);

  return {
    pacingMood,
    cameraMove,
    anticipationMs,
    primaryEasing,
    staggerMs,
    overshoot: base.overshoot,
    holdFloorMs,
    settleMs,
    cameraGuide: CAMERA_GUIDES[cameraMove],
    disneyPrinciples: [...principleSet].slice(0, 6),
  };
}
