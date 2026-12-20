/**
 * Pure-Node directional motion estimation & Sobel gradient energy ratio
 * (`along_motion / cross_motion`) for directional smear verification.
 */
import {
  DefaultSmearChangePixelThreshold,
  DefaultSmearEdgeMinGrad,
  DefaultSmearMinEdgePixels,
  type MotionEstimate,
} from './smear_types';

export * from './smear_types';

export function frameMad(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return a.length > 0 ? sum / a.length : 0;
}

function blockSad(
  curr: Uint8Array,
  ref: Uint8Array,
  width: number,
  bx: number,
  by: number,
  rx: number,
  ry: number,
  blockSize: number,
  limit = Infinity,
): number {
  let sad = 0;
  for (let y = 0; y < blockSize; y++) {
    const cRow = (by + y) * width + bx;
    const rRow = (ry + y) * width + rx;
    for (let x = 0; x < blockSize; x++) sad += Math.abs(curr[cRow + x]! - ref[rRow + x]!);
    if (sad >= limit) return sad;
  }
  return sad;
}

function blockTexture(frame: Uint8Array, width: number, bx: number, by: number, blockSize: number): number {
  let grad = 0;
  for (let y = 0; y < blockSize - 1; y++) {
    const row = (by + y) * width + bx;
    const nextRow = row + width;
    for (let x = 0; x < blockSize - 1; x++) {
      const p = frame[row + x]!;
      grad += Math.abs(p - frame[row + x + 1]!) + Math.abs(p - frame[nextRow + x]!);
    }
  }
  return grad / ((blockSize - 1) * (blockSize - 1) * 2);
}

/**
 * Coarse-to-fine translational block matching from `prev` -> `curr` with double-angle
 * orientation tensor aggregation (handles both unidirectional and opposing-direction motion
 * along the same axis without cancellation).
 */
export function estimateDominantMotion(
  prev: Uint8Array,
  curr: Uint8Array,
  width: number,
  height: number,
): MotionEstimate | null {
  const minDim = Math.min(width, height);
  if (minDim < 16) return null;
  const blockSize = minDim >= 96 ? 16 : 8;
  const blockPixels = blockSize * blockSize;
  const radius = Math.max(12, Math.min(64, Math.floor(Math.max(width, height) / 6)));
  const coarseStep = radius >= 24 ? 4 : 2;

  let c2 = 0;
  let s2 = 0;
  let sumVx = 0;
  let sumVy = 0;
  let sumSpeed = 0;
  let totalWeight = 0;
  let matchedBlocks = 0;

  for (let by = 0; by + blockSize <= height; by += blockSize) {
    for (let bx = 0; bx + blockSize <= width; bx += blockSize) {
      const zeroSad = blockSad(curr, prev, width, bx, by, bx, by, blockSize);
      if (zeroSad / blockPixels < 6) continue;
      if (blockTexture(curr, width, bx, by, blockSize) < 3.5) continue;

      const minRx = Math.max(0, bx - radius);
      const maxRx = Math.min(width - blockSize, bx + radius);
      const minRy = Math.max(0, by - radius);
      const maxRy = Math.min(height - blockSize, by + radius);

      // Tiny minimum-norm regularization prevents 1D aperture drift along straight edges
      // (both exact ties and +/-1 luma H.264 quantization jitter).
      const regWeight = (0.15 * blockPixels) / radius;
      let bestSad = zeroSad;
      let bestScore = zeroSad;
      let bestRx = bx;
      let bestRy = by;
      for (let ry = minRy; ry <= maxRy; ry += coarseStep) {
        for (let rx = minRx; rx <= maxRx; rx += coarseStep) {
          const pen = regWeight * Math.hypot(bx - rx, by - ry);
          if (pen >= bestScore) continue;
          const sad = blockSad(curr, prev, width, bx, by, rx, ry, blockSize, bestScore - pen);
          const score = sad + pen;
          if (score < bestScore) {
            bestScore = score;
            bestSad = sad;
            bestRx = rx;
            bestRy = ry;
          }
        }
      }

      const refineMinX = Math.max(minRx, bestRx - coarseStep);
      const refineMaxX = Math.min(maxRx, bestRx + coarseStep);
      const refineMinY = Math.max(minRy, bestRy - coarseStep);
      const refineMaxY = Math.min(maxRy, bestRy + coarseStep);
      for (let ry = refineMinY; ry <= refineMaxY; ry++) {
        for (let rx = refineMinX; rx <= refineMaxX; rx++) {
          const pen = regWeight * Math.hypot(bx - rx, by - ry);
          if (pen >= bestScore) continue;
          const sad = blockSad(curr, prev, width, bx, by, rx, ry, blockSize, bestScore - pen);
          const score = sad + pen;
          if (score < bestScore) {
            bestScore = score;
            bestSad = sad;
            bestRx = rx;
            bestRy = ry;
          }
        }
      }

      const dx = bx - bestRx;
      const dy = by - bestRy;
      const speed = Math.hypot(dx, dy);
      const improvement = (zeroSad - bestSad) / Math.max(1, zeroSad);
      if (speed < 1.5 || improvement < 0.25) continue;

      const weight = (zeroSad - bestSad) / blockPixels;
      const theta = Math.atan2(dy, dx);
      c2 += weight * Math.cos(2 * theta);
      s2 += weight * Math.sin(2 * theta);
      sumVx += weight * dx;
      sumVy += weight * dy;
      sumSpeed += weight * speed;
      totalWeight += weight;
      matchedBlocks++;
    }
  }

  if (matchedBlocks === 0 || !(totalWeight > 0)) return null;
  const axisRad = 0.5 * Math.atan2(s2, c2);
  const coherence = Math.hypot(c2, s2) / totalWeight;
  return {
    vx: sumVx / totalWeight,
    vy: sumVy / totalWeight,
    dirX: Math.cos(axisRad),
    dirY: Math.sin(axisRad),
    speedPx: sumSpeed / totalWeight,
    angleDeg: (axisRad * 180) / Math.PI,
    coherence,
    matchedBlocks,
  };
}

