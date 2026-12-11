/**
 * Final Frame Contract（终帧契约）与 Motion Continuity（运动连续性）确定性校验工具。
 *
 * 验证自定义品牌片头/片尾在落版静止帧（settled frame）上的 Logo 区域非空白、与目标静态 Logo 像素高度一致，
 * 且整段动画帧间变化平滑、无中段黑帧闪烁或异常全屏跳变。
 */

export interface FinalFrameContractOptions {
  /** Logo 区域非背景墨迹覆盖率下限（默认 0.015，即 1.5%）。 */
  minInkCoverage?: number;
  /** 落版帧与静态目标 Logo 的 RGB 相似度下限（默认 0.96）。 */
  minPixelSimilarity?: number;
  /** 落版帧与静态目标非背景包围盒交并比（IoU）下限（默认 0.90）。 */
  minBoundingBoxIoU?: number;
  /** 判定像素是否属于前景墨迹的背景容差（默认 14，0..255）。 */
  bgTolerance?: number;
  /** 背景基准色（默认取画面四角中值，也可显式指定 [r,g,b]）。 */
  backgroundRgb?: [number, number, number];
}

export interface FinalFrameContractReport {
  ok: boolean;
  inkCoverage: number;
  pixelSimilarity: number;
  boundingBoxIoU: number;
  problems: string[];
}

export interface MotionFrameMetric {
  frameIndex: number;
  /** 全画面平均亮度 [0..1]。 */
  meanLuma: number;
  /** 相对上一帧的归一化平均像素差 [0..1]（第 0 帧为 0）。 */
  frameDiff: number;
}

export interface MotionContinuityOptions {
  /** 单帧相邻跳变上限（默认 0.42）；超过视为异常闪烁跳变。 */
  maxAllowedFrameDelta?: number;
  /** 中段亮-黑-亮闪烁判定：相邻两帧均高于此亮度但当前帧骤降至其 20% 以下（默认 0.06）。 */
  flickerBaselineLuma?: number;
}

export interface MotionContinuityReport {
  ok: boolean;
  maxFrameDelta: number;
  flickerFrames: number[];
  problems: string[];
}

function cornerBackgroundRgb(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): [number, number, number] {
  const coords = [
    [0, 0],
    [Math.max(0, width - 1), 0],
    [0, Math.max(0, height - 1)],
    [Math.max(0, width - 1), Math.max(0, height - 1)],
  ];
  let r = 0;
  let g = 0;
  let b = 0;
  for (const [x, y] of coords) {
    const idx = (y! * width + x!) * 4;
    r += rgba[idx] ?? 0;
    g += rgba[idx + 1] ?? 0;
    b += rgba[idx + 2] ?? 0;
  }
  return [r / 4, g / 4, b / 4];
}

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  inkPixels: number;
}

function measureInkAndBBox(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  bg: [number, number, number],
  tolerance: number,
): BBox {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let inkPixels = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = rgba[i + 3] ?? 255;
      if (a < 16) continue;
      const dist =
        Math.abs((rgba[i] ?? 0) - bg[0]) + Math.abs((rgba[i + 1] ?? 0) - bg[1]) + Math.abs((rgba[i + 2] ?? 0) - bg[2]);
      if (dist > tolerance * 3) {
        inkPixels++;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, minY, maxX, maxY, inkPixels };
}

