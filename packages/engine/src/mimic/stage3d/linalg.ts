/** Small deterministic dense-linear-algebra kernels; no native or npm dependency. */
import type { Matrix3, Vec3 } from './types';

export function dot(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

export function norm(a: readonly number[]): number {
  return Math.sqrt(dot(a, a));
}

export function distance(a: readonly number[], b: readonly number[]): number {
  return norm(a.map((value, index) => value - b[index]!));
}

export function cross(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
}

export function matVec(matrix: readonly (readonly number[])[], vector: readonly number[]): number[] {
  return matrix.map((row) => dot(row, vector));
}

export function transpose(matrix: readonly (readonly number[])[]): number[][] {
  return matrix[0]!.map((_, column) => matrix.map((row) => row[column]!));
}

export function matMul(a: readonly (readonly number[])[], b: readonly (readonly number[])[]): number[][] {
  const bt = transpose(b);
  return a.map((row) => bt.map((column) => dot(row, column)));
}

export function determinant3(m: readonly (readonly number[])[]): number {
  return dot(m[0]!, cross(m[1]!, m[2]!));
}

export function inverse3(m: readonly (readonly number[])[]): number[][] {
  const determinant = determinant3(m);
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-18) throw new Error('相机矩阵退化，无法求逆');
  const c0 = cross(m[1]!, m[2]!);
  const c1 = cross(m[2]!, m[0]!);
  const c2 = cross(m[0]!, m[1]!);
  return transpose([c0, c1, c2]).map((row) => row.map((value) => value / determinant));
}

/** QR of a 3x3 matrix by deterministic modified Gram-Schmidt. */
export function qr3(input: readonly (readonly number[])[]): { q: number[][]; r: number[][] } {
  const columns = transpose(input).map((column) => [...column]);
  const qColumns: number[][] = [];
  const r = Array.from({ length: 3 }, () => [0, 0, 0]);
  for (let j = 0; j < 3; j++) {
    const v = [...columns[j]!];
    for (let i = 0; i < j; i++) {
      r[i]![j] = dot(qColumns[i]!, columns[j]!);
      for (let k = 0; k < 3; k++) v[k]! -= r[i]![j]! * qColumns[i]![k]!;
    }
    r[j]![j] = norm(v);
    if (!Number.isFinite(r[j]![j]) || r[j]![j]! < 1e-14) throw new Error('相机内参分解遇到退化矩阵');
    qColumns.push(v.map((value) => value / r[j]![j]!));
  }
  return { q: transpose(qColumns), r };
}

/** RQ decomposition M=K*R using QR of the anti-transposed matrix. */
export function rq3(m: readonly (readonly number[])[]): { k: Matrix3; r: Matrix3 } {
  const reverse = (a: readonly (readonly number[])[]) => [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[2 - i]![2 - j]!));
  const qr = qr3(reverse(transpose(m)));
  const k = reverse(transpose(qr.r)) as Matrix3;
  const r = reverse(transpose(qr.q)) as Matrix3;
  for (let i = 0; i < 3; i++) {
    if (k[i]![i]! >= 0) continue;
    for (let j = 0; j < 3; j++) {
      k[i]![j]! *= -1;
      r[i]![j]! *= -1;
    }
  }
  return { k, r };
}

/** Jacobi eigensolver for the small symmetric normal matrix used by normalized DLT. */
export function symmetricEigen(input: readonly (readonly number[])[]): { values: number[]; vectors: number[][] } {
  const n = input.length;
  const a = input.map((row) => [...row]);
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let iteration = 0; iteration < 100 * n * n; iteration++) {
    let p = 0;
    let q = 1;
    let largest = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const magnitude = Math.abs(a[i]![j]!);
        if (magnitude > largest) {
          largest = magnitude;
          p = i;
          q = j;
        }
      }
    }
    const diagonal = Math.max(1, ...a.map((row, i) => Math.abs(row[i]!)));
    if (largest <= diagonal * 1e-15) return { values: a.map((row, i) => row[i]!), vectors: v };
    const app = a[p]![p]!;
    const aqq = a[q]![q]!;
    const apq = a[p]![q]!;
    const tau = (aqq - app) / (2 * apq);
    const t = (tau < 0 ? -1 : 1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    for (let k = 0; k < n; k++) {
      if (k === p || k === q) continue;
      const akp = a[k]![p]!;
      const akq = a[k]![q]!;
      a[k]![p] = a[p]![k] = c * akp - s * akq;
      a[k]![q] = a[q]![k] = s * akp + c * akq;
    }
    a[p]![p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    a[q]![q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    a[p]![q] = a[q]![p] = 0;
    for (let k = 0; k < n; k++) {
      const vkp = v[k]![p]!;
      const vkq = v[k]![q]!;
      v[k]![p] = c * vkp - s * vkq;
      v[k]![q] = s * vkp + c * vkq;
    }
  }
  throw new Error('相机 DLT 特征分解未收敛');
}
