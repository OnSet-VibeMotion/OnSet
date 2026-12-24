import { goRound } from '../gofmt';
import { type StyleDNA, StyleDNASchemaVersion } from './types';

type ObjectValue = Record<string, unknown>;
type Shot = StyleDNA['shots'][number];
type Cut = StyleDNA['transitions']['cuts'][number];

const easings = [
  'cubic-bezier(0.7, 0, 0.84, 0)',
  'cubic-bezier(0.16, 1, 0.3, 1)',
  'cubic-bezier(0.22, 1, 0.36, 1)',
] as const;
const directions = ['static', 'left', 'right', 'up', 'down', 'mixed'] as const;
const motionLevels = ['static', 'gentle', 'kinetic', 'whip'] as const;
const seamTypes = ['none', 'hard_cut', 'soft_dissolve', 'flash_cut', 'whip_or_motion_cut'] as const;
const cutTypes = ['hard_cut', 'soft_dissolve', 'flash_cut', 'whip_or_motion_cut'] as const;

function object(value: unknown, where: string): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where} 必须是对象`);
  return value as ObjectValue;
}

function text(value: unknown, where: string, empty = false): string {
  if (
    typeof value !== 'string' ||
    (!empty && value.trim() === '') ||
    [...value].length > 1024 ||
    /[\x00-\x1f\x7f]/.test(value)
  ) {
    throw new Error(`${where} 必须是非空的单行文本`);
  }
  return value;
}

function number(value: unknown, where: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new Error(`${where} 必须是 ${min}..${max} 内的有限数字`);
  return value + 0;
}

function integer(value: unknown, where: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max)
    throw new Error(`${where} 必须是 ${min}..${max} 内的整数`);
  return value as number;
}

function boolean(value: unknown, where: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${where} 必须是布尔值`);
  return value;
}

function choice<T extends string>(value: unknown, values: readonly T[], where: string): T {
  if (typeof value !== 'string' || !values.includes(value as T))
    throw new Error(`${where} 必须是 ${values.join(' / ')}`);
  return value as T;
}

function hex(value: unknown, where: string): string {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/.test(value)) throw new Error(`${where} 必须是小写 #rrggbb 颜色`);
  return value;
}

function vector(value: unknown, where: string, min = -Infinity, max = Infinity): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) throw new Error(`${where} 必须有三项`);
  return value.map((item, index) => number(item, `${where}[${index}]`, min, max)) as [number, number, number];
}

function pair(value: unknown, where: string): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) throw new Error(`${where} 必须有两项`);
  return value.map((item, index) => number(item, `${where}[${index}]`, -1, 1)) as [number, number];
}

function artifactPath(value: unknown, where: string): string {
  const file = text(value, where, true);
  if (file === '') return '';
  if (file !== file.trim() || !/^[a-z0-9][a-z0-9/_-]*\.png$/.test(file) || file.split('/').includes('..')) {
    throw new Error(`${where} 必须是安全的相对 PNG 路径或空字符串`);
  }
  return file;
}

function shotMotion(value: unknown, where: string): Shot['motion'] {
  const v = object(value, where);
  return {
    level: choice(v.level, motionLevels, `${where}.level`),
    energy: number(v.energy, `${where}.energy`, 0, 1),
    entranceWindowSec: number(v.entranceWindowSec, `${where}.entranceWindowSec`, 0),
    exitWindowSec: number(v.exitWindowSec, `${where}.exitWindowSec`, 0),
    dominantDirection: choice(v.dominantDirection, directions, `${where}.dominantDirection`),
    centerOfMassDrift: pair(v.centerOfMassDrift, `${where}.centerOfMassDrift`),
    easing: choice(v.easing, easings, `${where}.easing`),
    peakFrame: integer(v.peakFrame, `${where}.peakFrame`),
  };
}

