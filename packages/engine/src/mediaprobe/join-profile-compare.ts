/**
 * 镜间过渡剖面与分镜转场契约交叉校验（纯函数，无 IO / 无 FFmpeg 依赖）。
 *
 * 将 join-profile 实测到的 joins[] 对齐到 scenes/ 的预期切点，核对声明了连续/动画转场
 * （pan / flood / push_in / carry / settle / sweep / morph / window 或显式转场 motion_effects）
 * 的边界是否意外退化为突兀硬切（hard_cut）。
 */
import { formatFixed, goRound } from '../gofmt';
import type { JoinEvent, JoinKind } from './join-profile-core';

/** 声明后不应在交界处出现整帧突兀硬切（hard_cut）的交接手法。 */
const NON_HARD_CUT_DEVICES: ReadonlySet<string> = new Set(['pan', 'flood', 'push_in', 'carry', 'settle']);

/** 声明后不应在交界处出现突兀硬切的风格切换手法（match_cut 允许干净切点）。 */
const NON_HARD_CUT_STYLE_SHIFTS: ReadonlySet<string> = new Set(['sweep', 'morph', 'window']);

/** 内置 motion-prompt 目录中明确表示连续/动画转场的编号（排除跳切/匹配切/突切 041/042/046）。 */
const BUILTIN_TRANSITION_EFFECT_IDS: ReadonlySet<string> = new Set([
  '017',
  '018',
  '019',
  '020',
  '043',
  '044',
  '045',
  '137',
  '138',
  '139',
  '140',
  '141',
  '186',
  '187',
  '188',
]);

/** 单片推荐的甩镜/快速摇移转场上限（超过时输出非阻断克制性建议）。 */
export const MaxRecommendedWhipPanCount = 3;

/** 内置 motion-prompt 目录中属于整屏套路预设（百叶窗/立方体/翻页/像素化/虹膜圈出）的编号。 */
const CHEESY_PRESET_EFFECT_IDS: ReadonlySet<string> = new Set(['138', '139', '140', '141', '188']);

const CHEESY_PRESET_SLUG_RE =
  /(?:^|[-_:])(cube|blinds|card[-_]?flip|page[-_]?flip|page[-_]?turn|flip|ripple|water[-_]?ripple|pixeli[sz]e|pixelate|iris[-_]?(?:wipe|mask|out)|star[-_]?wipe|clock[-_]?wipe)(?:$|[-_:])/i;
const WHIP_PAN_EFFECT_RE = /(?:^|[-_:])(043|whip[-_]?pan|fast[-_]?pan|whip)(?:$|[-_:])/i;

const CUSTOM_TRANSITION_SLUG_RE =
  /(?:^|[-_:])(transition|wipe|iris|whip|flip|dissolve|morph|sweep|push[-_]?in|mask[-_]?reveal|blinds|cube|page[-_]?turn|pixel(?:ate|ize)|ripple)(?:$|[-_:])/i;
const EXPLICIT_CUT_SLUG_RE = /(?:^|[-_:])(hard[-_]?cut|jump[-_]?cut|match[-_]?cut|smash[-_]?cut)(?:$|[-_:])/i;

export interface SegmentTransitionSpec {
  id: string;
  frames: number;
  /** 从上一镜头进入本镜头的交接手法（timing.enter.device）。 */
  enterDevice?: string;
  /** 从上一镜头进入本镜头的风格切换手法（timing.enter.style_shift）。 */
  enterStyleShift?: string;
  /** 镜头声明的动效标识（scene.json 的 motion_effects，例如 "motion-prompt:017"）。 */
  motionEffects?: readonly string[];
  /** 是否章节交界。 */
  crossChapter?: boolean;
  /** 显式风格化主题说明（存在时豁免整屏套路预设的克制性建议）。 */
  stylizedThemeNote?: string;
}

export interface CompareJoinsOptions {
  /** 视频帧率（用于换算 expectedSec 与默认对齐容差；默认 30）。 */
  fps?: number;
  /** 实测切点与分镜边界帧号的允许偏差（帧）；省略或 <=0 时默认约 0.25 秒（至少 4 帧）。 */
  toleranceFrames?: number;
  /** 全片存在显式风格化主题说明时可设为 true，豁免整屏预设克制性建议。 */
  stylizedTheme?: boolean;
}

export type RestraintAdvisoryCode = 'excessive_whip_pan' | 'cheesy_preset_transition';

