import type { ClonePlan } from './clone_types';
import { floor6 } from './cuts';

type RecordValue = Record<string, unknown>;

function object(value: unknown, where: string): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where} 必须是对象`);
  return value as RecordValue;
}

function num(value: unknown, where: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new Error(`${where} 必须是 ${min}..${max} 内的有限数字`);
  return value;
}

function text(value: unknown, where: string, empty = false): string {
  if (
    typeof value !== 'string' ||
    (!empty && !value.trim()) ||
    [...value].length > 4096 ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)
  )
    throw new Error(`${where} 必须是安全文本`);
  return value;
}

function hex(value: unknown, where: string): string {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/.test(value)) throw new Error(`${where} 必须是小写 #rrggbb`);
  return value;
}

function choice<T extends string>(value: unknown, values: readonly T[], where: string): T {
  if (typeof value !== 'string' || !values.includes(value as T)) throw new Error(`${where} 枚举值无效`);
  return value as T;
}

function palette(value: unknown): void {
  const p = object(value, 'palette');
  for (const key of ['background', 'surface', 'primary', 'secondary', 'accent', 'ink', 'inkMuted'])
    hex(p[key], `palette.${key}`);
  choice(p.mood, ['dark', 'light'] as const, 'palette.mood');
  num(p.contrastRatio, 'palette.contrastRatio', 1, 21.001);
  if (!Array.isArray(p.swatches) || p.swatches.length < 1 || p.swatches.length > 64)
    throw new Error('palette.swatches 必须包含 1..64 项');
  p.swatches.forEach((item, index) => {
    const swatch = object(item, `palette.swatches[${index}]`);
    hex(swatch.hex, `palette.swatches[${index}].hex`);
    num(swatch.share, `palette.swatches[${index}].share`, 0, 1);
    if (!Array.isArray(swatch.oklab) || swatch.oklab.length !== 3) throw new Error('palette swatch OKLab 必须有三项');
    swatch.oklab.forEach((v, i) => num(v, `palette.swatches[${index}].oklab[${i}]`, -1, 1));
  });
}

function validatePaletteAndBrand(plan: RecordValue): void {
  palette(plan.palette);
  const wcag = object(plan.wcagContrast, 'wcagContrast');
  num(wcag.ratio, 'wcagContrast.ratio', 1, 21.001);
  if (wcag.minimum !== 4.5 || typeof wcag.passed !== 'boolean' || typeof wcag.adjusted !== 'boolean')
    throw new Error('wcagContrast 字段无效');
  if (plan.brandKit !== undefined) {
    const brand = object(plan.brandKit, 'brandKit');
    if (brand.name !== undefined) text(brand.name, 'brandKit.name');
    if (brand.font !== undefined) text(brand.font, 'brandKit.font');
  }
  if (plan.timing !== undefined) {
    const timing = object(plan.timing, 'timing');
    if (timing.source !== 'voice.srt' || timing.wordAnchored !== true) throw new Error('timing 来源无效');
    num(timing.cadenceScale, 'timing.cadenceScale', 0.000001);
  }
}

function validateCanvas(canvasValue: unknown): void {
  const canvas = object(canvasValue, 'canvas');
  num(canvas.width, 'canvas.width', 1);
  num(canvas.height, 'canvas.height', 1);
  num(canvas.fps, 'canvas.fps', 0.000001);
  if (typeof canvas.fpsRational !== 'string' || !/^[1-9][0-9]*\/[1-9][0-9]*$/.test(canvas.fpsRational))
    throw new Error('canvas.fpsRational 无效');
  if (typeof canvas.aspect !== 'string' || !/^[1-9][0-9]*:[1-9][0-9]*$/.test(canvas.aspect))
    throw new Error('canvas.aspect 无效');
  num(canvas.totalDurationSec, 'canvas.totalDurationSec', 0.000001);
}

