/**
 * 连续遥测调制轨（telemetry）解析、线性插值采样与离线 DSP 调制映射。
 *
 * 设计参考 MIT 协议的 `StarKnightt/golden-line` 声景连续参数调制思路：
 * 允许镜头 `sfx-events.json` 附带逐帧归一化标量曲线（如 `cameraSpeed`、`ambientOcclusion`/`enclosure`、`energy`），
 * 离线氛围合成器在每个采样点确定性地平滑调制增益与低通/带通截止频率，确保重复渲染 SHA-256 逐字节一致。
 */

export interface SfxTelemetryTrack {
  /** 曲线步长（每多少镜头帧取一个标量值，正整数，默认 1 = 逐帧）。 */
  stride_frames?: number;
  /** 相机运动速率曲线 [0, 1]（0 静止，1 高速移动），提高气流活力、频谱亮度与音量。 */
  cameraSpeed?: number[];
  /** cameraSpeed 的 snake_case 别名（与 cameraSpeed 互斥）。 */
  camera_speed?: number[];
  /** 环境遮蔽/空间封闭度曲线 [0, 1]（0 开阔，1 紧闭），压低低通截止频率营造沉闷/贴近感。 */
  ambientOcclusion?: number[];
  /** ambientOcclusion 的 snake_case 别名（与 ambientOcclusion / enclosure 互斥）。 */
  ambient_occlusion?: number[];
  /** 空间封闭度曲线 [0, 1]（与 ambientOcclusion 语义相同，互斥）。 */
  enclosure?: number[];
  /** 画面/叙事能量曲线 [0, 1]（0.5 为中性），平滑驱动氛围声底起伏与滤波器开合。 */
  energy?: number[];
  /** 增益调制深度（dB，范围 0..18，默认 6）。 */
  gain_depth_db?: number;
  /** 截止频率调制深度（[0, 1]，默认 0.65）。 */
  cutoff_depth?: number;
}

export interface TelemetryModulation {
  /** 线性增益乘子（中性 = 1.0）。 */
  gainMultiplier: number;
  /** 滤波器截止频率乘子（中性 = 1.0；封闭度高时 < 1，高速/高能量时 > 1）。 */
  cutoffMultiplier: number;
  /** 归一化封闭度 [0, 1]，供 tonal 氛围层附加柔和低通滤波。 */
  enclosure: number;
}

const AllowedTelemetryKeys = new Set([
  'stride_frames',
  'cameraSpeed',
  'camera_speed',
  'ambientOcclusion',
  'ambient_occlusion',
  'enclosure',
  'energy',
  'gain_depth_db',
  'cutoff_depth',
]);

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function parseUnitCurve(raw: unknown, label: string): number[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`${label} 必须是非空数字数组`);
  }
  const out: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const val = raw[i];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1) {
      throw new Error(`${label}[${i}] 必须是 [0, 1] 范围内的有限数字`);
    }
    out.push(val);
  }
  return out;
}

