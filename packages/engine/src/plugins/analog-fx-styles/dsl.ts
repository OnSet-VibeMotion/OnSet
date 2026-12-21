/**
 * 声明式模拟后处理滤镜链 DSL 解析、校验与序列化（TypeScript 引擎侧实现，与 analog-fx/dsl.js 保持语义一致）。
 *
 * 语法示例：
 *   "vhs-tape+crt-tube?vhs-tape.track=0.6&crt-tube.scanline=0.4"
 *   "retro-vhs-tape"（自动展开 filters.json 中登记的组合预设链）
 */
import { type AnalogFilterCatalog, type AnalogFilterEntry, loadAnalogFilterCatalog } from './filters';

export interface ParsedAnalogPass {
  id: string;
  params: Record<string, number>;
}

export interface ParsedAnalogChain {
  raw: string;
  passes: ParsedAnalogPass[];
}

export interface ParseAnalogChainOptions {
  /** 超界参数是否直接报错（默认 true）；设 false 且 clamp=true 时钳制到 [min, max]。 */
  strict?: boolean;
  /** 非严格模式下将越界数值钳制到合法范围。 */
  clamp?: boolean;
  /** 可选自定义目录（测试用）。 */
  catalog?: AnalogFilterCatalog;
}

function defaultParams(entry: AnalogFilterEntry): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, spec] of Object.entries(entry.params)) out[k] = spec.default;
  return out;
}

/**
 * 解析并校验声明式滤镜链 DSL，返回标准化 Pass 列表与每个滤镜的完整参数表。
 */
export function parseAnalogFilterChain(dsl: string, options: ParseAnalogChainOptions = {}): ParsedAnalogChain {
  const strict = options.strict !== false;
  const clamp = options.clamp === true;
  const catalog = options.catalog ?? loadAnalogFilterCatalog();

  if (typeof dsl !== 'string') throw new Error('滤镜链 DSL 必须是字符串');
  const trimmed = dsl.trim();
  if (!trimmed) throw new Error('滤镜链 DSL 不能为空');

  const resolved = Object.hasOwn(catalog.presets, trimmed) ? catalog.presets[trimmed]! : trimmed;
  const qIndex = resolved.indexOf('?');
  const chainPart = (qIndex >= 0 ? resolved.slice(0, qIndex) : resolved).trim();
  const queryPart = qIndex >= 0 ? resolved.slice(qIndex + 1).trim() : '';
  if (!chainPart) throw new Error(`滤镜链缺少滤镜列表：${dsl}`);

  const specById = new Map(catalog.filters.map((f) => [f.id, f]));
  const passes: ParsedAnalogPass[] = [];
  const passById = new Map<string, ParsedAnalogPass>();

  for (const rawId of chainPart.split('+')) {
    const id = rawId.trim();
    if (!id) throw new Error(`滤镜链中存在空滤镜段：${dsl}`);
    const spec = specById.get(id);
    if (!spec) {
      throw new Error(`未知模拟滤镜 "${id}"（可用：${catalog.filters.map((f) => f.id).join(', ')}）`);
    }
    if (passById.has(id)) throw new Error(`滤镜链中重复声明了滤镜 "${id}"`);
    const pass: ParsedAnalogPass = { id, params: defaultParams(spec) };
    passes.push(pass);
    passById.set(id, pass);
  }

  if (queryPart) {
    for (const rawPair of queryPart.split('&')) {
      const token = rawPair.trim();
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
        if (!passById.has(targetId)) {
          throw new Error(`参数 "${key}" 引用了未在滤镜链中的滤镜 "${targetId}"`);
        }
      } else {
        paramName = key;
        const owners = passes.filter((p) => Object.hasOwn(specById.get(p.id)!.params, paramName));
        if (owners.length === 0) throw new Error(`未知滤镜参数 "${paramName}"`);
        if (owners.length > 1) {
          throw new Error(`滤镜参数 "${paramName}" 在多个滤镜中存在歧义，请写成 "${owners[0]!.id}.${paramName}=..."`);
        }
        targetId = owners[0]!.id;
      }

      const targetParams = specById.get(targetId)!.params;
      if (!Object.hasOwn(targetParams, paramName)) {
        throw new Error(`滤镜 "${targetId}" 不支持参数 "${paramName}"`);
      }
      const paramSpec = targetParams[paramName]!;
      if (num < paramSpec.min || num > paramSpec.max) {
        if (clamp && !strict) {
          passById.get(targetId)!.params[paramName] = Math.min(paramSpec.max, Math.max(paramSpec.min, num));
          continue;
        }
        throw new Error(
          `滤镜参数 "${targetId}.${paramName}" 超出范围 [${paramSpec.min}, ${paramSpec.max}]：收到 ${num}`,
        );
      }
      passById.get(targetId)!.params[paramName] = num;
    }
  }

  return { raw: resolved, passes };
}

/** 将已解析的 Pass 列表重新序列化为规范声明式滤镜链 DSL 字符串。 */
export function formatAnalogFilterChain(
  passes: readonly ParsedAnalogPass[],
  catalog: AnalogFilterCatalog = loadAnalogFilterCatalog(),
): string {
  if (!Array.isArray(passes) || passes.length === 0) throw new Error('滤镜链不能为空');
  const specById = new Map(catalog.filters.map((f) => [f.id, f]));
  const ids: string[] = [];
  const pairs: string[] = [];
  for (const pass of passes) {
    const spec = specById.get(pass.id);
    if (!spec) throw new Error(`未知模拟滤镜 "${pass.id}"`);
    ids.push(pass.id);
    for (const [k, def] of Object.entries(spec.params)) {
      const val = pass.params[k] !== undefined ? Number(pass.params[k]) : def.default;
      if (val !== def.default) {
        pairs.push(`${pass.id}.${k}=${String(val)}`);
      }
    }
  }
  return pairs.length > 0 ? `${ids.join('+')}?${pairs.join('&')}` : ids.join('+');
}
