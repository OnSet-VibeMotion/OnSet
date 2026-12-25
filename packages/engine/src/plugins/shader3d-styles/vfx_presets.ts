/**
 * 声明式 3D 程序化特效原语（onset-fx/vfx-primitives.js）与无闪烁环境色阶扩散（onset-fx/env-spread.js）
 * 的 TypeScript Schema 校验与目录检索辅助接口。
 *
 * 设计参考：Apache-2.0 `SunneV/Eteru-ThreeJS-VFX` 与 MIT `xikhar/pixelcore v0.3.0`。
 * 保持 0 新工具进入 CompactCoreOps（+0 B 紧凑 MCP 核心预算）。
 */

export const VFX_PRIMITIVE_KINDS = [
  'energy-ring',
  'ember-spark',
  'frost-crystal',
  'shockwave-ground',
  'volumetric-mist',
] as const;

export type VfxPrimitiveKind = (typeof VFX_PRIMITIVE_KINDS)[number];

export interface VfxPresetSpec {
  kind: VfxPrimitiveKind;
  seed: number;
  palette: string[];
  intensity: number;
  duration: number;
  loop: boolean;
  scale?: number;
  position?: [number, number, number];
  count?: number;
  /** Optional offline mix cue; rendering never plays audio itself. */
  soundCue?: string;
}

export interface VfxPrimitiveCatalogEntry {
  kind: VfxPrimitiveKind;
  cn: string;
  en: string;
  summary: string;
  default_palette: readonly string[];
  default_duration: number;
}

export const VFX_PRIMITIVE_CATALOG: readonly VfxPrimitiveCatalogEntry[] = [
  {
    kind: 'energy-ring',
    cn: '能量光环脉冲',
    en: 'Energy Ring Pulse',
    summary: '双层同心能量脉冲环与轨道弧光微粒，适用于能量聚焦、科技揭示与状态切换。',
    default_palette: ['#38bdf8', '#818cf8', '#f0f9ff'],
    default_duration: 2.2,
  },
  {
    kind: 'ember-spark',
    cn: '火焰星尘爆发',
    en: 'Ember & Stardust Spark',
    summary: '确定性种子驱动的螺旋上升火焰火星与星尘爆发粒子群，乱序 seek 零漂移。',
    default_palette: ['#ff5400', '#ff9f1c', '#ffe699'],
    default_duration: 2.4,
  },
  {
    kind: 'frost-crystal',
    cn: '冰霜结晶扩散',
    en: 'Frost Crystal Growth',
    summary: '程序化六棱冰晶簇与冰霜底盘径向凝结生长原语，自带菲涅尔冰面边缘高光。',
    default_palette: ['#7dd3fc', '#bae6fd', '#f8fafc'],
    default_duration: 2.6,
  },
  {
    kind: 'shockwave-ground',
    cn: '地表光波冲击',
    en: 'Ground Shockwave Ring',
    summary: '地表扩散双层冲击波环配合确定性抛物线碎石溅射，适合重击与转场落地。',
    default_palette: ['#f59e0b', '#fb7185', '#fef3c7'],
    default_duration: 1.8,
  },
  {
    kind: 'volumetric-mist',
    cn: '层状漂移体积雾',
    en: 'Layered Volumetric Mist',
    summary: '多深度交错柔和体积雾层与无缝周期漂移，无硬边裁切，烘托场景氛围景深。',
    default_palette: ['#94a3b8', '#cbd5e1', '#e2e8f0'],
    default_duration: 4.0,
  },
];

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

/** 严格校验一条声明式 VfxPresetSpec，返回标准化副本；格式非法时抛出清晰中文错误。 */
export function validateVfxSpec(raw: unknown): VfxPresetSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('VfxPresetSpec 必须是 JSON 对象');
  }
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind;
  if (typeof kind !== 'string' || !(VFX_PRIMITIVE_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`未知 3D 特效原语 kind="${String(kind)}"（可选：${VFX_PRIMITIVE_KINDS.join(', ')}）`);
  }
  const entry = VFX_PRIMITIVE_CATALOG.find((e) => e.kind === kind)!;

  const seed = obj.seed === undefined ? 1337 : Number(obj.seed);
  if (!Number.isInteger(seed) || seed < 0) {
    throw new Error(`VfxPresetSpec.seed 必须是非负整数，收到 ${String(obj.seed)}`);
  }

  let palette: string[];
  if (obj.palette === undefined) {
    palette = [...entry.default_palette];
  } else if (!Array.isArray(obj.palette) || obj.palette.length < 2 || obj.palette.length > 4) {
    throw new Error('VfxPresetSpec.palette 必须是 2–4 个 #RRGGBB 色值组成的数组');
  } else {
    palette = obj.palette.map((c) => {
      if (typeof c !== 'string' || !HEX_COLOR_RE.test(c.trim())) {
        throw new Error(`VfxPresetSpec.palette 包含非法色值 "${String(c)}"（需 #RRGGBB）`);
      }
      return c.trim();
    });
  }

  const intensity = obj.intensity === undefined ? 1.0 : Number(obj.intensity);
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 3) {
    throw new Error(`VfxPresetSpec.intensity 必须在 [0, 3] 范围内，收到 ${String(obj.intensity)}`);
  }

  const duration = obj.duration === undefined ? entry.default_duration : Number(obj.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`VfxPresetSpec.duration 必须是大于 0 的秒数，收到 ${String(obj.duration)}`);
  }

  const loop = obj.loop === undefined ? true : Boolean(obj.loop);
  const result: VfxPresetSpec = { kind: kind as VfxPrimitiveKind, seed, palette, intensity, duration, loop };

  if (obj.scale !== undefined) {
    const scale = Number(obj.scale);
    if (!Number.isFinite(scale) || scale <= 0) throw new Error(`VfxPresetSpec.scale 必须大于 0`);
    result.scale = scale;
  }
  if (obj.position !== undefined) {
    if (!Array.isArray(obj.position) || obj.position.length !== 3 || !obj.position.every((n) => Number.isFinite(n))) {
      throw new Error('VfxPresetSpec.position 必须是长度为 3 的有限数字数组');
    }
    result.position = [Number(obj.position[0]), Number(obj.position[1]), Number(obj.position[2])];
  }
  if (obj.count !== undefined) {
    const count = Number(obj.count);
    if (!Number.isInteger(count) || count < 4 || count > 256) {
      throw new Error('VfxPresetSpec.count 必须是 4–256 之间的整数');
    }
    result.count = count;
  }
  if (obj.soundCue !== undefined) {
    if (typeof obj.soundCue !== 'string' || !obj.soundCue.trim()) {
      throw new Error('VfxPresetSpec.soundCue 必须是非空字符串');
    }
    result.soundCue = obj.soundCue.trim();
  }
  return result;
}

/** 列出全部声明式 3D 程序化特效原语目录。 */
export function listVfxPrimitives(): VfxPrimitiveCatalogEntry[] {
  return VFX_PRIMITIVE_CATALOG.map((e) => ({ ...e, default_palette: [...e.default_palette] }));
}