/** 严格解析并校验 sfx-events.json 中的可选 telemetry 连续调制轨。 */
export function parseTelemetryTrack(raw: unknown, label = 'telemetry'): SfxTelemetryTrack {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${label} 必须是 JSON 对象`);
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!AllowedTelemetryKeys.has(key)) {
      throw new Error(`${label} 包含未知字段：${key}`);
    }
  }
  if (obj.cameraSpeed !== undefined && obj.camera_speed !== undefined) {
    throw new Error(`${label} 不能同时提供 cameraSpeed 与 camera_speed`);
  }
  const encKeys = ['ambientOcclusion', 'ambient_occlusion', 'enclosure'].filter((k) => obj[k] !== undefined);
  if (encKeys.length > 1) {
    throw new Error(`${label} 不能同时提供多个封闭度字段：${encKeys.join('、')}`);
  }

  const out: SfxTelemetryTrack = {};
  if (obj.stride_frames !== undefined) {
    if (typeof obj.stride_frames !== 'number' || !Number.isSafeInteger(obj.stride_frames) || obj.stride_frames < 1) {
      throw new Error(`${label}.stride_frames 必须是正整数`);
    }
    out.stride_frames = obj.stride_frames;
  }
  if (obj.gain_depth_db !== undefined) {
    if (
      typeof obj.gain_depth_db !== 'number' ||
      !Number.isFinite(obj.gain_depth_db) ||
      obj.gain_depth_db < 0 ||
      obj.gain_depth_db > 18
    ) {
      throw new Error(`${label}.gain_depth_db 必须是 [0, 18] 范围内的有限数字`);
    }
    out.gain_depth_db = obj.gain_depth_db;
  }
  if (obj.cutoff_depth !== undefined) {
    if (
      typeof obj.cutoff_depth !== 'number' ||
      !Number.isFinite(obj.cutoff_depth) ||
      obj.cutoff_depth < 0 ||
      obj.cutoff_depth > 1
    ) {
      throw new Error(`${label}.cutoff_depth 必须是 [0, 1] 范围内的有限数字`);
    }
    out.cutoff_depth = obj.cutoff_depth;
  }
  if (obj.cameraSpeed !== undefined) out.cameraSpeed = parseUnitCurve(obj.cameraSpeed, `${label}.cameraSpeed`);
  if (obj.camera_speed !== undefined) out.camera_speed = parseUnitCurve(obj.camera_speed, `${label}.camera_speed`);
  if (obj.ambientOcclusion !== undefined) {
    out.ambientOcclusion = parseUnitCurve(obj.ambientOcclusion, `${label}.ambientOcclusion`);
  }
  if (obj.ambient_occlusion !== undefined) {
    out.ambient_occlusion = parseUnitCurve(obj.ambient_occlusion, `${label}.ambient_occlusion`);
  }
  if (obj.enclosure !== undefined) out.enclosure = parseUnitCurve(obj.enclosure, `${label}.enclosure`);
  if (obj.energy !== undefined) out.energy = parseUnitCurve(obj.energy, `${label}.energy`);

  const hasCurve = Boolean(
    out.cameraSpeed || out.camera_speed || out.ambientOcclusion || out.ambient_occlusion || out.enclosure || out.energy,
  );
  if (!hasCurve) {
    throw new Error(`${label} 至少需要提供 cameraSpeed、ambientOcclusion/enclosure 或 energy 曲线之一`);
  }
  return out;
}

/** 按浮点帧位置确定性线性插值采样归一化曲线（越界夹取首尾值）。 */
export function sampleTelemetryCurve(
  curve: readonly number[] | undefined,
  framePos: number,
  stride = 1,
  fallback = 0,
): number {
  if (!curve || curve.length === 0) return fallback;
  if (curve.length === 1) return clamp(curve[0]!, 0, 1);
  const pos = framePos / Math.max(1, stride);
  if (pos <= 0) return clamp(curve[0]!, 0, 1);
  const last = curve.length - 1;
  if (pos >= last) return clamp(curve[last]!, 0, 1);
  const i0 = Math.floor(pos);
  const frac = pos - i0;
  return clamp(curve[i0]! * (1 - frac) + curve[i0 + 1]! * frac, 0, 1);
}

/** 计算指定帧位置处的确定性 DSP 增益与滤波器截止频率调制参数。 */
export function computeTelemetryModulation(track: SfxTelemetryTrack, framePos: number): TelemetryModulation {
  const stride = track.stride_frames ?? 1;
  const speedCurve = track.cameraSpeed ?? track.camera_speed;
  const encCurve = track.ambientOcclusion ?? track.ambient_occlusion ?? track.enclosure;
  const speed = sampleTelemetryCurve(speedCurve, framePos, stride, 0);
  const enclosure = sampleTelemetryCurve(encCurve, framePos, stride, 0);
  const energy = sampleTelemetryCurve(track.energy, framePos, stride, 0.5);

  const gainDepthDb = track.gain_depth_db ?? 6;
  const cutoffDepth = track.cutoff_depth ?? 0.65;

  const drive = clamp((energy - 0.5) * 1.2 + speed * 0.6 - enclosure * 0.35, -1, 1);
  const gainMultiplier = 10 ** ((drive * gainDepthDb) / 20);
  const cutoffExp = clamp((speed * 0.45 + (energy - 0.5) * 0.4 - enclosure * 0.75) * cutoffDepth, -1.2, 1.0);
  const cutoffMultiplier = 2 ** cutoffExp;

  return { gainMultiplier, cutoffMultiplier, enclosure };
}

/**
 * 将各镜头局部 `telemetry` 曲线拼接到全片帧时间轴上（供项目级 ambience 共享驱动）。
 * 无任何镜头携带 telemetry 时返回 undefined。
 */
export function stitchSceneTelemetry(
  scenes: readonly { start_frame: number; end_frame_exclusive: number; telemetry?: SfxTelemetryTrack }[],
  totalFrames: number,
): SfxTelemetryTrack | undefined {
  const withTel = scenes.filter((s) => s.telemetry !== undefined);
  if (withTel.length === 0 || totalFrames <= 0) return undefined;

  const speed = new Array<number>(totalFrames).fill(0);
  const enclosure = new Array<number>(totalFrames).fill(0);
  const energy = new Array<number>(totalFrames).fill(0.5);
  let maxGainDepth = 6;
  let maxCutoffDepth = 0.65;

  for (const scene of withTel) {
    const t = scene.telemetry!;
    const stride = t.stride_frames ?? 1;
    const scSpeed = t.cameraSpeed ?? t.camera_speed;
    const scEnc = t.ambientOcclusion ?? t.ambient_occlusion ?? t.enclosure;
    if (t.gain_depth_db !== undefined) maxGainDepth = t.gain_depth_db;
    if (t.cutoff_depth !== undefined) maxCutoffDepth = t.cutoff_depth;
    const start = Math.max(0, scene.start_frame);
    const end = Math.min(totalFrames, scene.end_frame_exclusive);
    for (let f = start; f < end; f++) {
      const local = f - scene.start_frame;
      if (scSpeed) speed[f] = sampleTelemetryCurve(scSpeed, local, stride, 0);
      if (scEnc) enclosure[f] = sampleTelemetryCurve(scEnc, local, stride, 0);
      if (t.energy) energy[f] = sampleTelemetryCurve(t.energy, local, stride, 0.5);
    }
  }
  return {
    stride_frames: 1,
    cameraSpeed: speed,
    enclosure,
    energy,
    gain_depth_db: maxGainDepth,
    cutoff_depth: maxCutoffDepth,
  };
}