/**
 * Measure directional Sobel gradient energy ratio (`along_motion / cross_motion`)
 * on active edges inside the 1-pixel dilated changed-pixel mask of frame `curr`.
 */
export function measureDirectionalSmearRatio(
  prev: Uint8Array,
  curr: Uint8Array,
  next: Uint8Array,
  width: number,
  height: number,
  dirX: number,
  dirY: number,
  changeThreshold = DefaultSmearChangePixelThreshold,
  edgeMinGrad = DefaultSmearEdgeMinGrad,
): { changedPixels: number; alongEnergy: number; crossEnergy: number; smearRatio: number } | null {
  const n = width * height;
  const rawMask = new Uint8Array(n);
  let changedPixels = 0;
  for (let i = 0; i < n; i++) {
    const c = curr[i]!;
    if (Math.abs(c - prev[i]!) >= changeThreshold || Math.abs(next[i]! - c) >= changeThreshold) {
      rawMask[i] = 1;
      changedPixels++;
    }
  }
  if (changedPixels < DefaultSmearMinEdgePixels) return null;

  let sumAlongSq = 0;
  let countAlong = 0;
  let sumCrossSq = 0;
  let countCross = 0;

  for (let y = 1; y < height - 1; y++) {
    const rowAbove = (y - 1) * width;
    const row = y * width;
    const rowBelow = (y + 1) * width;
    for (let x = 1; x < width - 1; x++) {
      const active =
        rawMask[row + x]! |
        rawMask[row + x - 1]! |
        rawMask[row + x + 1]! |
        rawMask[rowAbove + x]! |
        rawMask[rowBelow + x]! |
        rawMask[rowAbove + x - 1]! |
        rawMask[rowAbove + x + 1]! |
        rawMask[rowBelow + x - 1]! |
        rawMask[rowBelow + x + 1]!;
      if (active === 0) continue;

      const tl = curr[rowAbove + x - 1]!;
      const tm = curr[rowAbove + x]!;
      const tr = curr[rowAbove + x + 1]!;
      const ml = curr[row + x - 1]!;
      const mr = curr[row + x + 1]!;
      const bl = curr[rowBelow + x - 1]!;
      const bm = curr[rowBelow + x]!;
      const br = curr[rowBelow + x + 1]!;

      const gx = (-tl + tr + 2 * (-ml + mr) - bl + br) * 0.125;
      const gy = (-tl - 2 * tm - tr + bl + 2 * bm + br) * 0.125;
      const gAlong = gx * dirX + gy * dirY;
      const gCross = -gx * dirY + gy * dirX;
      const absAlong = Math.abs(gAlong);
      const absCross = Math.abs(gCross);

      // Directional sector filter (±30° cones around along/cross axes; tan(60°) ≈ 1.732):
      // excludes [30°, 60°] diagonal edges where gAlong and gCross are coupled ~1:1
      // (e.g. axis-aligned rectangles moving diagonally), so degenerate geometry returns
      // undetermined instead of falsely flagging blurred diagonal motion as strobing.
      if (absAlong >= edgeMinGrad && absAlong >= absCross * 1.732) {
        sumAlongSq += gAlong * gAlong;
        countAlong++;
      }
      if (absCross >= edgeMinGrad && absCross >= absAlong * 1.732) {
        sumCrossSq += gCross * gCross;
        countCross++;
      }
    }
  }

  if (countAlong < DefaultSmearMinEdgePixels || countCross < DefaultSmearMinEdgePixels) return null;
  const alongEnergy = sumAlongSq / countAlong;
  const crossEnergy = sumCrossSq / countCross;
  if (!(crossEnergy > 1e-6)) return null;
  return { changedPixels, alongEnergy, crossEnergy, smearRatio: Math.sqrt(alongEnergy / crossEnergy) };
}