export interface RestraintAdvisory {
  code: RestraintAdvisoryCode;
  severity: 'advisory';
  message: string;
  scenes: string[];
  effects?: string[];
}

export type BoundaryVerdict = 'matched' | 'mismatch';

export interface BoundaryComparison {
  index: number;
  from: string;
  to: string;
  expectedFrame: number;
  expectedSec: number;
  declaredDevice: string;
  declaredStyleShift?: string;
  declaredTransitionEffects?: string[];
  expectsNonHardCut: boolean;
  detectedKind: JoinKind | 'none';
  matchedJoin?: JoinEvent;
  offsetFrames?: number;
  verdict: BoundaryVerdict;
  reason?: string;
}

export interface JoinSegmentComparison {
  ok: boolean;
  toleranceFrames: number;
  totalBoundaries: number;
  declaredBoundaries: number;
  matchedCount: number;
  mismatchCount: number;
  boundaries: BoundaryComparison[];
  mismatches: BoundaryComparison[];
  unmatchedJoins: JoinEvent[];
  /** 非阻断电影级无痕剪辑克制性建议（不影响 ok 或 --strict 退出码）。 */
  advisories: RestraintAdvisory[];
}

function round3(n: number): number {
  return goRound(n * 1000) / 1000;
}

/** 判断一条 motion_effects 引用是否为应慎用的整屏 NLE/PPT 预设转场（立方体/百叶窗/翻页/波纹/像素化/虹膜等）。 */
export function isCheesyPresetTransitionEffect(ref: string): boolean {
  const norm = ref.trim().toLowerCase().replace(/^#/, '');
  if (!norm) return false;
  const parts = norm.split(':');
  if (parts.length === 1) {
    return CHEESY_PRESET_EFFECT_IDS.has(parts[0]!) || CHEESY_PRESET_SLUG_RE.test(parts[0]!);
  }
  const [source, id] = parts;
  if (source === 'motion-prompt' && CHEESY_PRESET_EFFECT_IDS.has(id!)) return true;
  return CHEESY_PRESET_SLUG_RE.test(id!) || CHEESY_PRESET_SLUG_RE.test(norm);
}

function isWhipOrFastPanBoundary(seg: SegmentTransitionSpec): boolean {
  if ((seg.enterDevice ?? '').trim() === 'pan') return true;
  return (seg.motionEffects ?? []).some((raw) => WHIP_PAN_EFFECT_RE.test(raw.trim().toLowerCase()));
}

function collectRestraintAdvisories(
  segments: readonly SegmentTransitionSpec[],
  stylizedTheme: boolean,
): RestraintAdvisory[] {
  const advisories: RestraintAdvisory[] = [];
  const whipPanScenes: string[] = [];
  const cheesyScenes: string[] = [];
  const cheesyEffects = new Set<string>();

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (i > 0 && isWhipOrFastPanBoundary(seg)) whipPanScenes.push(seg.id);
    if (!stylizedTheme && !(seg.stylizedThemeNote ?? '').trim()) {
      const hits = (seg.motionEffects ?? []).filter((raw) => isCheesyPresetTransitionEffect(raw));
      if (hits.length > 0) {
        cheesyScenes.push(seg.id);
        for (const h of hits) cheesyEffects.add(h.trim());
      }
    }
  }

  if (whipPanScenes.length > MaxRecommendedWhipPanCount) {
    advisories.push({
      code: 'excessive_whip_pan',
      severity: 'advisory',
      message: `全片声明了 ${whipPanScenes.length} 处甩镜/快速摇移转场（建议 <= ${MaxRecommendedWhipPanCount} 处，涉及 ${whipPanScenes.join('、')}）：优先使用无痕硬切、匹配剪辑或前景遮挡划过以保持电影克制感`,
      scenes: whipPanScenes,
    });
  }
  if (cheesyScenes.length > 0) {
    const effects = [...cheesyEffects];
    advisories.push({
      code: 'cheesy_preset_transition',
      severity: 'advisory',
      message: `未附显式风格化主题说明却声明了整屏套路预设转场（${effects.join('、')}，涉及 ${cheesyScenes.join('、')}）：建议改用无痕剪辑原语（matchAnchor / occlusionPass / dofPushThrough / whipPan）`,
      scenes: cheesyScenes,
      effects,
    });
  }
  return advisories;
}

