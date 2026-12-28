/**
 * 0px-aligned Clay vs Beauty lookdev validator (monochrome neutrality, Sobel edge IoU,
 * shift detection, highlight clipping/overexposure) + re-exported tilt & compute-belief guards.
 * Clean-room MIT inspirations: tuzuminami/symplect3d, dogukanerguner/vithree, thesylenus/compute-belief.
 */
import { goRound } from '../gofmt';
import {
  auditOfflineRenderQualitySource,
  type ComputeBeliefAuditReport,
  type ComputeBeliefFinding,
  type ComputeBeliefRuleCode,
  checkLabelTiltAngles,
  type Label3DPose,
  type LabelTiltCamera,
  type LabelTiltFinding,
  type LabelTiltReport,
} from './clay-beauty-guards';
import { type DecodedPngFrame, decodePngFrame } from './png_stats';

export type {
  ComputeBeliefAuditReport,
  ComputeBeliefFinding,
  ComputeBeliefRuleCode,
  Label3DPose,
  LabelTiltCamera,
  LabelTiltFinding,
  LabelTiltReport,
};
export { auditOfflineRenderQualitySource, checkLabelTiltAngles };

export type RgbFrameInput = Buffer | Pick<DecodedPngFrame, 'width' | 'height' | 'rgb'>;
export type ClayBeautyIssueCode =
  | 'dimension_mismatch'
  | 'clay_not_monochrome'
  | 'misaligned_pass'
  | 'low_silhouette_consistency'
  | 'beauty_overexposed'
  | 'label_tilt_exceeded';

export interface ClayBeautyIssue {
  code: ClayBeautyIssueCode;
  severity: 'error' | 'warning';
  message: string;
}

export interface ClayMonochromeMetrics {
  isMonochromeNeutral: boolean;
  tolerance: number;
  totalPixels: number;
  nonNeutralPixelCount: number;
  nonNeutralRatio: number;
  maxChannelDelta: number;
  sampleViolations: Array<{ x: number; y: number; r: number; g: number; b: number }>;
}

export interface PassExposureMetrics {
  blownHighlightRatio: number;
  clippedChannelRatio: number;
  crushedBlackRatio: number;
  meanLuma: number;
}

export interface SilhouetteAlignmentMetrics {
  aligned0px: boolean;
  edgeIoU: number;
  clayEdgeRecall: number;
  zeroPxEdgeCorrelation: number;
  bestShiftedCorrelation: number;
  detectedShiftPx: [number, number];
}

export interface ClayBeautyCheckOptions {
  monochromeTolerance?: number;
  edgeThreshold?: number;
  minEdgeIoU?: number;
  minShiftGain?: number;
  highlightLumaThreshold?: number;
  clippedChannelThreshold?: number;
  maxOverexposureRatio?: number;
  maxClippedChannelRatio?: number;
  labels?: readonly Label3DPose[];
  camera?: LabelTiltCamera;
  maxLabelTiltDeg?: number;
}

export interface ClayBeautyReport {
  pass: boolean;
  width: number;
  height: number;
  clayMonochrome: ClayMonochromeMetrics;
  alignment: SilhouetteAlignmentMetrics;
  exposure: { clay: PassExposureMetrics; beauty: PassExposureMetrics; overexposureDelta: number };
  labelTilt?: LabelTiltReport;
  issues: ClayBeautyIssue[];
  warnings: ClayBeautyIssue[];
}

const round4 = (v: number): number => goRound(v * 10000) / 10000;
const round2 = (v: number): number => goRound(v * 100) / 100;

function toDecodedRgb(input: RgbFrameInput): Pick<DecodedPngFrame, 'width' | 'height' | 'rgb'> {
  if (Buffer.isBuffer(input)) return decodePngFrame(input, 0);
  if (!input || input.width <= 0 || input.height <= 0 || input.rgb.length < input.width * input.height * 3) {
    throw new Error('无效的 RGB 帧输入：尺寸或像素长度不足');
  }
  return input;
}

function computeLuma(rgb: Uint8Array, n: number): Float32Array {
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    luma[i] = 0.2126 * rgb[i * 3]! + 0.7152 * rgb[i * 3 + 1]! + 0.0722 * rgb[i * 3 + 2]!;
  }
  return luma;
}