function validateShot(shotValue: unknown, index: number, previousEnd: number): number {
  const shot = object(shotValue, `shots[${index}]`);
  if (shot.index !== index) throw new Error(`shots[${index}].index 不连续`);
  choice(shot.anchorType, ['frame', 'srt_cue'] as const, `shots[${index}].anchorType`);
  const start = num(shot.startSec, `shots[${index}].startSec`);
  const end = num(shot.endSec, `shots[${index}].endSec`);
  const duration = num(shot.durationSec, `shots[${index}].durationSec`, 0.000001);
  if (start !== previousEnd || end <= start || Math.abs(duration * 1e6 - floor6(end - start) * 1e6) > 1)
    throw new Error(`shots[${index}] 时间轴不连续`);
  if (shot.narrationText !== undefined) text(shot.narrationText, `shots[${index}].narrationText`);
  if (shot.srtCueRange !== undefined) {
    const range = shot.srtCueRange;
    if (!Array.isArray(range) || range.length !== 2 || !Number.isInteger(range[0]) || !Number.isInteger(range[1]))
      throw new Error(`shots[${index}].srtCueRange 无效`);
    if ((range[0] as number) < 1 || (range[1] as number) < (range[0] as number))
      throw new Error(`shots[${index}].srtCueRange 无效`);
  }
  choice(shot.motionLevel, ['static', 'gentle', 'kinetic', 'whip'] as const, `shots[${index}].motionLevel`);
  text(shot.easing, `shots[${index}].easing`);
  choice(
    shot.transitionIn,
    ['none', 'hard_cut', 'soft_dissolve', 'flash_cut', 'whip_or_motion_cut'] as const,
    `shots[${index}].transitionIn`,
  );
  if (!Array.isArray(shot.paletteHex) || shot.paletteHex.length < 1 || shot.paletteHex.length > 32)
    throw new Error(`shots[${index}].paletteHex 无效`);
  shot.paletteHex.forEach((value, i) => hex(value, `shots[${index}].paletteHex[${i}]`));
  text(shot.layoutHint, `shots[${index}].layoutHint`);
  text(shot.directorPrompt, `shots[${index}].directorPrompt`);
  return end;
}

function validateSkeletons(value: unknown, shots: unknown[]): void {
  if (!Array.isArray(value) || value.length !== shots.length) throw new Error('onsetSceneSkeletons 必须与 shots 等长');
  value.forEach((item, index) => {
    const skeleton = object(item, `onsetSceneSkeletons[${index}]`);
    const shot = object(shots[index], `shots[${index}]`);
    if (skeleton.id !== `mimic-${String(index + 1).padStart(3, '0')}` || skeleton.output !== 'out.mp4')
      throw new Error(`onsetSceneSkeletons[${index}] id/output 无效`);
    if (
      skeleton.duration_seconds !== shot.durationSec ||
      skeleton.start_seconds !== shot.startSec ||
      skeleton.end_seconds !== shot.endSec
    )
      throw new Error(`onsetSceneSkeletons[${index}] 与 shot 时间不一致`);
    text(skeleton.text, `onsetSceneSkeletons[${index}].text`, true);
    text(skeleton.prompt, `onsetSceneSkeletons[${index}].prompt`);
    const canvas = object(skeleton.canvas, `onsetSceneSkeletons[${index}].canvas`);
    num(canvas.width_px, `onsetSceneSkeletons[${index}].canvas.width_px`, 1);
    num(canvas.height, `onsetSceneSkeletons[${index}].canvas.height`, 1);
    num(canvas.fps, `onsetSceneSkeletons[${index}].canvas.fps`, 0.000001);
    const design = object(skeleton.design, `onsetSceneSkeletons[${index}].design`);
    if (!Array.isArray(design.palette) || design.palette.length < 1 || design.palette.length > 32)
      throw new Error(`onsetSceneSkeletons[${index}].design.palette 无效`);
    design.palette.forEach((value, i) => hex(value, `onsetSceneSkeletons[${index}].design.palette[${i}]`));
    choice(
      design.motion_level,
      ['static', 'gentle', 'kinetic', 'whip'] as const,
      `onsetSceneSkeletons[${index}].design.motion_level`,
    );
    text(design.easing, `onsetSceneSkeletons[${index}].design.easing`);
    choice(
      design.transition_in,
      ['none', 'hard_cut', 'soft_dissolve', 'flash_cut', 'whip_or_motion_cut'] as const,
      `onsetSceneSkeletons[${index}].design.transition_in`,
    );
    text(design.layout_hint, `onsetSceneSkeletons[${index}].design.layout_hint`);
  });
}

/** Validate the public clone-plan schema and every cross-field timing invariant. */
export function parseClonePlan(value: unknown): ClonePlan {
  const plan = object(value, 'clone-plan');
  if (plan.schemaVersion !== 1 || plan.source_assets_copied !== false)
    throw new Error('clone-plan schemaVersion/source_assets_copied 无效');
  choice(plan.mode, ['clone', 'remix'] as const, 'mode');
  validateCanvas(plan.canvas);
  validatePaletteAndBrand(plan);
  if (!Array.isArray(plan.shots) || plan.shots.length < 1) throw new Error('shots 不能为空');
  let previous = 0;
  for (let index = 0; index < plan.shots.length; index++) previous = validateShot(plan.shots[index], index, previous);
  const canvas = object(plan.canvas, 'canvas');
  if (previous !== canvas.totalDurationSec) throw new Error('shots 末尾必须等于 canvas.totalDurationSec');
  validateSkeletons(plan.onsetSceneSkeletons, plan.shots);
  return plan as unknown as ClonePlan;
}
