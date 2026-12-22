/**
 * 电影级隐形剪辑接缝转场调度器（Cinema-Grade Invisible-Edit Dispatcher）。
 *
 * 默认策略（Anti-Cheesy-Transitions）：
 * - 绝不把 3D 立方体、翻页、百叶窗、光圈、水波纹、硬擦除、像素化等廉价 NLE/PPT 滤镜作为默认兜底；
 * - 依据交接手法（device / style_shift / motion_effects）精准派发 4 种克制的电影级动态帧桥接原语：
 *   1) whip_pan：有动机的甩镜平移 + 方向性动态模糊（0.20–0.35s 短窗口，全片 > 3 处发克制告警）；
 *   2) dof_push：3D 推进穿越 / 景深呼吸拉焦（平滑中点失焦再回焦，绝不用 circleopen 光圈）；
 *   3) occlusion_sweep：柔边前景遮挡 / 暖色体积光扫过（绝不用锋利硬擦除）；
 *   4) soft_dissolve：克制的真实动态帧柔化叠化（全片 > 2 处发克制告警）；
 * - match / match_cut / carry 边界诚实标记 degraded: true + cinema_compliant: false，
 *   因为像素滤镜无法伪造物件形变连续性，必须交由 review / deliver-gate 暴露给 scene seams 修复；
 * - 风格化特效（140/139/141/019/138/017）仅在镜头显式声明且显式放行（--allow-stylized-transitions
 *   或显式 stylized: 前缀标签）时启用。
 */
import { goRound } from '../gofmt';
import type { TransitionBridgePrimitive } from '../mediaprobe';

export type SeamTransitionMode = 'auto' | 'dissolve' | 'none';
export const SeamTransitionModes = ['auto', 'dissolve', 'none'] as const;

export type TransitionEngine = 'ffmpeg_moving_bridge' | 'none';

export type CinemaTransitionPrimitive = 'whip_pan' | 'dof_push' | 'occlusion_sweep' | 'soft_dissolve';
export type FallbackTransitionPrimitive = 'match_cut_fallback' | 'clean_cut';
export type StylizedTransitionPrimitive =
  | 'stylized_page_turn'
  | 'stylized_cube'
  | 'stylized_pixelize'
  | 'stylized_ripple'
  | 'stylized_blinds'
  | 'stylized_iris';

export type TransitionPrimitive = CinemaTransitionPrimitive | FallbackTransitionPrimitive | StylizedTransitionPrimitive;

export const DefaultSeamDurationSeconds = 0.3;
export const MinSeamDurationSeconds = 0.08;
export const MaxSeamDurationSeconds = 1.5;
export const MaxCinemaWhipPanPerFilm = 3;
export const MaxCinemaSoftDissolvePerFilm = 2;

const StylizedEffectMap: Readonly<Record<string, StylizedTransitionPrimitive>> = {
  '140': 'stylized_page_turn',
  '139': 'stylized_cube',
  '141': 'stylized_pixelize',
  '019': 'stylized_ripple',
  '138': 'stylized_blinds',
  '017': 'stylized_iris',
};

const DefaultPrimitiveDurations: Readonly<Record<TransitionPrimitive, number>> = {
  whip_pan: 0.26,
  dof_push: 0.3,
  occlusion_sweep: 0.3,
  soft_dissolve: 0.3,
  match_cut_fallback: 0.3,
  clean_cut: 0,
  stylized_page_turn: 0.34,
  stylized_cube: 0.34,
  stylized_pixelize: 0.3,
  stylized_ripple: 0.34,
  stylized_blinds: 0.32,
  stylized_iris: 0.32,
};

export interface TransitionBoundaryInput {
  from: string;
  to: string;
  device: string;
  styleShift?: string;
  motionEffects?: readonly string[];
  rawDifference: number;
  fromFrames: number;
  toFrames: number;
  fps: number;
}

export interface TransitionDispatchOptions {
  mode?: SeamTransitionMode;
  /** 显式覆盖转场总时长（秒）；省略时采用各原语调优默认值（如 whip_pan 0.26s、其余 0.30s）。 */
  durationSeconds?: number;
  /** 仅显式开启时允许镜头声明的风格化转场 ID（140/139/141/019/138/017）生效。 */
  allowStylizedTransitions?: boolean;
}

export interface TransitionDecision {
  applyBridge: boolean;
  transition_engine: TransitionEngine;
  transition_primitive: TransitionPrimitive;
  cinema_compliant: boolean;
  degraded: boolean;
  fallback_mode: string;
  half_window_frames: number;
  duration_seconds: number;
  reason: string;
}

export function isSeamTransitionMode(value: string): value is SeamTransitionMode {
  return (SeamTransitionModes as readonly string[]).includes(value);
}

/** 校验并钳制 --seam-duration（秒）。 */
export function clampSeamDuration(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return DefaultSeamDurationSeconds;
  return Math.min(MaxSeamDurationSeconds, Math.max(MinSeamDurationSeconds, seconds));
}