function parsePalette(value: unknown): StyleDNA['palette'] {
  const v = object(value, 'palette');
  if (!Array.isArray(v.swatches) || v.swatches.length < 1 || v.swatches.length > 64)
    throw new Error('palette.swatches 必须包含 1..64 项');
  return {
    background: hex(v.background, 'palette.background'),
    surface: hex(v.surface, 'palette.surface'),
    primary: hex(v.primary, 'palette.primary'),
    secondary: hex(v.secondary, 'palette.secondary'),
    accent: hex(v.accent, 'palette.accent'),
    ink: hex(v.ink, 'palette.ink'),
    inkMuted: hex(v.inkMuted, 'palette.inkMuted'),
    mood: choice(v.mood, ['dark', 'light'] as const, 'palette.mood'),
    contrastRatio: number(v.contrastRatio, 'palette.contrastRatio', 1, 21.001),
    swatches: v.swatches.map((item, index) => {
      const swatch = object(item, `palette.swatches[${index}]`);
      return {
        hex: hex(swatch.hex, `palette.swatches[${index}].hex`),
        share: number(swatch.share, `palette.swatches[${index}].share`, 0, 1),
        oklab: vector(swatch.oklab, `palette.swatches[${index}].oklab`, -1, 1),
      };
    }),
  };
}

function parseAudio(value: unknown): NonNullable<StyleDNA['cadence']['audioEnergyProfile']> {
  const v = object(value, 'cadence.audioEnergyProfile');
  return {
    rmsDb: number(v.rmsDb, 'cadence.audioEnergyProfile.rmsDb', -120, 120),
    dynamicRangeDb: number(v.dynamicRangeDb, 'cadence.audioEnergyProfile.dynamicRangeDb', 0, 240),
    onsetRatePerSec: number(v.onsetRatePerSec, 'cadence.audioEnergyProfile.onsetRatePerSec', 0),
  };
}

function parseCadence(value: unknown): StyleDNA['cadence'] {
  const v = object(value, 'cadence');
  return {
    shotCount: integer(v.shotCount, 'cadence.shotCount', 1),
    avgShotSec: number(v.avgShotSec, 'cadence.avgShotSec', 0),
    medianShotSec: number(v.medianShotSec, 'cadence.medianShotSec', 0),
    minShotSec: number(v.minShotSec, 'cadence.minShotSec', 0),
    maxShotSec: number(v.maxShotSec, 'cadence.maxShotSec', 0),
    cutsPerMinute: number(v.cutsPerMinute, 'cadence.cutsPerMinute', 0),
    pacing: choice(v.pacing, ['fast', 'medium', 'measured'] as const, 'cadence.pacing'),
    ...(v.bpmHint !== undefined ? { bpmHint: number(v.bpmHint, 'cadence.bpmHint', 1, 1000) } : {}),
    ...(v.audioEnergyProfile !== undefined ? { audioEnergyProfile: parseAudio(v.audioEnergyProfile) } : {}),
  };
}

function parseLayout(value: unknown): StyleDNA['layout'] {
  const v = object(value, 'layout');
  const zone = object(v.safeZone, 'layout.safeZone');
  return {
    topInk: number(v.topInk, 'layout.topInk', 0, 1),
    centerInk: number(v.centerInk, 'layout.centerInk', 0, 1),
    bottomInk: number(v.bottomInk, 'layout.bottomInk', 0, 1),
    letterboxDetected: boolean(v.letterboxDetected, 'layout.letterboxDetected'),
    safeZone: {
      top: number(zone.top, 'layout.safeZone.top', 0, 1),
      right: number(zone.right, 'layout.safeZone.right', 0, 1),
      bottom: number(zone.bottom, 'layout.safeZone.bottom', 0, 1),
      left: number(zone.left, 'layout.safeZone.left', 0, 1),
    },
  };
}

function parseShot(value: unknown, index: number): Shot {
  const where = `shots[${index}]`;
  const v = object(value, where);
  if (!Array.isArray(v.paletteHex) || v.paletteHex.length < 1 || v.paletteHex.length > 32)
    throw new Error(`${where}.paletteHex 必须包含 1..32 项`);
  return {
    index: integer(v.index, `${where}.index`),
    startFrame: integer(v.startFrame, `${where}.startFrame`),
    endFrame: integer(v.endFrame, `${where}.endFrame`, 1),
    startSec: number(v.startSec, `${where}.startSec`, 0),
    endSec: number(v.endSec, `${where}.endSec`, 0),
    durationSec: number(v.durationSec, `${where}.durationSec`, 0),
    paletteHex: v.paletteHex.map((item, i) => hex(item, `${where}.paletteHex[${i}]`)),
    motionLevel: choice(v.motionLevel, motionLevels, `${where}.motionLevel`),
    motion: shotMotion(v.motion, `${where}.motion`),
    seamInType: choice(v.seamInType, seamTypes, `${where}.seamInType`),
    keyframePath: artifactPath(v.keyframePath, `${where}.keyframePath`),
    burstPath: artifactPath(v.burstPath, `${where}.burstPath`),
    seamSheetPath: artifactPath(v.seamSheetPath, `${where}.seamSheetPath`),
  };
}

