/**
 * analog-fx/dsl.js — 声明式模拟后处理滤镜链 DSL 解析器（零依赖浏览器 ESM，与 filters.json 同步）。
 *
 * 语法示例：
 *   "vhs-tape+crt-tube?vhs-tape.track=0.6&crt-tube.scanline=0.4"
 *   "film-grain+anamorphic-bloom?amount=0.35&anamorphic-bloom.tint=-0.25"
 *
 * 确定性保证：纯函数解析、严格参数范围校验/钳制，零外部依赖、零非确定性随机。
 */

export const FILTER_SPECS = Object.freeze({
  'vhs-tape': Object.freeze({
    id: 'vhs-tape',
    category: 'tape',
    stageOrder: 10,
    params: Object.freeze({
      track: Object.freeze({ default: 0.4, min: 0.0, max: 1.0 }),
      chroma: Object.freeze({ default: 0.45, min: 0.0, max: 1.0 }),
      jitter: Object.freeze({ default: 0.25, min: 0.0, max: 1.0 }),
      wear: Object.freeze({ default: 0.3, min: 0.0, max: 1.0 }),
    }),
  }),
  'crt-tube': Object.freeze({
    id: 'crt-tube',
    category: 'display',
    stageOrder: 60,
    params: Object.freeze({
      scanline: Object.freeze({ default: 0.45, min: 0.0, max: 1.0 }),
      curvature: Object.freeze({ default: 0.22, min: 0.0, max: 1.0 }),
      mask: Object.freeze({ default: 0.32, min: 0.0, max: 1.0 }),
      vignette: Object.freeze({ default: 0.35, min: 0.0, max: 1.0 }),
    }),
  }),
  'chroma-lens': Object.freeze({
    id: 'chroma-lens',
    category: 'optics',
    stageOrder: 20,
    params: Object.freeze({
      aberration: Object.freeze({ default: 0.3, min: 0.0, max: 1.0 }),
      distortion: Object.freeze({ default: 0.12, min: -0.5, max: 0.5 }),
      falloff: Object.freeze({ default: 0.24, min: 0.0, max: 1.0 }),
    }),
  }),
  'film-grain': Object.freeze({
    id: 'film-grain',
    category: 'film',
    stageOrder: 40,
    params: Object.freeze({
      amount: Object.freeze({ default: 0.32, min: 0.0, max: 1.0 }),
      size: Object.freeze({ default: 1.35, min: 0.5, max: 3.0 }),
      halation: Object.freeze({ default: 0.25, min: 0.0, max: 1.0 }),
      warmth: Object.freeze({ default: 0.18, min: -0.5, max: 0.5 }),
    }),
  }),
  'scan-synth': Object.freeze({
    id: 'scan-synth',
    category: 'synth',
    stageOrder: 30,
    params: Object.freeze({
      displacement: Object.freeze({ default: 0.3, min: 0.0, max: 1.0 }),
      density: Object.freeze({ default: 0.5, min: 0.1, max: 1.0 }),
      phase: Object.freeze({ default: 0.25, min: 0.0, max: 1.0 }),
      tint: Object.freeze({ default: 0.4, min: 0.0, max: 1.0 }),
    }),
  }),
  'tape-glitch-wipe': Object.freeze({
    id: 'tape-glitch-wipe',
    category: 'transition',
    stageOrder: 50,
    params: Object.freeze({
      progress: Object.freeze({ default: 0.35, min: 0.0, max: 1.0 }),
      blocks: Object.freeze({ default: 0.55, min: 0.0, max: 1.0 }),
      desync: Object.freeze({ default: 0.45, min: 0.0, max: 1.0 }),
    }),
  }),
  'signal-dropout': Object.freeze({
    id: 'signal-dropout',
    category: 'tape',
    stageOrder: 25,
    params: Object.freeze({
      intensity: Object.freeze({ default: 0.28, min: 0.0, max: 1.0 }),
      rate: Object.freeze({ default: 0.35, min: 0.0, max: 1.0 }),
      streak: Object.freeze({ default: 0.5, min: 0.0, max: 1.0 }),
    }),
  }),
  'anamorphic-bloom': Object.freeze({
    id: 'anamorphic-bloom',
    category: 'optics',
    stageOrder: 35,
    params: Object.freeze({
      threshold: Object.freeze({ default: 0.68, min: 0.1, max: 0.98 }),
      intensity: Object.freeze({ default: 0.4, min: 0.0, max: 1.5 }),
      streak: Object.freeze({ default: 0.55, min: 0.0, max: 1.0 }),
      tint: Object.freeze({ default: 0.35, min: -1.0, max: 1.0 }),
    }),
  }),
});

export const ANALOG_FILTER_IDS = Object.freeze(Object.keys(FILTER_SPECS));

export const ANALOG_PRESET_CHAINS = Object.freeze({
  'retro-vhs-tape':
    'vhs-tape+chroma-lens+signal-dropout?vhs-tape.track=0.45&vhs-tape.chroma=0.5&chroma-lens.aberration=0.22&signal-dropout.intensity=0.24',
  'cyber-crt-terminal':
    'crt-tube+scan-synth+anamorphic-bloom?crt-tube.scanline=0.55&crt-tube.curvature=0.28&scan-synth.displacement=0.26&anamorphic-bloom.intensity=0.42',
  'cinema-film-narrative':
    'film-grain+chroma-lens+anamorphic-bloom?film-grain.amount=0.36&film-grain.halation=0.3&chroma-lens.aberration=0.18&anamorphic-bloom.intensity=0.38&anamorphic-bloom.tint=-0.3',
  'glitch-wipe-opener':
    'tape-glitch-wipe+vhs-tape+crt-tube?tape-glitch-wipe.progress=0.35&vhs-tape.track=0.58&crt-tube.scanline=0.34',
});