/**
 * 计算安全的单侧半窗口帧数 k，严格满足 k < min(fromFrames, toFrames) / 3。
 *
 * 这样即便某一镜头同时作为前一个交界的后镜（头 k_head 帧）与下一个交界的前镜（尾 k_tail 帧），
 * 也有 k_head + k_tail < 2/3 * totalFrames，至少保留 1/3 的原始未改主体帧且两侧桥接绝不重叠。
 */
export function computeHalfWindowFrames(
  durationSeconds: number,
  fps: number,
  fromFrames: number,
  toFrames: number,
): number {
  if (!(fps > 0) || !(durationSeconds > 0)) return 0;
  const minFrames = Math.min(Math.trunc(fromFrames), Math.trunc(toFrames));
  if (minFrames <= 3) return 0;
  const strictMaxK = Math.ceil(minFrames / 3) - 1;
  if (strictMaxK < 1) return 0;
  const desiredK = Math.max(1, goRound((durationSeconds * fps) / 2));
  return Math.min(desiredK, strictMaxK);
}

function parseMotionEffects(raw: readonly string[] | undefined): {
  ids: Set<string>;
  stylizedOptIn?: StylizedTransitionPrimitive;
  stylizedDeclared?: StylizedTransitionPrimitive;
} {
  const ids = new Set<string>();
  let stylizedOptIn: StylizedTransitionPrimitive | undefined;
  let stylizedDeclared: StylizedTransitionPrimitive | undefined;
  for (const entry of raw ?? []) {
    const trimmed = entry.trim().toLowerCase();
    if (!trimmed) continue;
    const colon = trimmed.lastIndexOf(':');
    const prefix = colon >= 0 ? trimmed.slice(0, colon) : '';
    const id = colon >= 0 ? trimmed.slice(colon + 1) : trimmed;
    ids.add(id);
    const stylized = StylizedEffectMap[id];
    if (stylized) {
      stylizedDeclared ??= stylized;
      if (prefix === 'stylized' || prefix === 'stylized-transition') {
        stylizedOptIn ??= stylized;
      }
    }
  }
  return { ids, stylizedOptIn, stylizedDeclared };
}

function isMatchOrCarryBoundary(device: string, styleShift: string, effectIds: ReadonlySet<string>): boolean {
  return (
    device === 'match' ||
    device === 'match_cut' ||
    device === 'carry' ||
    styleShift === 'match_cut' ||
    effectIds.has('042')
  );
}

function makeBridgeDecision(
  primitive: TransitionBridgePrimitive,
  meta: {
    cinemaCompliant: boolean;
    degraded: boolean;
    fallbackMode: string;
    reason: string;
  },
  input: TransitionBoundaryInput,
  explicitDuration?: number,
): TransitionDecision {
  const rawDuration =
    explicitDuration !== undefined ? clampSeamDuration(explicitDuration) : DefaultPrimitiveDurations[primitive];
  const halfWindow = computeHalfWindowFrames(rawDuration, input.fps, input.fromFrames, input.toFrames);
  const actualDuration = input.fps > 0 && halfWindow > 0 ? goRound(((2 * halfWindow) / input.fps) * 1000) / 1000 : 0;
  if (halfWindow <= 0) {
    return {
      applyBridge: false,
      transition_engine: 'none',
      transition_primitive: 'clean_cut',
      cinema_compliant: !meta.degraded,
      degraded: meta.degraded,
      fallback_mode: 'clean_cut',
      half_window_frames: 0,
      duration_seconds: 0,
      reason: '镜头帧数过短（≤3 帧），保留干净硬切以守住帧数不变性',
    };
  }
  return {
    applyBridge: true,
    transition_engine: 'ffmpeg_moving_bridge',
    transition_primitive: primitive,
    cinema_compliant: meta.cinemaCompliant,
    degraded: meta.degraded,
    fallback_mode: meta.fallbackMode,
    half_window_frames: halfWindow,
    duration_seconds: actualDuration,
    reason: meta.reason,
  };
}

