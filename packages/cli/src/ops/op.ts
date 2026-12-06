/**
 * 操作表：onset 的每一条制作步骤是一个 Op——名字、说明、具名参数、处理函数。
 *
 * 编排工具与渲染器经工具服务（MCP）调用的工具、客户端后端跑的写任务，以及独立 CLI（`@onset-vibemotion/cli`），
 * 都直接从这张表来：工具名就是 Op 的 name，参数就是 params，结果是处理函数写下的文字加结构化的 data；
 * 命令行（`onset beat import …`）由 ops/cli.ts 适配。
 *
 * 说明与例子按工具的写法写（`beat_cues({"scenes": "scenes/"})`），不写 `onset <命令>`：
 * agent 拿到什么就照着调什么，写成命令行它就会去终端里找 onset。
 */
import type { Out } from '../cobra';

/** 参数类型。strings 是字符串数组；duration 按字符串传（例如 "90s"），与 Go 的 time.Duration 写法相同。 */
export type ParamType = 'string' | 'boolean' | 'integer' | 'number' | 'strings' | 'duration';

export interface ParamSpec {
  type: ParamType;
  description: string;
  /** 缺省值。没写的参数处理函数拿到这里的值（strings 缺省 []，boolean 缺省 false，数字缺省 0，字符串缺省 ''）。 */
  default?: string | number | boolean | string[];
  /** 必填。 */
  required?: boolean;
  /** 合法枚举值（可选）；normalizeParams 校验并在 --help 与 JSON Schema 中列出。 */
  enum?: readonly string[];
  /** CLI 模式下允许用 @<path> 或 @- 从文件/stdin 读取长文本或 JSON 参数。 */
  fileRef?: boolean;
  /**
   * 命令行适配：作为位置参数时的次序（0 起）。`'rest'` 收下剩余的全部位置参数（只能用于 strings）。
   * 不写的参数在命令行里是 --flag。
   */
  positional?: number | 'rest';
  /** 命令行适配：flag 名，缺省是参数名把下划线换成连字符。 */
  flag?: string;
  /** 命令行适配：单字母简写。 */
  shorthand?: string;
  /** 仅 CLI 模式可用：不进 MCP 工具列表，工具服务与客户端执行进程忽略调用方传来的值。 */
  cliOnly?: boolean;
}

/** 处理函数能用的环境。 */
export interface OpContext {
  /** 给人（以及 agent）看的结果文字与进度。 */
  out: Out;
  /** 警告与诊断。工具服务里与 out 合在一起交给 agent。 */
  err: Out;
  /** 取消信号：工具服务里 job_cancel、客户端里「取消」都走这里。 */
  signal: AbortSignal;
  /** 关闭 AI CLI 权限隔离（危险）；只对会启动 AI CLI 的操作有意义。 */
  unsafe: boolean;
  /** 调用来源：cli 表示经命令行直接触发，worker 表示经 MCP / 客户端执行进程（__op）触发。 */
  invocation?: 'cli' | 'worker';
}

/** 处理函数的结构化结果。文字部分是写进 ctx.out 的内容。 */
export interface OpResult {
  data?: unknown;
}

export type ParamValues = Record<string, unknown>;

/** 谁能调用：orchestrator 是编排工具（以及客户端后端），renderer 是渲染器，cli 只在命令行里出现。 */
export type OpScope = 'orchestrator' | 'renderer' | 'cli';

export interface Op {
  /** 工具名，小写加下划线，例如 beat_import。 */
  name: string;
  /** 命令行里的路径，例如 ['beat', 'import']。 */
  cli: string[];
  /** 一句话说明，进工具列表。 */
  summary: string;
  /** 完整说明，tool_help 返回。 */
  description?: string;
  /** 例子，按工具写法：`beat_import({"music": "~/Music/track.mp3"})`；单独一行 `# …` 是说明，可以留空行分组。 */
  examples?: string[];
  params: Record<string, ParamSpec>;
  /** 缺省 ['orchestrator']。 */
  scopes?: OpScope[];
  /** 客户端对话里显示这次调用时的说法（内置插件的操作经 /api/stations 交给界面）。 */
  verb?: string;
  /** 命令行适配：不解析参数，原样交给 rawArgs（hyperframes 透传用）。 */
  passthrough?: boolean;
  run(params: ParamValues, ctx: OpContext): void | OpResult | Promise<void | OpResult>;
}