function parseCut(value: unknown, index: number): Cut {
  const where = `transitions.cuts[${index}]`;
  const v = object(value, where);
  return {
    atFrame: integer(v.atFrame, `${where}.atFrame`, 1),
    atSec: number(v.atSec, `${where}.atSec`, 0),
    type: choice(v.type, cutTypes, `${where}.type`),
    score: number(v.score, `${where}.score`, 0),
    seamSheetPath: artifactPath(v.seamSheetPath, `${where}.seamSheetPath`),
  };
}

function checkTimeline(dna: StyleDNA): void {
  const equal = (actual: number, expected: number, where: string): void => {
    if (actual !== expected) throw new Error(`${where} 与帧时间轴不一致（应为 ${expected}）`);
  };
  const [numText, denText] = dna.source.fpsRational.split('/');
  const num = Number(numText);
  const den = Number(denText);
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den)) throw new Error('source.fpsRational 超出安全整数范围');
  const fps = num / den;
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('source.fpsRational 无法换算为有效帧率');
  const floor6 = (value: number): number => Math.floor((value + 1e-10) * 1e6) / 1e6 + 0;
  const seconds = (frame: number): number => floor6(frame / fps);
  equal(dna.source.fps, goRound(fps * 1e6) / 1e6 + 0, 'source.fps');
  equal(dna.source.durationSec, seconds(dna.source.frameCount), 'source.durationSec');
  if (dna.cadence.shotCount !== dna.shots.length) throw new Error('cadence.shotCount 与 shots 数量不一致');
  dna.shots.forEach((shot, index) => {
    if (
      shot.index !== index ||
      shot.endFrame <= shot.startFrame ||
      shot.startFrame !== (index === 0 ? 0 : dna.shots[index - 1]!.endFrame)
    ) {
      throw new Error(`shots[${index}] 的帧区间不连续`);
    }
    equal(shot.startSec, seconds(shot.startFrame), `shots[${index}].startSec`);
    equal(shot.endSec, seconds(shot.endFrame), `shots[${index}].endSec`);
    equal(shot.durationSec, seconds(shot.endFrame - shot.startFrame), `shots[${index}].durationSec`);
    const cut = index === 0 ? undefined : dna.transitions.cuts[index - 1];
    if (shot.seamInType !== (cut?.type ?? 'none') || (index > 0 && cut?.atFrame !== shot.startFrame))
      throw new Error(`shots[${index}] 与切点不一致`);
    if (cut) equal(cut.atSec, seconds(cut.atFrame), `transitions.cuts[${index - 1}].atSec`);
  });
  if (
    dna.shots.at(-1)?.endFrame !== dna.source.frameCount ||
    dna.transitions.cuts.length !== Math.max(0, dna.shots.length - 1)
  ) {
    throw new Error('镜头末尾或切点数量与 source.frameCount 不一致');
  }
  for (const type of cutTypes) {
    if (dna.transitions[type] !== dna.transitions.cuts.filter((cut) => cut.type === type).length)
      throw new Error(`transitions.${type} 计数不一致`);
  }
  const durations = dna.shots.map((shot) => shot.durationSec);
  const sorted = [...durations].sort((a, b) => a - b);
  const average = durations.reduce((sum, value) => sum + value, 0) / durations.length;
  const total = durations.reduce((sum, value) => sum + value, 0);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[middle]! : floor6((sorted[middle - 1]! + sorted[middle]!) / 2);
  equal(dna.cadence.avgShotSec, floor6(average), 'cadence.avgShotSec');
  equal(dna.cadence.medianShotSec, median, 'cadence.medianShotSec');
  equal(dna.cadence.minShotSec, sorted[0]!, 'cadence.minShotSec');
  equal(dna.cadence.maxShotSec, sorted.at(-1)!, 'cadence.maxShotSec');
  equal(
    dna.cadence.cutsPerMinute,
    total > 0 ? floor6((Math.max(0, dna.shots.length - 1) * 60) / total) : 0,
    'cadence.cutsPerMinute',
  );
  const pacing = average < 1.6 ? 'fast' : average < 4 ? 'medium' : 'measured';
  if (dna.cadence.pacing !== pacing) throw new Error(`cadence.pacing 与镜头时长不一致（应为 ${pacing}）`);
}