function computeSobel(luma: Float32Array, w: number, h: number): Float32Array {
  const grad = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const tl = luma[i - w - 1]!;
      const tr = luma[i - w + 1]!;
      const bl = luma[i + w - 1]!;
      const br = luma[i + w + 1]!;
      grad[i] = Math.hypot(
        -tl + tr - 2 * luma[i - 1]! + 2 * luma[i + 1]! - bl + br,
        -tl - 2 * luma[i - w]! - tr + bl + 2 * luma[i + w]! + br,
      );
    }
  }
  return grad;
}

function measureExposure(rgb: Uint8Array, luma: Float32Array, hiLuma: number, clipCh: number): PassExposureMetrics {
  let blown = 0;
  let clipped = 0;
  let crushed = 0;
  let sum = 0;
  for (let i = 0; i < luma.length; i++) {
    const l = luma[i]!;
    sum += l;
    if (l >= hiLuma) blown++;
    if (l <= 8) crushed++;
    if (Math.max(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!) >= clipCh) clipped++;
  }
  return {
    blownHighlightRatio: round4(blown / luma.length),
    clippedChannelRatio: round4(clipped / luma.length),
    crushedBlackRatio: round4(crushed / luma.length),
    meanLuma: round2(sum / luma.length),
  };
}

function correlateShift(a: Float32Array, b: Float32Array, w: number, h: number, dx: number, dy: number): number {
  let num = 0;
  let da = 0;
  let db = 0;
  for (let y = 1; y < h - 1; y++) {
    const by = y + dy;
    if (by < 1 || by >= h - 1) continue;
    for (let x = 1; x < w - 1; x++) {
      const bx = x + dx;
      if (bx < 1 || bx >= w - 1) continue;
      const va = a[y * w + x]!;
      const vb = b[by * w + bx]!;
      num += va * vb;
      da += va * va;
      db += vb * vb;
    }
  }
  const denom = Math.sqrt(da * db);
  return denom <= 1e-8 ? 1 : num / denom;
}