/** 参数校验或调用方式不对：工具服务把它原样交给 agent，不当成操作失败的堆栈（与内置插件的操作同一个类）。 */
export { ParamError } from '@onset/engine/opkit';

import { ParamError } from '@onset/engine/opkit';

const registry = new Map<string, Op>();

/** 登记一条操作。名字重复直接报错：两条同名的工具 agent 分不清。 */
export function defineOp(op: Op): Op {
  if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(op.name)) throw new Error(`操作名 ${op.name} 要是小写加下划线`);
  if (registry.has(op.name)) throw new Error(`操作 ${op.name} 登记了两次`);
  for (const [key, spec] of Object.entries(op.params)) {
    if (!/^[a-z][a-z0-9_]*$/.test(key)) throw new Error(`${op.name} 的参数名 ${key} 要是小写加下划线`);
    if (spec.positional === 'rest' && spec.type !== 'strings')
      throw new Error(`${op.name} 的 ${key}：收剩余位置参数的只能是 strings`);
  }
  registry.set(op.name, op);
  return op;
}

/** 撤掉一条操作：只给内置插件撤销登记用（测试里登记的假插件）。 */
export function removeOp(name: string): void {
  registry.delete(name);
}

export function allOps(): Op[] {
  return [...registry.values()];
}

export function findOp(name: string): Op | undefined {
  return registry.get(name);
}

export function opScopes(op: Op): OpScope[] {
  return op.scopes ?? ['orchestrator'];
}

/** 参数的缺省值。 */
export function defaultValue(spec: ParamSpec): unknown {
  if (spec.default !== undefined) return Array.isArray(spec.default) ? [...spec.default] : spec.default;
  switch (spec.type) {
    case 'boolean':
      return false;
    case 'integer':
    case 'number':
      return 0;
    case 'strings':
      return [];
    default:
      return '';
  }
}

const ProvidedParamsKey = Symbol('onset.providedParams');

/** 判断某参数是否在本次调用里由调用方显式传入（用于区分“未传”与“显式传空串/空数组”）。 */
export function isParamProvided(params: ParamValues, key: string): boolean {
  const set = (params as Record<symbol, unknown>)[ProvidedParamsKey];
  if (set instanceof Set) return set.has(key);
  return Object.hasOwn(params, key) && params[key] !== undefined && params[key] !== null;
}

/** 将预处理阶段补写进 params 的字段标记为已提供，确保跨进程序列化时不会丢失。 */
export function markParamProvided(params: ParamValues, key: string): void {
  const set = (params as Record<symbol, unknown>)[ProvidedParamsKey];
  if (set instanceof Set) set.add(key);
}

/**
 * 序列化给执行进程（__op）的参数：若由 normalizeParams 构造，只发送显式传入（或预处理补写）的键，
 * 避免未传字段的默认值跨进程后被执行端误判为显式输入。
 */
export function serializeWorkerParams(params: ParamValues): ParamValues {
  const set = (params as Record<symbol, unknown>)[ProvidedParamsKey];
  if (!(set instanceof Set)) return params;
  const out: ParamValues = {};
  for (const key of set) {
    if (Object.hasOwn(params, key)) out[key] = params[key];
  }
  return out;
}

export interface NormalizeOptions {
  /** 调用上下文：mcp（默认，输出工具名与 tool_help）或 cli（输出 onset 命令与 --kebab-case flag）。 */
  mode?: 'mcp' | 'cli';
}

function formatCaller(op: Op, mode: 'mcp' | 'cli'): string {
  return mode === 'cli' && op.cli.length > 0 ? `onset ${op.cli.join(' ')}` : op.name;
}

function formatParamName(key: string, spec: ParamSpec | undefined, mode: 'mcp' | 'cli'): string {
  if (mode !== 'cli') return key;
  if (spec?.positional !== undefined) return `位置参数 ${key.toUpperCase()}`;
  return `--${spec?.flag ?? key.replace(/_/g, '-')}`;
}

/**
 * 校验并补齐一次调用的参数：未知参数、类型不对、缺必填或枚举越界都抛 ParamError。
 * 工具服务与客户端后端都经这里，命令行适配已经按类型解析过，也再过一遍。
 */
