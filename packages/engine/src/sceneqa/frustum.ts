// 3D 包围盒视锥裁剪与投影评估：在齐次裁剪空间用 Sutherland-Hodgman 对 6 个面执行精确视锥求交。
import { formatFixed } from '../gofmt';
import { type QAProbeIssue, QAThresholds, type RawHeroSample } from './types';

export type ClipVec4 = [number, number, number, number];

/** 立方体 8 个顶点的顺序：index = (ix << 2) | (iy << 1) | iz，6 个面的顶点索引。 */
const boxFaces: readonly (readonly [number, number, number, number])[] = [
  [0, 1, 3, 2], // x = min
  [4, 6, 7, 5], // x = max
  [0, 4, 5, 1], // y = min
  [2, 3, 7, 6], // y = max
  [0, 2, 6, 4], // z = min
  [1, 5, 7, 3], // z = max
];

/** 齐次裁剪空间 6 个视锥内侧半空间判别函数 f(v) >= 0。 */
const clipPlanes: readonly ((v: ClipVec4) => number)[] = [
  ([x, , , w]) => x + w, // left:   x >= -w
  ([x, , , w]) => w - x, // right:  x <=  w
  ([, y, , w]) => y + w, // bottom: y >= -w
  ([, y, , w]) => w - y, // top:    y <=  w
  ([, , z, w]) => z + w, // near:   z >= -w
  ([, , z, w]) => w - z, // far:    z <=  w
];

/** 计算 Box3 8 个角点并经列主序 4×4 viewProjection 矩阵投到齐次裁剪空间。 */
export function projectBoxToClip(
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  m: readonly number[],
): ClipVec4[] | null {
  if (m.length !== 16 || !m.every(Number.isFinite)) return null;
  if (!min.every(Number.isFinite) || !max.every(Number.isFinite)) return null;
  const xs = [min[0], max[0]];
  const ys = [min[1], max[1]];
  const zs = [min[2], max[2]];
  const corners: ClipVec4[] = [];
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const cx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
        const cy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
        const cz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
        const cw = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
        if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz) || !Number.isFinite(cw)) {
          return null;
        }
        corners.push([cx, cy, cz, cw]);
      }
    }
  }
  return corners;
}

function clipPolygonByPlane(poly: ClipVec4[], evalPlane: (v: ClipVec4) => number): ClipVec4[] {
  if (poly.length === 0) return [];
  const out: ClipVec4[] = [];
  let prev = poly[poly.length - 1]!;
  let prevD = evalPlane(prev);
  for (const curr of poly) {
    const currD = evalPlane(curr);
    const prevIn = prevD >= 0;
    const currIn = currD >= 0;
    if (currIn !== prevIn) {
      const denom = prevD - currD;
      const t = Math.abs(denom) > 1e-12 ? prevD / denom : 0;
      out.push([
        prev[0] + (curr[0] - prev[0]) * t,
        prev[1] + (curr[1] - prev[1]) * t,
        prev[2] + (curr[2] - prev[2]) * t,
        prev[3] + (curr[3] - prev[3]) * t,
      ]);
    }
    if (currIn) out.push(curr);
    prev = curr;
    prevD = currD;
  }
  return out;
}

/** 返回包围盒 6 个面经 6 个视锥裁剪面裁切后的全部保留顶点（NDC 坐标）；为空表示包围盒与视锥无交集。 */
function clipBoxFacesToNDC(corners: readonly ClipVec4[]): Array<[number, number]> {
  const ndcPoints: Array<[number, number]> = [];
  for (const [a, b, c, d] of boxFaces) {
    let poly: ClipVec4[] = [corners[a]!, corners[b]!, corners[c]!, corners[d]!];
    for (const plane of clipPlanes) {
      poly = clipPolygonByPlane(poly, plane);
      if (poly.length === 0) break;
    }
    for (const [cx, cy, , cw] of poly) {
      if (cw <= 1e-9) continue;
      const nx = Math.max(-1, Math.min(1, cx / cw));
      const ny = Math.max(-1, Math.min(1, cy / cw));
      if (Number.isFinite(nx) && Number.isFinite(ny)) ndcPoints.push([nx, ny]);
    }
  }
  return ndcPoints;
}