/** Validates monochrome Clay neutrality, 0px edge alignment, highlight overexposure, and optional label tilt. */
export function checkClayBeautyLookdev(
  clayInput: RgbFrameInput,
  beautyInput: RgbFrameInput,
  options: ClayBeautyCheckOptions = {},
): ClayBeautyReport {
  const clay = toDecodedRgb(clayInput);
  const beauty = toDecodedRgb(beautyInput);
  const tol = options.monochromeTolerance ?? 1;
  const edgeTh = options.edgeThreshold ?? 32;
  const minIoU = options.minEdgeIoU ?? 0.5;
  const minShiftGain = options.minShiftGain ?? 0.08;
  const hiLuma = options.highlightLumaThreshold ?? 250;
  const clipCh = options.clippedChannelThreshold ?? 253;
  const issues: ClayBeautyIssue[] = [];
  const warnings: ClayBeautyIssue[] = [];

  if (clay.width !== beauty.width || clay.height !== beauty.height) {
    const zeroExp: PassExposureMetrics = {
      blownHighlightRatio: 0,
      clippedChannelRatio: 0,
      crushedBlackRatio: 0,
      meanLuma: 0,
    };
    issues.push({
      code: 'dimension_mismatch',
      severity: 'error',
      message: `Clay (${clay.width}x${clay.height}) 与 Beauty (${beauty.width}x${beauty.height}) 分辨率不一致`,
    });
    return {
      pass: false,
      width: clay.width,
      height: clay.height,
      clayMonochrome: {
        isMonochromeNeutral: false,
        tolerance: tol,
        totalPixels: clay.width * clay.height,
        nonNeutralPixelCount: 0,
        nonNeutralRatio: 0,
        maxChannelDelta: 0,
        sampleViolations: [],
      },
      alignment: {
        aligned0px: false,
        edgeIoU: 0,
        clayEdgeRecall: 0,
        zeroPxEdgeCorrelation: 0,
        bestShiftedCorrelation: 0,
        detectedShiftPx: [0, 0],
      },
      exposure: { clay: zeroExp, beauty: zeroExp, overexposureDelta: 0 },
      issues,
      warnings,
    };
  }

  const { width, height } = clay;
  const count = width * height;
  let nonNeutral = 0;
  let maxDelta = 0;
  const sampleViolations: ClayMonochromeMetrics['sampleViolations'] = [];
  for (let i = 0; i < count; i++) {
    const r = clay.rgb[i * 3]!;
    const g = clay.rgb[i * 3 + 1]!;
    const b = clay.rgb[i * 3 + 2]!;
    const delta = Math.max(Math.abs(r - g), Math.abs(g - b));
    if (delta > maxDelta) maxDelta = delta;
    if (delta > tol) {
      nonNeutral++;
      if (sampleViolations.length < 5) sampleViolations.push({ x: i % width, y: Math.floor(i / width), r, g, b });
    }
  }
  const clayMonochrome: ClayMonochromeMetrics = {
    isMonochromeNeutral: nonNeutral === 0,
    tolerance: tol,
    totalPixels: count,
    nonNeutralPixelCount: nonNeutral,
    nonNeutralRatio: round4(nonNeutral / count),
    maxChannelDelta: maxDelta,
    sampleViolations,
  };
  if (!clayMonochrome.isMonochromeNeutral) {
    issues.push({
      code: 'clay_not_monochrome',
      severity: 'error',
      message: `Clay 通道不满足中性灰（|R-G|<=${tol} && |G-B|<=${tol}）：${nonNeutral} 像素违规，最大色差 ${maxDelta}`,
    });
  }

  const clayLuma = computeLuma(clay.rgb, count);
  const beautyLuma = computeLuma(beauty.rgb, count);
  const clayGrad = computeSobel(clayLuma, width, height);
  const beautyGrad = computeSobel(beautyLuma, width, height);
  let intersect = 0;
  let union = 0;
  let clayEdges = 0;
  for (let i = 0; i < count; i++) {
    const ce = clayGrad[i]! >= edgeTh;
    const be = beautyGrad[i]! >= edgeTh;
    if (ce) clayEdges++;
    if (ce && be) intersect++;
    if (ce || be) union++;
  }
  const edgeIoU = union > 0 ? round4(intersect / union) : 1;
  const clayEdgeRecall = clayEdges > 0 ? round4(intersect / clayEdges) : 1;
  const zeroCorr = round4(correlateShift(clayGrad, beautyGrad, width, height, 0, 0));
  let bestCorr = zeroCorr;
  let detectedShift: [number, number] = [0, 0];
  for (const [dx, dy] of [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ] as const) {
    const corr = round4(correlateShift(clayGrad, beautyGrad, width, height, dx, dy));
    if (corr > bestCorr + minShiftGain) {
      bestCorr = corr;
      detectedShift = [dx, dy];
    }
  }
  const aligned0px = detectedShift[0] === 0 && detectedShift[1] === 0;
  if (!aligned0px) {
    issues.push({
      code: 'misaligned_pass',
      severity: 'error',
      message: `Clay 与 Beauty 存在像素错位 [${detectedShift[0]}, ${detectedShift[1]}]px（相关性 ${bestCorr} > ${zeroCorr}）`,
    });
  } else if (union > 0 && edgeIoU < minIoU) {
    issues.push({
      code: 'low_silhouette_consistency',
      severity: 'error',
      message: `0px 轮廓边缘 IoU 仅 ${edgeIoU}，低于阈值 ${minIoU}`,
    });
  }

  const clayExp = measureExposure(clay.rgb, clayLuma, hiLuma, clipCh);
  const beautyExp = measureExposure(beauty.rgb, beautyLuma, hiLuma, clipCh);
  const overexposureDelta = round4(beautyExp.blownHighlightRatio - clayExp.blownHighlightRatio);
  if (
    beautyExp.blownHighlightRatio > (options.maxOverexposureRatio ?? 0.08) ||
    beautyExp.clippedChannelRatio > (options.maxClippedChannelRatio ?? 0.1)
  ) {
    issues.push({
      code: 'beauty_overexposed',
      severity: 'error',
      message: `Beauty 高光过曝（blown=${beautyExp.blownHighlightRatio}, clipped=${beautyExp.clippedChannelRatio}）`,
    });
  }

  let labelTilt: LabelTiltReport | undefined;
  if (options.labels && options.camera) {
    labelTilt = checkLabelTiltAngles(options.labels, options.camera, options.maxLabelTiltDeg ?? 70);
    for (const f of labelTilt.findings) {
      if (f.warning) warnings.push({ code: 'label_tilt_exceeded', severity: 'warning', message: f.message });
    }
  }
  return {
    pass: issues.length === 0,
    width,
    height,
    clayMonochrome,
    alignment: {
      aligned0px,
      edgeIoU,
      clayEdgeRecall,
      zeroPxEdgeCorrelation: zeroCorr,
      bestShiftedCorrelation: bestCorr,
      detectedShiftPx: detectedShift,
    },
    exposure: { clay: clayExp, beauty: beautyExp, overexposureDelta },
    ...(labelTilt ? { labelTilt } : {}),
    issues,
    warnings,
  };
}