/** Validate untrusted JSON and rebuild the schema, dropping every unknown field. */
export function parseStyleDNA(value: unknown): StyleDNA {
  const raw = object(value, 'Style DNA');
  if (raw.schema_version !== StyleDNASchemaVersion) throw new Error('schema_version 必须是 1');
  if (raw.source_assets_copied !== false) throw new Error('source_assets_copied 必须是 false');
  const source = object(raw.source, 'source');
  if (typeof source.fpsRational !== 'string' || !/^[1-9][0-9]*\/[1-9][0-9]*$/.test(source.fpsRational))
    throw new Error('source.fpsRational 无效');
  if (typeof source.aspect !== 'string' || !/^[1-9][0-9]*:[1-9][0-9]*$/.test(source.aspect))
    throw new Error('source.aspect 无效');
  if (!Array.isArray(raw.shots) || raw.shots.length < 1) throw new Error('shots 不能为空');
  const transitions = object(raw.transitions, 'transitions');
  if (!Array.isArray(transitions.cuts)) throw new Error('transitions.cuts 必须是数组');
  const motion = object(raw.motion, 'motion');
  const typography = object(raw.typography, 'typography');
  const dna: StyleDNA = {
    schema_version: StyleDNASchemaVersion,
    source_assets_copied: false,
    source: {
      filename: text(source.filename, 'source.filename'),
      width: integer(source.width, 'source.width', 1),
      height: integer(source.height, 'source.height', 1),
      fps: number(source.fps, 'source.fps', 0.000001),
      fpsRational: source.fpsRational,
      durationSec: number(source.durationSec, 'source.durationSec', 0),
      frameCount: integer(source.frameCount, 'source.frameCount', 1),
      aspect: source.aspect,
      hasAudio: boolean(source.hasAudio, 'source.hasAudio'),
    },
    palette: parsePalette(raw.palette),
    cadence: parseCadence(raw.cadence),
    motion: {
      averageEnergy: number(motion.averageEnergy, 'motion.averageEnergy', 0, 1),
      dominantDirection: choice(motion.dominantDirection, directions, 'motion.dominantDirection'),
      recommendedEasing: choice(motion.recommendedEasing, easings, 'motion.recommendedEasing'),
      entranceWindowSec: number(motion.entranceWindowSec, 'motion.entranceWindowSec', 0),
      exitWindowSec: number(motion.exitWindowSec, 'motion.exitWindowSec', 0),
    },
    transitions: {
      hard_cut: integer(transitions.hard_cut, 'transitions.hard_cut'),
      soft_dissolve: integer(transitions.soft_dissolve, 'transitions.soft_dissolve'),
      flash_cut: integer(transitions.flash_cut, 'transitions.flash_cut'),
      whip_or_motion_cut: integer(transitions.whip_or_motion_cut, 'transitions.whip_or_motion_cut'),
      cuts: transitions.cuts.map(parseCut),
    },
    typography: {
      captionBandPresent: boolean(typography.captionBandPresent, 'typography.captionBandPresent'),
      captionBand: choice(
        typography.captionBand,
        ['top', 'center', 'bottom', 'none'] as const,
        'typography.captionBand',
      ),
      displayWeight: choice(
        typography.displayWeight,
        ['regular', 'semibold', 'bold'] as const,
        'typography.displayWeight',
      ),
      bodyLineHeight: number(typography.bodyLineHeight, 'typography.bodyLineHeight', 0.5, 10),
    },
    layout: parseLayout(raw.layout),
    shots: raw.shots.map(parseShot),
  };
  checkTimeline(dna);
  return dna;
}
