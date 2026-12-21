/**
 * onset-fx/budget-guard.js — 确定性 3D 场景资源配额守卫（Stage Budget Guard，纯 ESM）。
 *
 * 审计 Three.js 场景资源开销：顶点数、三角形数（含 InstancedMesh 与 drawRange）、
 * DrawCall / Mesh 数、去重几何/纹理显存估算与单帧执行耗时（通过显式 frameMs 或注入 clock，
 * 模块内零墙钟调用）。支持 warn / enforce 模式与可复现诊断 JSON。
 */
import { estimateTextureBytes } from './texture-cache.js';

export const STAGE_BUDGET_PRESETS = {
  strict: {
    maxVertices: 100_000,
    maxTriangles: 80_000,
    maxDrawCalls: 120,
    maxMeshes: 150,
    maxTextureBytes: 32 * 1024 * 1024,
    maxGeometryBytes: 32 * 1024 * 1024,
    maxFrameMs: 16.67,
  },
  standard: {
    maxVertices: 350_000,
    maxTriangles: 250_000,
    maxDrawCalls: 300,
    maxMeshes: 400,
    maxTextureBytes: 64 * 1024 * 1024,
    maxGeometryBytes: 64 * 1024 * 1024,
    maxFrameMs: 33.33,
  },
  cinematic: {
    maxVertices: 1_000_000,
    maxTriangles: 750_000,
    maxDrawCalls: 600,
    maxMeshes: 800,
    maxTextureBytes: 128 * 1024 * 1024,
    maxGeometryBytes: 128 * 1024 * 1024,
    maxFrameMs: 66.67,
  },
};

export const DEFAULT_STAGE_BUDGET = STAGE_BUDGET_PRESETS.standard;

const TEXTURE_MATERIAL_SLOTS = [
  'map', 'alphaMap', 'aoMap', 'bumpMap', 'clearcoatMap', 'clearcoatNormalMap',
  'clearcoatRoughnessMap', 'displacementMap', 'emissiveMap', 'envMap', 'gradientMap',
  'iridescenceMap', 'iridescenceThicknessMap', 'lightMap', 'matcap', 'metalnessMap',
  'normalMap', 'roughnessMap', 'sheenColorMap', 'sheenRoughnessMap', 'specularColorMap',
  'specularIntensityMap', 'specularMap', 'thicknessMap', 'transmissionMap',
];

function round4(n) {
  return Number.isFinite(n) ? Math.round(n * 10_000) / 10_000 : 0;
}

/** enforce 模式下场景超出资源配额时抛出的结构化错误。 */
export class StageBudgetError extends Error {
  constructor(report) {
    const summary = (report.violations || []).map((v) => `${v.metric}=${v.actual}>${v.limit}`).join(', ');
    super(`StageBudgetGuard exceeded limits: ${summary || 'unknown violation'}`);
    this.name = 'StageBudgetError';
    this.report = report;
    this.violations = report.violations || [];
  }
}

function resolveLimits(preset, overrides) {
  const base =
    typeof preset === 'string' && STAGE_BUDGET_PRESETS[preset] ? STAGE_BUDGET_PRESETS[preset] : DEFAULT_STAGE_BUDGET;
  const merged = { ...base };
  if (overrides && typeof overrides === 'object') {
    for (const key of Object.keys(DEFAULT_STAGE_BUDGET)) {
      if (overrides[key] !== undefined && overrides[key] !== null) merged[key] = Number(overrides[key]);
    }
  }
  return merged;
}

function estimateGeometryBytes(geometry) {
  if (!geometry || typeof geometry !== 'object') return 0;
  let bytes = 0;
  const seenUnits = new Set();
  const addAttr = (attr) => {
    if (!attr || typeof attr !== 'object') return;
    const isInterleaved = Boolean(attr.isInterleavedBufferAttribute && attr.data);
    const unit = isInterleaved ? attr.data : attr;
    const arr = isInterleaved ? attr.data.array : attr.array;
    if (!arr || !ArrayBuffer.isView(arr) || seenUnits.has(unit)) return;
    seenUnits.add(unit);
    bytes += arr.byteLength;
  };
  if (geometry.attributes && typeof geometry.attributes === 'object') {
    for (const attr of Object.values(geometry.attributes)) addAttr(attr);
  }
  if (geometry.index) addAttr(geometry.index);
  return bytes;
}