/** 判断一条 motion_effects 引用是否为非硬切型显式转场动效。 */
export function isTransitionMotionEffect(ref: string): boolean {
  const norm = ref.trim().toLowerCase().replace(/^#/, '');
  if (!norm) return false;
  if (EXPLICIT_CUT_SLUG_RE.test(norm)) return false;
  const parts = norm.split(':');
  if (parts.length === 1) {
    if (BUILTIN_TRANSITION_EFFECT_IDS.has(parts[0]!)) return true;
    return CUSTOM_TRANSITION_SLUG_RE.test(parts[0]!);
  }
  const [source, id] = parts;
  if (source === 'motion-prompt' && BUILTIN_TRANSITION_EFFECT_IDS.has(id!)) return true;
  return CUSTOM_TRANSITION_SLUG_RE.test(id!) || CUSTOM_TRANSITION_SLUG_RE.test(norm);
}

function boundaryTransitionEffects(next: SegmentTransitionSpec): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of next.motionEffects ?? []) {
    const ref = raw.trim();
    if (!ref || seen.has(ref) || !isTransitionMotionEffect(ref)) continue;
    seen.add(ref);
    out.push(ref);
  }
  return out;
}

function joinDistanceToFrame(join: JoinEvent, frame: number): number {
  if (frame >= join.startFrame && frame <= join.endFrame) return 0;
  return frame < join.startFrame ? join.startFrame - frame : frame - join.endFrame;
}

function joinOffsetFromFrame(join: JoinEvent, frame: number): number {
  if (frame >= join.startFrame && frame <= join.endFrame) return 0;
  return frame < join.startFrame ? join.startFrame - frame : join.endFrame - frame;
}

function describeDeclaration(device: string, styleShift: string, effects: readonly string[]): string {
  const parts: string[] = [];
  if (device) parts.push(`device=${device}`);
  if (styleShift) parts.push(`style_shift=${styleShift}`);
  if (effects.length > 0) parts.push(`motion_effects=[${effects.join(', ')}]`);
  return parts.join(' + ') || 'transition';
}

/**
 * 将 join-profile 检测到的 joins[] 与分镜预期边界、声明交接及转场动效进行交叉对齐校验。
 *
 * 判定规则：
 * - 声明了 pan / flood / push_in / carry / settle、style_shift in {sweep, morph, window}
 *   或显式转场 motion_effects 的边界，若在容差窗口内实测为 hard_cut，则标记为 mismatch；
 * - 实测为 soft_join 或无突变（none，视觉连续跨镜）视为 matched；
 * - 未声明交接或声明 match / match_cut 的边界允许 hard_cut / soft_join / none。
 */