export function normalizeParams(op: Op, input: ParamValues, options: NormalizeOptions = {}): ParamValues {
  const mode = options.mode ?? 'mcp';
  const caller = formatCaller(op, mode);
  const out: ParamValues = {};
  const provided = new Set<string>();
  for (const key of Object.keys(input)) {
    if (input[key] === undefined || input[key] === null) continue;
    if (!op.params[key]) {
      const hint =
        mode === 'cli' ? `用 \`${caller} --help\` 查看用法` : `参数怎么填用 tool_help({"tool": "${op.name}"}) 查`;
      throw new ParamError(`${caller} 没有参数 ${formatParamName(key, undefined, mode)}（${hint}）`);
    }
  }
  for (const [key, spec] of Object.entries(op.params)) {
    const raw = input[key];
    if (raw === undefined || raw === null) {
      if (spec.required) {
        const paramLabel = formatParamName(key, spec, mode);
        const enumHint = spec.enum && spec.enum.length > 0 ? `（可选：${spec.enum.join(' | ')}）` : '';
        const helpHint = mode === 'cli' ? `；用 \`${caller} --help\` 查看用法` : '';
        throw new ParamError(`${caller} 缺少参数 ${paramLabel}：${spec.description}${enumHint}${helpHint}`);
      }
      out[key] = defaultValue(spec);
      continue;
    }
    provided.add(key);
    const coerced = coerce(op, key, spec, raw, mode);
    validateEnum(op, key, spec, coerced, mode);
    out[key] = coerced;
  }
  Object.defineProperty(out, ProvidedParamsKey, { value: provided, enumerable: false });
  return out;
}

/** 工具与客户端入口：旧会话可能仍传仅命令行参数，统一丢弃并补缺省值。 */
export function normalizeToolParams(op: Op, input: ParamValues): ParamValues {
  const values = { ...input };
  for (const [key, spec] of Object.entries(op.params)) if (spec.cliOnly) delete values[key];
  return normalizeParams(op, values, { mode: 'mcp' });
}

function validateEnum(op: Op, key: string, spec: ParamSpec, value: unknown, mode: 'mcp' | 'cli'): void {
  if (!spec.enum || spec.enum.length === 0) return;
  const caller = formatCaller(op, mode);
  const paramLabel = formatParamName(key, spec, mode);
  const allowed = spec.enum.join(' | ');
  if (spec.type === 'strings' && Array.isArray(value)) {
    for (const item of value) {
      if (!spec.enum.includes(String(item))) {
        throw new ParamError(
          `${caller} 的参数 ${paramLabel} 包含不支持的值 ${JSON.stringify(item)}（可选：${allowed}）`,
        );
      }
    }
    return;
  }
  const text = String(value);
  if (!spec.required && text === '') return;
  if (!spec.enum.includes(text)) {
    throw new ParamError(`${caller} 的参数 ${paramLabel} 不支持 ${JSON.stringify(text)}（可选：${allowed}）`);
  }
}

function coerce(op: Op, key: string, spec: ParamSpec, raw: unknown, mode: 'mcp' | 'cli'): unknown {
  const caller = formatCaller(op, mode);
  const paramLabel = formatParamName(key, spec, mode);
  const bad = (want: string) =>
    new ParamError(`${caller} 的参数 ${paramLabel} 要是${want}，收到 ${JSON.stringify(raw)}`);
  switch (spec.type) {
    case 'boolean':
      if (typeof raw === 'boolean') return raw;
      if (raw === 'true' || raw === 'false') return raw === 'true';
      throw bad('true 或 false');
    case 'integer': {
      const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
      if (typeof n === 'number' && Number.isInteger(n)) return n;
      throw bad('整数');
    }
    case 'number': {
      const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
      if (typeof n === 'number' && Number.isFinite(n)) return n;
      throw bad('数字');
    }
    case 'strings':
      if (Array.isArray(raw)) return raw.map((v) => String(v));
      if (typeof raw === 'string') return [raw];
      throw bad('字符串数组');
    default:
      if (typeof raw === 'string') return raw;
      if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
      throw bad('字符串');
  }
}

/** 工具调用写法，与提示词相同：`beat_cues({"scenes": "scenes/"})`。 */
export function callText(name: string, params: ParamValues = {}): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return `${name}()`;
  const value = (v: unknown): string =>
    Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(', ')}]` : JSON.stringify(v);
  return `${name}({${entries.map(([k, v]) => `${JSON.stringify(k)}: ${value(v)}`).join(', ')}})`;
}

/** 收集写进 Out 的文字。 */
export class TextSink implements Out {
  text = '';
  constructor(private readonly forward?: (chunk: string) => void) {}
  write(chunk: string): void {
    this.text += chunk;
    this.forward?.(chunk);
  }
}