function collectMaterialTextures(material, textureSet) {
  if (!material || typeof material !== 'object') return;
  if (Array.isArray(material)) {
    for (const m of material) collectMaterialTextures(m, textureSet);
    return;
  }
  for (const slot of TEXTURE_MATERIAL_SLOTS) {
    if (material[slot]?.isTexture) textureSet.add(material[slot]);
  }
  if (material.uniforms && typeof material.uniforms === 'object') {
    for (const u of Object.values(material.uniforms)) {
      const val = u?.value;
      if (val?.isTexture) textureSet.add(val);
      else if (Array.isArray(val)) {
        for (const item of val) if (item?.isTexture) textureSet.add(item);
      }
    }
  }
}

function countDrawableGeometry(obj) {
  const geo = obj.geometry;
  if (!geo || !geo.attributes?.position) return { vertices: 0, triangles: 0, drawCalls: 0 };
  const posCount = Number(geo.attributes.position.count) || 0;
  const drawStart = Math.max(0, Number(geo.drawRange?.start) || 0);
  const rawRangeCount = geo.drawRange?.count;
  const hasFiniteRange = Number.isFinite(rawRangeCount) && rawRangeCount >= 0;

  if (obj.isMesh) {
    const instanceCount = obj.isInstancedMesh ? Math.max(0, Math.floor(Number(obj.count) || 0)) : 1;
    if (instanceCount === 0) return { vertices: 0, triangles: 0, drawCalls: 0 };
    const indexCount = geo.index ? Number(geo.index.count) || 0 : 0;
    const totalEl = indexCount > 0 ? indexCount : posCount;
    const activeElements = Math.max(0, Math.min(totalEl - drawStart, hasFiniteRange ? rawRangeCount : totalEl - drawStart));
    const activeVerts = indexCount > 0 ? posCount : activeElements;
    let groupCalls = 0;
    if (activeElements > 0) {
      if (Array.isArray(obj.material)) {
        if (Array.isArray(geo.groups) && geo.groups.length > 0) {
          const rangeEnd = drawStart + activeElements;
          for (const g of geo.groups) {
            const gStart = Math.max(drawStart, Number(g.start) || 0);
            const gEnd = Math.min(rangeEnd, (Number(g.start) || 0) + (Number(g.count) || 0));
            const mat = obj.material[g.materialIndex];
            if (gEnd > gStart && mat && mat.visible !== false) groupCalls += 1;
          }
        } else {
          for (const mat of obj.material) if (mat && mat.visible !== false) groupCalls += 1;
        }
      } else if (!obj.material || obj.material.visible !== false) {
        groupCalls = 1;
      }
    }
    return {
      vertices: activeVerts * instanceCount,
      triangles: Math.floor(activeElements / 3) * instanceCount,
      drawCalls: groupCalls,
    };
  }
  if (obj.isPoints || obj.isLine) {
    const activeVerts = Math.max(0, Math.min(posCount - drawStart, hasFiniteRange ? rawRangeCount : posCount - drawStart));
    return { vertices: activeVerts, triangles: 0, drawCalls: activeVerts > 0 ? 1 : 0 };
  }
  return { vertices: 0, triangles: 0, drawCalls: 0 };
}

function isVisibleInSubtree(obj, stopAt) {
  let cur = obj;
  while (cur) {
    if (cur.visible === false) return false;
    if (cur === stopAt) break;
    cur = cur.parent;
  }
  return true;
}

