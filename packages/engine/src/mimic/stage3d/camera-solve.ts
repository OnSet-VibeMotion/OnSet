/**
 * Clean-room normalized-DLT camera solver inspired by garycaogan/gary-hometown-3d (MIT).
 * MIT attribution: Copyright (c) 2026 Gary (曹淦); https://github.com/garycaogan/gary-hometown-3d.
 * Independently implemented from camera geometry; no upstream source code was copied.
 */
import { compareBytes } from '../../gojson';
import { determinant3, distance, inverse3, matMul, matVec, norm, rq3, symmetricEigen, transpose } from './linalg';
import { finiteTuple, type ImageSize, type Matrix3, type ProjectionMatrix, type Vec2, type Vec3 } from './types';

export interface StageCorrespondence {
  id: string;
  world: Vec3;
  pixel: Vec2;
  label?: string;
}

export interface FocalBounds {
  minPx: number;
  maxPx: number;
}

export interface CameraSolveOptions {
  focalBounds?: FocalBounds;
  leaveOneOut?: boolean;
  outlierThresholdPx?: number;
  positionDriftThresholdM?: number;
}

export interface CameraPointError {
  id: string;
  label?: string;
  reprojected: Vec2;
  errorPx: number;
  depth: number;
}

export interface LeaveOneOutEntry {
  id: string;
  holdOutErrorPx: number;
  retainedRmsPx: number;
  positionDriftM: number;
  flaggedOutlier: boolean;
}

export interface LeaveOneOutReport {
  thresholdPx: number;
  positionDriftThresholdM?: number;
  checks: LeaveOneOutEntry[];
  outliers: string[];
}

export interface StageCameraSolution {
  projectionMatrix: ProjectionMatrix;
  imageSize: ImageSize;
  focalPx: number;
  fovDeg: number;
  principalPoint: Vec2;
  position: Vec3;
  target: Vec3;
  rotationMatrix: Matrix3;
  up: Vec3;
  rmsPx: number;
  maxPx: number;
  points: CameraPointError[];
  leaveOneOut?: LeaveOneOutReport;
}

interface Normalization {
  scale: number;
  center: number[];
  matrix: number[][];
}

function validateInputs(correspondences: readonly StageCorrespondence[], imageSize: ImageSize): void {
  if (!Array.isArray(correspondences) || correspondences.length < 6)
    throw new Error('相机求解至少需要 6 组 2D–3D 对应点');
  if (
    !Number.isInteger(imageSize.width) ||
    !Number.isInteger(imageSize.height) ||
    imageSize.width < 2 ||
    imageSize.height < 2
  ) {
    throw new Error('图像 width/height 必须是至少为 2 的整数');
  }
  const ids = new Set<string>();
  for (const point of correspondences) {
    if (!point.id || ids.has(point.id)) throw new Error(`对应点 id 为空或重复：${point.id}`);
    ids.add(point.id);
    finiteTuple(point.world, 3, `对应点 ${point.id} world`);
    finiteTuple(point.pixel, 2, `对应点 ${point.id} pixel`);
  }
}

function normalization(points: readonly (readonly number[])[], targetRadius: number): Normalization {
  const dimensions = points[0]!.length;
  const center = Array.from(
    { length: dimensions },
    (_, axis) => points.reduce((sum, point) => sum + point[axis]!, 0) / points.length,
  );
  const mean = points.reduce((sum, point) => sum + distance(point, center), 0) / points.length;
  if (!Number.isFinite(mean) || mean < 1e-12) throw new Error('对应点归一化失败：所有点重合');
  const scale = targetRadius / mean;
  const matrix = Array.from({ length: dimensions + 1 }, (_, row) =>
    Array.from({ length: dimensions + 1 }, (_, column) =>
      row === column ? scale : column === dimensions && row < dimensions ? -scale * center[row]! : 0,
    ),
  );
  matrix[dimensions]![dimensions] = 1;
  return { scale, center, matrix };
}

function normalizedPoint(point: readonly number[], transform: Normalization): number[] {
  return point.map((value, axis) => transform.scale * (value - transform.center[axis]!));
}