/** 依据交界元数据与 CLI 策略派发电影级动态帧桥接方案。 */
export function resolveTransitionDecision(
  input: TransitionBoundaryInput,
  opts: TransitionDispatchOptions = {},
): TransitionDecision {
  const mode: SeamTransitionMode = opts.mode ?? 'auto';
  const device = input.device.trim().toLowerCase();
  const styleShift = (input.styleShift ?? '').trim().toLowerCase();
  const effects = parseMotionEffects(input.motionEffects);
  const matchOrCarry = isMatchOrCarryBoundary(device, styleShift, effects.ids);

  if (mode === 'none') {
    return {
      applyBridge: false,
      transition_engine: 'none',
      transition_primitive: 'clean_cut',
      cinema_compliant: !matchOrCarry,
      degraded: matchOrCarry,
      fallback_mode: 'clean_cut',
      half_window_frames: 0,
      duration_seconds: 0,
      reason: '已指定 --seam-transition none，保持原样硬切',
    };
  }

  // 诚实处理 match / match_cut / carry：像素滤镜无法伪造物件形变连续性，始终保持 degraded: true。
  if (matchOrCarry) {
    return makeBridgeDecision(
      'match_cut_fallback',
      {
        cinemaCompliant: false,
        degraded: true,
        fallbackMode: 'moving_dissolve_fallback',
        reason: 'match/carry 连续性无法靠像素滤镜伪造，降级为克制动态帧柔化并保留 degraded: true 供 scene seams 修复',
      },
      input,
      opts.durationSeconds,
    );
  }

  // 风格化转场仅在镜头显式声明且显式放行时触发，绝不作为默认兜底。
  const explicitStylized =
    effects.stylizedOptIn ?? (opts.allowStylizedTransitions ? effects.stylizedDeclared : undefined);
  if (mode === 'auto' && explicitStylized) {
    return makeBridgeDecision(
      explicitStylized,
      {
        cinemaCompliant: false,
        degraded: false,
        fallbackMode: explicitStylized,
        reason: `已显式启用镜头声明的风格化转场 ${explicitStylized}`,
      },
      input,
      opts.durationSeconds,
    );
  }

  if (mode === 'dissolve') {
    return makeBridgeDecision(
      'soft_dissolve',
      {
        cinemaCompliant: true,
        degraded: false,
        fallbackMode: 'cinema_soft_dissolve',
        reason: '按 --seam-transition dissolve 执行克制动态帧柔化叠化',
      },
      input,
      opts.durationSeconds,
    );
  }

  // 默认电影级隐形剪辑派发：whip_pan / dof_push / occlusion_sweep / soft_dissolve。
  if (device === 'pan' || device === 'whip_pan' || effects.ids.has('043') || effects.ids.has('137')) {
    return makeBridgeDecision(
      'whip_pan',
      {
        cinemaCompliant: true,
        degraded: false,
        fallbackMode: 'cinema_whip_pan',
        reason: '有动机的平移甩镜（whip_pan）：动态帧方向滑移 + 水平动态模糊',
      },
      input,
      opts.durationSeconds,
    );
  }

  if (device === 'push_in' || device === 'window' || styleShift === 'window' || effects.ids.has('020')) {
    return makeBridgeDecision(
      'dof_push',
      {
        cinemaCompliant: true,
        degraded: false,
        fallbackMode: 'cinema_dof_push',
        reason: '推进穿越 / 景深拉焦（dof_push）：动态帧连续推进 + 中点柔焦回焦',
      },
      input,
      opts.durationSeconds,
    );
  }

  if (device === 'flood' || device === 'sweep' || styleShift === 'sweep' || effects.ids.has('045')) {
    return makeBridgeDecision(
      'occlusion_sweep',
      {
        cinemaCompliant: true,
        degraded: false,
        fallbackMode: 'cinema_occlusion_sweep',
        reason: '柔边遮挡 / 体积光扫过（occlusion_sweep）：柔羽化方向扫移 + 暖色体积光带',
      },
      input,
      opts.durationSeconds,
    );
  }

  return makeBridgeDecision(
    'soft_dissolve',
    {
      cinemaCompliant: true,
      degraded: false,
      fallbackMode: 'cinema_soft_dissolve',
      reason: '克制动态帧柔化叠化（soft_dissolve）：双侧真实动态帧平滑过渡',
    },
    input,
    opts.durationSeconds,
  );
}

/** 统计全片电影级转场克制告警（非阻断）：whip_pan > 3 处、soft_dissolve > 2 处时发出提示。 */
export function collectRestraintWarnings(
  decisions: readonly Pick<TransitionDecision, 'applyBridge' | 'transition_primitive'>[],
): string[] {
  let whipPanCount = 0;
  let softDissolveCount = 0;
  for (const d of decisions) {
    if (!d.applyBridge) continue;
    if (d.transition_primitive === 'whip_pan') whipPanCount++;
    else if (d.transition_primitive === 'soft_dissolve') softDissolveCount++;
  }
  const warnings: string[] = [];
  if (whipPanCount > MaxCinemaWhipPanPerFilm) {
    warnings.push(
      `电影剪辑克制提示：全片 whip_pan 甩镜转场共 ${whipPanCount} 处（建议 ≤ ${MaxCinemaWhipPanPerFilm} 处），过多甩镜会削弱视觉节奏感`,
    );
  }
  if (softDissolveCount > MaxCinemaSoftDissolvePerFilm) {
    warnings.push(
      `电影剪辑克制提示：全片 soft_dissolve 柔化叠化共 ${softDissolveCount} 处（建议 ≤ ${MaxCinemaSoftDissolvePerFilm} 处），建议优先通过 scene seams 在镜头内衔接`,
    );
  }
  return warnings;
}