export function compareJoinsAgainstSegments(
  joins: readonly JoinEvent[],
  segments: readonly SegmentTransitionSpec[],
  opts: CompareJoinsOptions = {},
): JoinSegmentComparison {
  const fps = opts.fps && opts.fps > 0 ? opts.fps : 30;
  const toleranceFrames =
    opts.toleranceFrames !== undefined && opts.toleranceFrames > 0
      ? Math.trunc(opts.toleranceFrames)
      : Math.max(4, goRound(fps * 0.25));

  interface ExpectedBoundary {
    index: number;
    from: string;
    to: string;
    expectedFrame: number;
    expectedSec: number;
    declaredDevice: string;
    declaredStyleShift: string;
    declaredTransitionEffects: string[];
    expectsNonHardCut: boolean;
  }

  const expected: ExpectedBoundary[] = [];
  let cursor = 0;
  for (let i = 0; i + 1 < segments.length; i++) {
    const prev = segments[i]!;
    const next = segments[i + 1]!;
    cursor += Math.max(0, goRound(prev.frames));
    const declaredDevice = (next.enterDevice ?? '').trim();
    const declaredStyleShift = (next.enterStyleShift ?? '').trim();
    const declaredTransitionEffects = boundaryTransitionEffects(next);
    const expectsNonHardCut =
      declaredStyleShift === 'match_cut'
        ? declaredTransitionEffects.length > 0
        : NON_HARD_CUT_DEVICES.has(declaredDevice) ||
          NON_HARD_CUT_STYLE_SHIFTS.has(declaredStyleShift) ||
          declaredTransitionEffects.length > 0;

    expected.push({
      index: i + 1,
      from: prev.id,
      to: next.id,
      expectedFrame: cursor,
      expectedSec: round3(cursor / fps),
      declaredDevice,
      declaredStyleShift,
      declaredTransitionEffects,
      expectsNonHardCut,
    });
  }

  // 全局最近邻一对一匹配（距离最小优先；同距时若边界期望非硬切则优先暴露 hard_cut，避免被邻近软脉冲掩盖）。
  const candidates: Array<{
    boundaryIdx: number;
    joinIdx: number;
    dist: number;
    midDist: number;
    hardCutPenalty: number;
  }> = [];
  for (let bIdx = 0; bIdx < expected.length; bIdx++) {
    const b = expected[bIdx]!;
    for (let jIdx = 0; jIdx < joins.length; jIdx++) {
      const j = joins[jIdx]!;
      const dist = joinDistanceToFrame(j, b.expectedFrame);
      if (dist > toleranceFrames) continue;
      const mid = (j.startFrame + j.endFrame) / 2;
      const hardCutPenalty = b.expectsNonHardCut && j.kind === 'hard_cut' ? 0 : 1;
      candidates.push({
        boundaryIdx: bIdx,
        joinIdx: jIdx,
        dist,
        midDist: Math.abs(mid - b.expectedFrame),
        hardCutPenalty,
      });
    }
  }
  candidates.sort(
    (a, b) =>
      a.dist - b.dist ||
      a.hardCutPenalty - b.hardCutPenalty ||
      a.midDist - b.midDist ||
      a.boundaryIdx - b.boundaryIdx ||
      a.joinIdx - b.joinIdx,
  );

  const matchedJoinByBoundary = new Map<number, JoinEvent>();
  const usedJoinIndices = new Set<number>();
  for (const c of candidates) {
    if (matchedJoinByBoundary.has(c.boundaryIdx) || usedJoinIndices.has(c.joinIdx)) continue;
    matchedJoinByBoundary.set(c.boundaryIdx, joins[c.joinIdx]!);
    usedJoinIndices.add(c.joinIdx);
  }

  const boundaries: BoundaryComparison[] = [];
  const mismatches: BoundaryComparison[] = [];
  let declaredBoundaries = 0;

  for (let bIdx = 0; bIdx < expected.length; bIdx++) {
    const b = expected[bIdx]!;
    if (b.declaredDevice !== '' || b.declaredStyleShift !== '' || b.declaredTransitionEffects.length > 0) {
      declaredBoundaries++;
    }
    const matched = matchedJoinByBoundary.get(bIdx);
    const detectedKind: JoinKind | 'none' = matched ? matched.kind : 'none';
    const isMismatch = b.expectsNonHardCut && detectedKind === 'hard_cut';
    const verdict: BoundaryVerdict = isMismatch ? 'mismatch' : 'matched';
    const reason = isMismatch
      ? `${b.from} → ${b.to}（第 ${b.expectedFrame} 帧 / ${formatFixed(b.expectedSec, 3)}s）声明了 ${describeDeclaration(b.declaredDevice, b.declaredStyleShift, b.declaredTransitionEffects)}，但实测为突兀硬切（hard_cut，delta=${formatFixed(matched!.deltaBeforeAfter, 3)}）`
      : undefined;

    const entry: BoundaryComparison = {
      index: b.index,
      from: b.from,
      to: b.to,
      expectedFrame: b.expectedFrame,
      expectedSec: b.expectedSec,
      declaredDevice: b.declaredDevice,
      ...(b.declaredStyleShift ? { declaredStyleShift: b.declaredStyleShift } : {}),
      ...(b.declaredTransitionEffects.length > 0 ? { declaredTransitionEffects: b.declaredTransitionEffects } : {}),
      expectsNonHardCut: b.expectsNonHardCut,
      detectedKind,
      ...(matched ? { matchedJoin: matched, offsetFrames: joinOffsetFromFrame(matched, b.expectedFrame) } : {}),
      verdict,
      ...(reason ? { reason } : {}),
    };
    boundaries.push(entry);
    if (isMismatch) mismatches.push(entry);
  }

  const unmatchedJoins = joins.filter((_, idx) => !usedJoinIndices.has(idx));
  const advisories = collectRestraintAdvisories(segments, Boolean(opts.stylizedTheme));
  return {
    ok: mismatches.length === 0,
    toleranceFrames,
    totalBoundaries: boundaries.length,
    declaredBoundaries,
    matchedCount: boundaries.length - mismatches.length,
    mismatchCount: mismatches.length,
    boundaries,
    mismatches,
    unmatchedJoins,
    advisories,
  };
}