function solveP(correspondences: readonly StageCorrespondence[]): ProjectionMatrix {
  const world = normalization(
    correspondences.map((point) => point.world),
    Math.sqrt(3),
  );
  const pixel = normalization(
    correspondences.map((point) => point.pixel),
    Math.sqrt(2),
  );
  const rows: number[][] = [];
  for (const point of correspondences) {
    const [x, y, z] = normalizedPoint(point.world, world);
    const [u, v] = normalizedPoint(point.pixel, pixel);
    const homogeneous = [x!, y!, z!, 1];
    rows.push([...homogeneous, 0, 0, 0, 0, ...homogeneous.map((value) => -u! * value)]);
    rows.push([0, 0, 0, 0, ...homogeneous, ...homogeneous.map((value) => -v! * value)]);
  }
  const normal = Array.from({ length: 12 }, (_, i) =>
    Array.from({ length: 12 }, (_, j) => rows.reduce((sum, row) => sum + row[i]! * row[j]!, 0)),
  );
  const eigen = symmetricEigen(normal);
  const order = eigen.values
    .map((value, index) => ({ value, index }))
    .sort((a, b) => a.value - b.value || a.index - b.index);
  const largest = Math.max(...eigen.values.map(Math.abs));
  if (!(largest > 0) || order[1]!.value <= largest * 1e-12) throw new Error('对应点几何退化，相机没有唯一 DLT 解');
  const p = Array.from({ length: 3 }, (_, row) =>
    Array.from({ length: 4 }, (_, column) => eigen.vectors[row * 4 + column]![order[0]!.index]!),
  );
  const denormalized = matMul(matMul(inverse3(pixel.matrix), p), world.matrix) as ProjectionMatrix;
  const scale = norm(denormalized[2].slice(0, 3));
  if (!Number.isFinite(scale) || scale < 1e-15) throw new Error('相机投影矩阵包含非法第三行');
  for (const row of denormalized) for (let column = 0; column < 4; column++) row[column]! /= scale;
  if (determinant3(denormalized.map((row) => row.slice(0, 3))) < 0) {
    for (const row of denormalized) for (let column = 0; column < 4; column++) row[column]! *= -1;
  }
  return denormalized;
}

function project(matrix: ProjectionMatrix, world: Vec3): { pixel: Vec2; depth: number } {
  const homogeneous = [...world, 1];
  const projected = matVec(matrix, homogeneous);
  if (projected.some((value) => !Number.isFinite(value)) || Math.abs(projected[2]!) < 1e-12) {
    throw new Error('点投影到相机无穷远，无法计算重投影误差');
  }
  return { pixel: [projected[0]! / projected[2]!, projected[1]! / projected[2]!], depth: projected[2]! };
}

function errors(correspondences: readonly StageCorrespondence[], matrix: ProjectionMatrix): CameraPointError[] {
  return correspondences.map((point) => {
    const projected = project(matrix, point.world);
    return {
      id: point.id,
      ...(point.label === undefined ? {} : { label: point.label }),
      reprojected: projected.pixel,
      errorPx: distance(projected.pixel, point.pixel),
      depth: projected.depth,
    };
  });
}

function decompose(matrix: ProjectionMatrix): { k: Matrix3; r: Matrix3; t: Vec3 } {
  const m = matrix.map((row) => row.slice(0, 3));
  const { k, r } = rq3(m);
  const scale = k[2][2];
  if (!Number.isFinite(scale) || Math.abs(scale) < 1e-12) throw new Error('相机内参 K 的尺度非法');
  for (const row of k) for (let column = 0; column < 3; column++) row[column]! /= scale;
  const center = matVec(
    inverse3(m),
    matrix.map((row) => row[3]),
  ).map((value) => -value) as Vec3;
  const t = matVec(r, center).map((value) => -value) as Vec3;
  if (![...k.flat(), ...r.flat(), ...t].every(Number.isFinite)) throw new Error('相机分解产生非有限值');
  return { k, r, t };
}

function boundedProjection(
  matrix: ProjectionMatrix,
  bounds: FocalBounds | undefined,
): { matrix: ProjectionMatrix; k: Matrix3; r: Matrix3; t: Vec3 } {
  const parts = decompose(matrix);
  if (!bounds) return { matrix, ...parts };
  if (
    !Number.isFinite(bounds.minPx) ||
    !Number.isFinite(bounds.maxPx) ||
    bounds.minPx <= 0 ||
    bounds.maxPx < bounds.minPx
  ) {
    throw new Error('focalBounds 必须满足 0 < minPx <= maxPx');
  }
  const focal = Math.max(bounds.minPx, Math.min(bounds.maxPx, (parts.k[0][0] + parts.k[1][1]) / 2));
  parts.k = [
    [focal, 0, parts.k[0][2]],
    [0, focal, parts.k[1][2]],
    [0, 0, 1],
  ];
  const rt = parts.r.map((row, index) => [...row, parts.t[index]!]);
  return { matrix: matMul(parts.k, rt) as ProjectionMatrix, ...parts };
}