function defaultParamsFor(filterId) {
  const spec = FILTER_SPECS[filterId];
  const out = {};
  for (const [k, def] of Object.entries(spec.params)) out[k] = def.default;
  return out;
}

/**
 * 解析声明式滤镜链 DSL 字符串，返回按声明顺序（或指定排序）排列的 pass 数组。
 * @param {string} dsl
 * @param {{ strict?: boolean, clamp?: boolean }} [options]
 * @returns {{ raw: string, passes: Array<{ id: string, params: Record<string, number> }> }}
 */
export function parseFilterChain(dsl, options = {}) {
  const strict = options.strict !== false;
  const clamp = options.clamp === true;
  if (typeof dsl !== 'string') throw new Error('滤镜链 DSL 必须是字符串');
  const trimmed = dsl.trim();
  if (!trimmed) throw new Error('滤镜链 DSL 不能为空');

  const resolved = Object.prototype.hasOwnProperty.call(ANALOG_PRESET_CHAINS, trimmed)
    ? ANALOG_PRESET_CHAINS[trimmed]
    : trimmed;
  const qIndex = resolved.indexOf('?');
  const chainPart = (qIndex >= 0 ? resolved.slice(0, qIndex) : resolved).trim();
  const queryPart = qIndex >= 0 ? resolved.slice(qIndex + 1).trim() : '';
  if (!chainPart) throw new Error(`滤镜链缺少滤镜列表：${dsl}`);

  const rawIds = chainPart.split('+').map((s) => s.trim());
  const passes = [];
  const byId = new Map();

  for (const id of rawIds) {
    if (!id) throw new Error(`滤镜链中存在空滤镜段：${dsl}`);
    if (!Object.prototype.hasOwnProperty.call(FILTER_SPECS, id)) {
      throw new Error(`未知模拟滤镜 "${id}"（可用：${ANALOG_FILTER_IDS.join(', ')}）`);
    }
    if (byId.has(id)) throw new Error(`滤镜链中重复声明了滤镜 "${id}"`);
    const entry = { id, params: defaultParamsFor(id) };
    passes.push(entry);
    byId.set(id, entry);
  }

  if (queryPart) {
    for (const pair of queryPart.split('&')) {
      const token = pair.trim();
      if (!token) continue;
      const eq = token.indexOf('=');
      if (eq <= 0 || eq === token.length - 1) {
        throw new Error(`滤镜参数格式错误 "${token}"（期望 filter.param=number）`);
      }
      const key = token.slice(0, eq).trim();
      const valStr = token.slice(eq + 1).trim();
      const num = Number(valStr);
      if (!Number.isFinite(num)) {
        throw new Error(`滤镜参数 "${key}" 的值不是有效数字："${valStr}"`);
      }

      let targetId = '';
      let paramName = '';
      const dot = key.indexOf('.');
      if (dot >= 0) {
        targetId = key.slice(0, dot).trim();
        paramName = key.slice(dot + 1).trim();
        if (!byId.has(targetId)) {
          throw new Error(`参数 "${key}" 引用了未在滤镜链中的滤镜 "${targetId}"`);
        }
      } else {
        paramName = key;
        const owners = passes.filter((p) => Object.prototype.hasOwnProperty.call(FILTER_SPECS[p.id].params, paramName));
        if (owners.length === 0) throw new Error(`未知滤镜参数 "${paramName}"`);
        if (owners.length > 1) {
          throw new Error(`滤镜参数 "${paramName}" 在多个滤镜中存在歧义，请写成 "${owners[0].id}.${paramName}=..."`);
        }
        targetId = owners[0].id;
      }

      const targetParams = FILTER_SPECS[targetId].params;
      if (!Object.prototype.hasOwnProperty.call(targetParams, paramName)) {
        throw new Error(`滤镜 "${targetId}" 不支持参数 "${paramName}"`);
      }
      const paramSpec = targetParams[paramName];
      if (num < paramSpec.min || num > paramSpec.max) {
        if (clamp && !strict) {
          byId.get(targetId).params[paramName] = Math.min(paramSpec.max, Math.max(paramSpec.min, num));
          continue;
        }
        throw new Error(
          `滤镜参数 "${targetId}.${paramName}" 超出范围 [${paramSpec.min}, ${paramSpec.max}]：收到 ${num}`,
        );
      }
      byId.get(targetId).params[paramName] = num;
    }
  }

  return { raw: resolved, passes };
}

/** 将已解析的滤镜链重新序列化为规范声明式 DSL 字符串。 */
export function formatFilterChain(passes) {
  if (!Array.isArray(passes) || passes.length === 0) throw new Error('滤镜链不能为空');
  const ids = [];
  const pairs = [];
  for (const pass of passes) {
    const spec = FILTER_SPECS[pass.id];
    if (!spec) throw new Error(`未知模拟滤镜 "${pass.id}"`);
    ids.push(pass.id);
    for (const [k, def] of Object.entries(spec.params)) {
      const val = pass.params && pass.params[k] !== undefined ? Number(pass.params[k]) : def.default;
      if (val !== def.default) {
        pairs.push(`${pass.id}.${k}=${String(val)}`);
      }
    }
  }
  return pairs.length > 0 ? `${ids.join('+')}?${pairs.join('&')}` : ids.join('+');
}