/** 3D 视锥与主体包围盒判定（frustum_out / frustum_clip / nan_transform）。 */
export function evaluateHeroFrustum(frame: number, heroes: readonly RawHeroSample[]): QAProbeIssue[] {
  const issues: QAProbeIssue[] = [];
  for (const hero of heroes) {
    const selector = `3d:${hero.id}`;
    if (hero.nan_transform) {
      issues.push({
        code: 'qa.nan_transform',
        severity: 'error',
        frame,
        selector,
        message: `3D 主体 ${hero.id} 或相机矩阵含 NaN/Infinity`,
        metric: { hero: hero.id },
      });
      continue;
    }
    if (hero.hidden) continue;
    if (!hero.box_min || !hero.box_max || !hero.view_projection) continue;
    const clip = projectBoxToClip(hero.box_min, hero.box_max, hero.view_projection);
    if (!clip) {
      issues.push({
        code: 'qa.nan_transform',
        severity: 'error',
        frame,
        selector,
        message: `3D 主体 ${hero.id} 投影矩阵或包围盒含非有限数值`,
        metric: { hero: hero.id },
      });
      continue;
    }

    // 用 6 面精确视锥求交判定可见交集（覆盖斜跨视锥无交集与近面裁切产生新顶点的全部情形）。
    const visiblePts = clipBoxFacesToNDC(clip);
    if (visiblePts.length === 0) {
      issues.push({
        code: 'qa.frustum_out',
        severity: 'error',
        frame,
        selector,
        message: `3D 主体 ${hero.id} 包围盒与相机视锥无交集（彻底出画）`,
        metric: { hero: hero.id, screen_ratio: 0 },
      });
      continue;
    }

    let visMinX = Infinity;
    let visMaxX = -Infinity;
    let visMinY = Infinity;
    let visMaxY = -Infinity;
    for (const [nx, ny] of visiblePts) {
      if (nx < visMinX) visMinX = nx;
      if (nx > visMaxX) visMaxX = nx;
      if (ny < visMinY) visMinY = ny;
      if (ny > visMaxY) visMaxY = ny;
    }
    const visArea = Math.max(0, visMaxX - visMinX) * Math.max(0, visMaxY - visMinY);
    const screenRatio = visArea / 4.0;
    if (screenRatio < QAThresholds.minHeroScreenRatio) {
      issues.push({
        code: 'qa.frustum_out',
        severity: 'error',
        frame,
        selector,
        message: `3D 主体 ${hero.id} 屏幕投影占比仅 ${formatFixed(screenRatio * 100, 2)}%（低于 0.5%，过小或已出画）`,
        metric: { hero: hero.id, screen_ratio: Number(formatFixed(screenRatio, 5)) },
      });
      continue;
    }

    const crossesNear = clip.some(([, , z, w]) => w <= 1e-6 || z < -w);
    let clipRatio = 0;
    if (!crossesNear) {
      let fullMinX = Infinity;
      let fullMaxX = -Infinity;
      let fullMinY = Infinity;
      let fullMaxY = -Infinity;
      for (const [cx, cy, , cw] of clip) {
        const nx = cx / cw;
        const ny = cy / cw;
        if (nx < fullMinX) fullMinX = nx;
        if (nx > fullMaxX) fullMaxX = nx;
        if (ny < fullMinY) fullMinY = ny;
        if (ny > fullMaxY) fullMaxY = ny;
      }
      const fullArea = Math.max(0, fullMaxX - fullMinX) * Math.max(0, fullMaxY - fullMinY);
      clipRatio = fullArea > 0 ? Math.max(0, 1 - visArea / fullArea) : 0;
    }

    if (crossesNear || clipRatio > QAThresholds.maxHeroClipRatio) {
      const reason = crossesNear ? '穿越相机近裁剪面' : `被画幅边缘裁切 ${formatFixed(clipRatio * 100, 1)}%`;
      issues.push({
        code: 'qa.frustum_clip',
        severity: 'warn',
        frame,
        selector,
        message: `3D 主体 ${hero.id} ${reason}`,
        metric: {
          hero: hero.id,
          screen_ratio: Number(formatFixed(screenRatio, 4)),
          clip_ratio: Number(formatFixed(clipRatio, 4)),
          crosses_near: crossesNear,
        },
      });
    }
  }
  return issues;
}