function solve(
  correspondences: readonly StageCorrespondence[],
  imageSize: ImageSize,
  opts: CameraSolveOptions,
): StageCameraSolution {
  validateInputs(correspondences, imageSize);
  const bounded = boundedProjection(solveP(correspondences), opts.focalBounds);
  const focalPx = (bounded.k[0][0] + bounded.k[1][1]) / 2;
  if (!Number.isFinite(focalPx) || focalPx <= 0) throw new Error('相机焦距分解失败');
  const points = errors(correspondences, bounded.matrix);
  const rmsPx = Math.sqrt(points.reduce((sum, point) => sum + point.errorPx ** 2, 0) / points.length);
  const position = matVec(transpose(bounded.r), bounded.t).map((value) => -value) as Vec3;
  const forward = [bounded.r[2][0], bounded.r[2][1], bounded.r[2][2]] as Vec3;
  return {
    projectionMatrix: bounded.matrix,
    imageSize: { width: imageSize.width, height: imageSize.height },
    focalPx,
    fovDeg: (2 * Math.atan(imageSize.width / (2 * focalPx)) * 180) / Math.PI,
    principalPoint: [bounded.k[0][2], bounded.k[1][2]],
    position,
    target: position.map((value, index) => value + forward[index]!) as Vec3,
    rotationMatrix: bounded.r,
    up: bounded.r[1].map((value) => -value) as Vec3,
    rmsPx,
    maxPx: Math.max(...points.map((point) => point.errorPx)),
    points,
  };
}

export function leaveOneOutCheck(
  correspondences: readonly StageCorrespondence[],
  imageSize: ImageSize,
  opts: CameraSolveOptions = {},
  baseline?: StageCameraSolution,
): LeaveOneOutReport {
  if (correspondences.length < 7) throw new Error('留一法相机检查至少需要 7 组对应点');
  const base = baseline ?? solve(correspondences, imageSize, opts);
  const thresholdPx = opts.outlierThresholdPx ?? 4;
  if (!Number.isFinite(thresholdPx) || thresholdPx <= 0) throw new Error('outlierThresholdPx 必须是大于零的有限数字');
  if (
    opts.positionDriftThresholdM !== undefined &&
    (!Number.isFinite(opts.positionDriftThresholdM) || opts.positionDriftThresholdM <= 0)
  ) {
    throw new Error('positionDriftThresholdM 必须是大于零的有限数字');
  }
  const checks = correspondences.map((point) => {
    const reduced = solve(
      correspondences.filter((candidate) => candidate.id !== point.id),
      imageSize,
      opts,
    );
    const heldOut = project(reduced.projectionMatrix, point.world);
    const holdOutErrorPx = distance(heldOut.pixel, point.pixel);
    const positionDriftM = distance(base.position, reduced.position);
    return {
      id: point.id,
      holdOutErrorPx,
      retainedRmsPx: reduced.rmsPx,
      positionDriftM,
      flaggedOutlier:
        holdOutErrorPx > thresholdPx &&
        (reduced.rmsPx < base.rmsPx * 0.5 ||
          (opts.positionDriftThresholdM !== undefined && positionDriftM > opts.positionDriftThresholdM)),
    };
  });
  checks.sort((a, b) => compareBytes(a.id, b.id));
  return {
    thresholdPx,
    ...(opts.positionDriftThresholdM === undefined ? {} : { positionDriftThresholdM: opts.positionDriftThresholdM }),
    checks,
    outliers: checks.filter((check) => check.flaggedOutlier).map((check) => check.id),
  };
}

export function solveStageCamera(
  correspondences: readonly StageCorrespondence[],
  imageSize: ImageSize,
  opts: CameraSolveOptions = {},
): StageCameraSolution {
  const solution = solve(correspondences, imageSize, opts);
  if (opts.leaveOneOut) solution.leaveOneOut = leaveOneOutCheck(correspondences, imageSize, opts, solution);
  return solution;
}
