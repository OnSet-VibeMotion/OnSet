/**
 * 操作表 CLI 适配辅助函数：
 * - 将 MCP 语法示例（op.examples）无损渲染为真实可执行 CLI 命令（renderCliExample）
 * - 为 flag 附加枚举提示与 (required) 必填标记
 * - 支持 --input-json <file|-> 与复杂参数的 @<filepath> / @- 读取
 */
import fs from 'node:fs';
import { type Op, ParamError, type ParamSpec, type ParamValues } from './op';

export function flagName(key: string, spec: ParamSpec): string {
  return spec.flag ?? key.replace(/_/g, '-');
}

/** 安全引用 shell 词元：普通路径/标识符保持裸写，含空白/引号/通配符时用单引号包裹。 */
function shellQuote(value: string): string {
  if (value === '') return "''";
  if (/^[A-Za-z0-9_./:@+=,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * 将一条 MCP 语法示例（如 `scene_run_all({"scenes": "scenes/", "force": true})`）
 * 转换为真实可执行的 CLI 命令行（`onset scene run-all scenes/ --force`）。
 * 注释行与空行原样保留；保持 op.examples 原值不动以 100% 兼容 MCP 契约。
 */
export function renderCliExample(op: Op, example: string): string {
  const trimmed = example.trim();
  if (trimmed === '' || trimmed.startsWith('#') || op.cli.length === 0) return example;
  const match = /^([a-z_]+)\((.*)\)(\s+#.*)?$/.exec(trimmed);
  if (!match || match[1] !== op.name) return example;

  const base = `onset ${op.cli.join(' ')}`;
  const rawArgs = match[2].trim();
  const comment = match[3] ?? '';
  if (rawArgs === '' || rawArgs === '{}') return base + comment;

  let parsed: Record<string, unknown>;
  try {
    const obj = JSON.parse(rawArgs) as unknown;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return example;
    parsed = obj as Record<string, unknown>;
  } catch {
    return example;
  }

  // 透传命令（如 hyperframes）：展开 subcommand 与 args 数组。
  if (op.passthrough) {
    const tokens: string[] = [base];
    if (typeof parsed.subcommand === 'string' && parsed.subcommand !== '') {
      tokens.push(shellQuote(parsed.subcommand));
    }
    if (Array.isArray(parsed.args)) {
      for (const item of parsed.args) tokens.push(shellQuote(String(item)));
    }
    return tokens.join(' ') + comment;
  }

  const posEntries = Object.entries(op.params)
    .filter(([, spec]) => spec.positional !== undefined)
    .sort(
      ([, a], [, b]) =>
        (a.positional === 'rest' ? 1e9 : (a.positional as number)) -
        (b.positional === 'rest' ? 1e9 : (b.positional as number)),
    );
  const posKeys = new Set(posEntries.map(([k]) => k));
  const tokens: string[] = [base];

  for (const [key, spec] of posEntries) {
    if (!Object.hasOwn(parsed, key) || parsed[key] === undefined || parsed[key] === null) continue;
    const val = parsed[key];
    if (spec.positional === 'rest' && Array.isArray(val)) {
      for (const item of val) tokens.push(shellQuote(String(item)));
    } else {
      tokens.push(shellQuote(String(val)));
    }
  }

  for (const [key, val] of Object.entries(parsed)) {
    if (posKeys.has(key) || val === undefined || val === null) continue;
    const spec = op.params[key];
    if (!spec) continue;
    const flag = `--${flagName(key, spec)}`;
    if (spec.type === 'boolean') {
      if (val === true) tokens.push(flag);
      else if (val === false) tokens.push(`${flag}=false`);
      continue;
    }
    if (spec.type === 'strings' && Array.isArray(val)) {
      for (const item of val) tokens.push(flag, shellQuote(String(item)));
      continue;
    }
    tokens.push(flag, shellQuote(String(val)));
  }

  return tokens.join(' ') + comment;
}

export function renderCliExamples(op: Op): string {
  return (op.examples ?? []).map((e) => (e.trim() === '' ? '' : `  ${renderCliExample(op, e)}`)).join('\n');
}

/** 构造 CLI --help 中 flag 的说明文本：附带合法枚举与 (required) 必填标记。 */
export function formatFlagUsage(key: string, spec: ParamSpec): string {
  let usage = spec.description;
  if (spec.enum && spec.enum.length > 0) {
    const missingAny = spec.enum.some((v) => !usage.includes(v));
    if (missingAny) usage += `（可选：${spec.enum.join(' | ')}）`;
  }
  if (supportsFileRef(key, spec) && !usage.includes('@')) {
    usage += '（支持 @file 或 @- 读取）';
  }
  if (spec.required) {
    usage += ' (required)';
  }
  return usage;
}

/** 判断参数在 CLI 下是否支持 @<filepath> / @- 自动读取文件内容。 */
export function supportsFileRef(key: string, spec: ParamSpec): boolean {
  if (spec.type !== 'string') return false;
  if (spec.fileRef !== undefined) return spec.fileRef;
  return key.endsWith('_json') || key === 'content' || key === 'params' || key === 'event';
}

export function defaultReadStdin(): string {
  return fs.readFileSync(0, 'utf8');
}

/** 解析单个参数的 @file / @- 引用；@@ 前缀转义为字面 @。 */
export function resolveAtFileValue(
  op: Op,
  key: string,
  spec: ParamSpec,
  raw: string,
  readStdin: () => string = defaultReadStdin,
): string {
  if (!supportsFileRef(key, spec)) return raw;
  if (!raw.startsWith('@') || raw.length === 1) return raw;
  if (raw.startsWith('@@')) return raw.slice(1);
  const target = raw.slice(1);
  const flag = spec.positional !== undefined ? key.toUpperCase() : `--${flagName(key, spec)}`;
  try {
    return target === '-' ? readStdin() : fs.readFileSync(target, 'utf8');
  } catch (err) {
    throw new ParamError(
      `onset ${op.cli.join(' ')} 无法读取参数 ${flag} 指定的文件 ${target}：${(err as Error).message}`,
    );
  }
}

/** 解析全局 --input-json <path|-> 传入的参数对象。 */
export function loadInputJson(source: string, readStdin: () => string = defaultReadStdin): ParamValues {
  const trimmed = source.trim();
  if (trimmed === '') return {};
  let rawText: string;
  try {
    rawText = trimmed === '-' ? readStdin() : fs.readFileSync(trimmed, 'utf8');
  } catch (err) {
    throw new ParamError(`无法读取 --input-json 指定的文件 ${trimmed}：${(err as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new ParamError(`--input-json 不是合法 JSON：${(err as Error).message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ParamError('--input-json 必须是 JSON 对象（例如 {"key": "value"}）');
  }
  return parsed as ParamValues;
}