/** 对 Three.js 场景执行单次确定性资源审计，返回结构化 BudgetReport。 */
export function auditStageScene(scene, options = {}) {
  const mode = options.mode === 'enforce' ? 'enforce' : 'warn';
  const limits = resolveLimits(options.preset, options.limits);
  const includeHidden = Boolean(options.includeHidden);
  const frameMs = Math.max(0, round4(Number(options.frameMs) || 0));

  let vertices = 0;
  let triangles = 0;
  let meshes = 0;
  let totalMeshes = 0;
  let instancedMeshes = 0;
  let estimatedDrawCalls = 0;

  const uniqueGeometries = new Set();
  const uniqueTextures = new Set();

  if (scene?.background?.isTexture) uniqueTextures.add(scene.background);
  if (scene?.environment?.isTexture) uniqueTextures.add(scene.environment);
  for (const tex of options.extraTextures || []) if (tex?.isTexture) uniqueTextures.add(tex);

  if (scene && typeof scene.traverse === 'function') {
    scene.traverse((obj) => {
      if (!obj) return;
      if (obj.isMesh) totalMeshes += 1;
      if (!includeHidden && !isVisibleInSubtree(obj, scene)) return;
      if (obj.isMesh) {
        meshes += 1;
        if (obj.isInstancedMesh) instancedMeshes += 1;
      }
      if (obj.geometry) uniqueGeometries.add(obj.geometry);
      if (obj.material) collectMaterialTextures(obj.material, uniqueTextures);
      const counts = countDrawableGeometry(obj);
      vertices += counts.vertices;
      triangles += counts.triangles;
      estimatedDrawCalls += counts.drawCalls;
    });
  }

  let geometryBytes = 0;
  for (const geo of uniqueGeometries) geometryBytes += estimateGeometryBytes(geo);
  let textureBytes = 0;
  for (const tex of uniqueTextures) textureBytes += estimateTextureBytes(tex);

  const rendererDrawCalls = Number(options.renderer?.info?.render?.calls) || 0;
  const drawCalls = rendererDrawCalls > 0 ? Math.max(estimatedDrawCalls, rendererDrawCalls) : estimatedDrawCalls;

  const metrics = {
    vertices,
    triangles,
    meshes,
    totalMeshes,
    instancedMeshes,
    drawCalls,
    estimatedDrawCalls,
    rendererDrawCalls,
    geometries: uniqueGeometries.size,
    geometryBytes,
    textures: uniqueTextures.size,
    textureBytes,
    frameMs,
  };

  const checks = [
    ['vertices', metrics.vertices, limits.maxVertices, '渲染顶点数超限'],
    ['triangles', metrics.triangles, limits.maxTriangles, '渲染三角形数超限'],
    ['meshes', metrics.meshes, limits.maxMeshes, '可见 Mesh 数量超限'],
    ['drawCalls', metrics.drawCalls, limits.maxDrawCalls, 'DrawCall 数量超限'],
    ['geometryBytes', metrics.geometryBytes, limits.maxGeometryBytes, '几何缓冲内存超限'],
    ['textureBytes', metrics.textureBytes, limits.maxTextureBytes, '纹理显存估算超限'],
    ['frameMs', metrics.frameMs, limits.maxFrameMs, '单帧执行耗时超限'],
  ];

  const violations = [];
  for (const [metric, actual, limit, label] of checks) {
    if (!Number.isFinite(limit) || limit <= 0 || actual <= limit) continue;
    violations.push({
      metric,
      actual,
      limit,
      ratio: round4(actual / limit),
      severity: mode === 'enforce' ? 'error' : 'warn',
      message: `${label}：${actual} > ${limit}`,
    });
  }

  return {
    schema: 1,
    mode,
    ok: violations.length === 0,
    frame: options.frame != null ? Math.round(Number(options.frame)) : null,
    time: options.time != null ? round4(Number(options.time)) : null,
    metrics,
    limits,
    violations,
  };
}