function bboxIoU(a: BBox, b: BBox): number {
  if (a.inkPixels === 0 || b.inkPixels === 0) return 0;
  const areaA = (a.maxX - a.minX + 1) * (a.maxY - a.minY + 1);
  const areaB = (b.maxX - b.minX + 1) * (b.maxY - b.minY + 1);
  const ix1 = Math.max(a.minX, b.minX);
  const iy1 = Math.max(a.minY, b.minY);
  const ix2 = Math.min(a.maxX, b.maxX);
  const iy2 = Math.min(a.maxY, b.maxY);
  const inter = ix2 >= ix1 && iy2 >= iy1 ? (ix2 - ix1 + 1) * (iy2 - iy1 + 1) : 0;
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/** 校验落版帧与静态目标 Logo 在同一区域内的墨迹覆盖率、像素相似度与包围盒 IoU。 */
export function verifyFinalFrameContract(
  settledRgba: Uint8Array | Uint8ClampedArray,
  targetRgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  opts: FinalFrameContractOptions = {},
): FinalFrameContractReport {
  const totalPixels = width * height;
  if (width < 1 || height < 1 || settledRgba.length < totalPixels * 4 || targetRgba.length < totalPixels * 4) {
    return {
      ok: false,
      inkCoverage: 0,
      pixelSimilarity: 0,
      boundingBoxIoU: 0,
      problems: ['无效的 RGBA 帧缓冲尺寸'],
    };
  }
  const minInk = opts.minInkCoverage ?? 0.015;
  const minSim = opts.minPixelSimilarity ?? 0.96;
  const minIoU = opts.minBoundingBoxIoU ?? 0.9;
  const tol = opts.bgTolerance ?? 14;
  const bg = opts.backgroundRgb ?? cornerBackgroundRgb(targetRgba, width, height);

  const settledBox = measureInkAndBBox(settledRgba, width, height, bg, tol);
  const targetBox = measureInkAndBBox(targetRgba, width, height, bg, tol);
  const inkCoverage = settledBox.inkPixels / totalPixels;

  let diffSum = 0;
  for (let i = 0; i < totalPixels * 4; i += 4) {
    diffSum +=
      Math.abs((settledRgba[i] ?? 0) - (targetRgba[i] ?? 0)) +
      Math.abs((settledRgba[i + 1] ?? 0) - (targetRgba[i + 1] ?? 0)) +
      Math.abs((settledRgba[i + 2] ?? 0) - (targetRgba[i + 2] ?? 0));
  }
  const pixelSimilarity = 1 - diffSum / (totalPixels * 3 * 255);
  const boundingBoxIoU = bboxIoU(settledBox, targetBox);

  const problems: string[] = [];
  if (inkCoverage < minInk) {
    problems.push(
      `落版帧 Logo 墨迹覆盖率过低：${(inkCoverage * 100).toFixed(2)}%（下限 ${(minInk * 100).toFixed(2)}%）`,
    );
  }
  if (pixelSimilarity < minSim) {
    problems.push(
      `落版帧与静态目标 Logo 像素相似度不达标：${(pixelSimilarity * 100).toFixed(2)}%（下限 ${(minSim * 100).toFixed(2)}%）`,
    );
  }
  if (boundingBoxIoU < minIoU) {
    problems.push(`落版帧包围盒 IoU 不达标：${boundingBoxIoU.toFixed(3)}（下限 ${minIoU.toFixed(3)}）`);
  }
  return { ok: problems.length === 0, inkCoverage, pixelSimilarity, boundingBoxIoU, problems };
}

/** 校验整段动效的帧间连续性，捕获中段黑帧闪烁或单帧异常全屏跳变。 */
export function checkMotionContinuity(
  frames: readonly MotionFrameMetric[],
  opts: MotionContinuityOptions = {},
): MotionContinuityReport {
  const maxAllowed = opts.maxAllowedFrameDelta ?? 0.42;
  const flickerBase = opts.flickerBaselineLuma ?? 0.06;
  let maxFrameDelta = 0;
  const flickerFrames: number[] = [];
  const problems: string[] = [];

  for (let i = 0; i < frames.length; i++) {
    const cur = frames[i]!;
    if (i > 0 && cur.frameDiff > maxFrameDelta) maxFrameDelta = cur.frameDiff;
    if (i > 0 && i < frames.length - 1) {
      const prev = frames[i - 1]!;
      const next = frames[i + 1]!;
      const neighborsBright = prev.meanLuma >= flickerBase && next.meanLuma >= flickerBase;
      if (neighborsBright && cur.meanLuma < Math.min(prev.meanLuma, next.meanLuma) * 0.2) {
        flickerFrames.push(cur.frameIndex);
      }
    }
  }

  if (maxFrameDelta > maxAllowed) {
    problems.push(`存在过大的帧间画面跳变：${maxFrameDelta.toFixed(3)}（上限 ${maxAllowed.toFixed(3)}）`);
  }
  if (flickerFrames.length > 0) {
    problems.push(`检测到中段黑帧闪烁：帧 ${flickerFrames.join(', ')}`);
  }
  return { ok: problems.length === 0, maxFrameDelta, flickerFrames, problems };
}