/** 将 BudgetReport 序列化为可复现的规范化诊断 JSON（字段顺序固定）。 */
export function formatBudgetReportJSON(report, { indent = 2 } = {}) {
  const m = report.metrics;
  const l = report.limits;
  const canonical = {
    schema: report.schema ?? 1,
    mode: report.mode,
    ok: Boolean(report.ok),
    frame: report.frame ?? null,
    time: report.time ?? null,
    metrics: {
      vertices: m.vertices,
      triangles: m.triangles,
      meshes: m.meshes,
      totalMeshes: m.totalMeshes,
      instancedMeshes: m.instancedMeshes,
      drawCalls: m.drawCalls,
      estimatedDrawCalls: m.estimatedDrawCalls,
      rendererDrawCalls: m.rendererDrawCalls,
      geometries: m.geometries,
      geometryBytes: m.geometryBytes,
      textures: m.textures,
      textureBytes: m.textureBytes,
      frameMs: round4(m.frameMs),
    },
    limits: {
      maxVertices: l.maxVertices,
      maxTriangles: l.maxTriangles,
      maxDrawCalls: l.maxDrawCalls,
      maxMeshes: l.maxMeshes,
      maxGeometryBytes: l.maxGeometryBytes,
      maxTextureBytes: l.maxTextureBytes,
      maxFrameMs: l.maxFrameMs,
    },
    violations: (report.violations || []).map((v) => ({
      metric: v.metric,
      actual: v.actual,
      limit: v.limit,
      ratio: round4(v.ratio),
      severity: v.severity,
      message: v.message,
    })),
  };
  return JSON.stringify(canonical, null, indent);
}

/** 创建带状态追踪的场景资源配额守卫（支持 warn / enforce 模式、峰值追踪与可选时钟注入）。 */
export function createStageBudgetGuard({
  mode = 'warn',
  preset = 'standard',
  limits = null,
  includeHidden = false,
  clock = null,
  onViolation = null,
} = {}) {
  const resolvedMode = mode === 'enforce' ? 'enforce' : 'warn';
  const resolvedLimits = resolveLimits(preset, limits);
  const clockFn = typeof clock === 'function' ? clock : null;
  const violationHandler = typeof onViolation === 'function' ? onViolation : null;

  const emptyPeak = () => ({
    vertices: 0,
    triangles: 0,
    meshes: 0,
    drawCalls: 0,
    geometryBytes: 0,
    textureBytes: 0,
    frameMs: 0,
  });

  let auditedFrames = 0;
  let violationFrames = 0;
  let lastReport = null;
  let peak = emptyPeak();

  function reset() {
    auditedFrames = 0;
    violationFrames = 0;
    lastReport = null;
    peak = emptyPeak();
  }

  function audit(scene, opts = {}) {
    const report = auditStageScene(scene, {
      mode: opts.mode ?? resolvedMode,
      limits: opts.limits ? resolveLimits(preset, { ...resolvedLimits, ...opts.limits }) : resolvedLimits,
      includeHidden: opts.includeHidden ?? includeHidden,
      frame: opts.frame,
      time: opts.time,
      frameMs: opts.frameMs,
      renderer: opts.renderer,
      extraTextures: opts.extraTextures,
    });
    auditedFrames += 1;
    if (!report.ok) violationFrames += 1;
    for (const k of Object.keys(peak)) if (report.metrics[k] > peak[k]) peak[k] = report.metrics[k];
    lastReport = report;
    if (!report.ok) {
      if (violationHandler) violationHandler(report);
      if (report.mode === 'enforce') throw new StageBudgetError(report);
    }
    return report;
  }

  function measureFrame(renderFn, scene, opts = {}) {
    let frameMs = Number(opts.frameMs) || 0;
    let result;
    if (clockFn) {
      const t0 = clockFn();
      result = renderFn();
      frameMs = Math.max(0, round4(clockFn() - t0));
    } else {
      result = renderFn();
    }
    return { result, report: audit(scene, { ...opts, frameMs }) };
  }

  function getSummary() {
    return {
      schema: 1,
      mode: resolvedMode,
      auditedFrames,
      violationFrames,
      ok: violationFrames === 0,
      limits: { ...resolvedLimits },
      peak: { ...peak },
      lastReport,
    };
  }

  return {
    audit,
    measureFrame,
    reset,
    getLastReport: () => lastReport,
    getSummary,
    toJSON: (opts) => (lastReport ? formatBudgetReportJSON(lastReport, opts) : JSON.stringify(getSummary(), null, 2)),
    get mode() {
      return resolvedMode;
    },
    get limits() {
      return { ...resolvedLimits };
    },
  };
}
