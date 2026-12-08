/**
 * 操作表的命令行适配：将操作表（ops/op.ts）中的每条操作挂进 cobra 命令树，
 * 自动渲染真实 CLI 示例、必填标记、全局 --json 与 --input-json / @file 参数读取。
 */
import { marshalIndent } from '@onset/engine/gojson';
import { Command, type Out, type PositionalArgs, parseDuration, type Ref, ref } from '../cobra';
import {
  defaultReadStdin,
  flagName,
  formatFlagUsage,
  loadInputJson,
  renderCliExample,
  renderCliExamples,
  resolveAtFileValue,
  supportsFileRef,
} from './cli_format';
import { allOps, normalizeParams, type Op, ParamError, type ParamValues } from './op';

export { flagName, renderCliExample, renderCliExamples };

/** 命令组（`onset beat`、`onset memory` 这一层）的说明。 */
export interface Group {
  path: string[];
  summary: string;
  description?: string;
}

export interface OpCommandOptions {
  json?: Ref<boolean>;
  inputJson?: Ref<string>;
  readStdin?: () => string;
}

const groups = new Map<string, Group>();

export function defineGroup(group: Group): Group {
  groups.set(group.path.join(' '), group);
  return group;
}

function positionalUse(op: Op): string {
  const pos = Object.entries(op.params)
    .filter(([, s]) => s.positional !== undefined)
    .sort(
      ([, a], [, b]) =>
        (a.positional === 'rest' ? 1e9 : (a.positional as number)) -
        (b.positional === 'rest' ? 1e9 : (b.positional as number)),
    );
  return pos
    .map(([k, s]) => {
      const name = k.toUpperCase();
      if (s.positional === 'rest') return s.required ? `${name}...` : `[${name}...]`;
      return s.required ? name : `[${name}]`;
    })
    .join(' ');
}

function positionalCheck(op: Op, inputJson?: Ref<string>): PositionalArgs {
  const fixed = Object.values(op.params).filter((s) => typeof s.positional === 'number');
  const rest = Object.values(op.params).find((s) => s.positional === 'rest');
  const min = fixed.filter((s) => s.required).length + (rest?.required ? 1 : 0);
  const max = rest ? Infinity : fixed.length;
  return (cmd, args) => {
    const hasInputJson = Boolean(inputJson && inputJson.value.trim() !== '');
    if (max === 0 && args.length > 0)
      throw new Error(
        `${cmd.commandPath()} 不接受位置参数，实际收到 ${args.length} 个：${args.join(' ')}；用法：${cmd.useLine()}`,
      );
    if (args.length > max || (!hasInputJson && args.length < min)) {
      const want = max === Infinity ? `至少 ${min} 个` : min === max ? `${min} 个` : `${min} 到 ${max} 个`;
      throw new Error(`${cmd.commandPath()} 需要 ${want}位置参数，实际收到 ${args.length} 个；用法：${cmd.useLine()}`);
    }
  };
}

function buildLongDescription(op: Op): string {
  const base = op.description ?? '';
  if (!op.passthrough || op.cli.length === 0) return base;
  const pathText = `onset ${op.cli.join(' ')}`;
  const note = `透传边界：直接执行 \`${pathText} --help\` 会把 \`--help\` 透传给上游命令；查看 onset 自身包装说明与限制请运行 \`onset help ${op.cli.join(' ')}\`。`;
  return base ? `${base}\n\n${note}` : note;
}

/** 把一条操作做成命令。 */
export function opCommand(
  op: Op,
  stdout: Out,
  stderr: Out,
  unsafe: Ref<boolean>,
  opts: OpCommandOptions = {},
): Command {
  const refs = new Map<string, Ref<unknown>>();
  const leaf = op.cli[op.cli.length - 1]!;
  const use = [leaf, positionalUse(op)].filter((s) => s !== '').join(' ');
  const jsonMode = opts.json ?? ref(false);
  const inputJson = opts.inputJson ?? ref('');
  const readStdin = opts.readStdin ?? defaultReadStdin;

  const cmd = new Command({
    use,
    short: op.summary,
    long: buildLongDescription(op),
    example: renderCliExamples(op),
    disableFlagParsing: op.passthrough,
    args: op.passthrough ? undefined : positionalCheck(op, inputJson),
    runE: async (c, args) => {
      const values: ParamValues = {};
      if (op.passthrough) {
        values.args = args;
      } else {
        const cliValues: ParamValues = {};
        for (const [key, spec] of Object.entries(op.params)) {
          if (spec.positional === undefined) {
            const r = refs.get(key)!;
            // 没在命令行里写的参数交给 normalizeParams 补缺省值，免得 flag 的零值盖过 Op 的缺省。
            if (c.flags().changed(flagName(key, spec))) cliValues[key] = r.value;
            continue;
          }
          if (spec.positional === 'rest') {
            const start = Object.values(op.params).filter((s) => typeof s.positional === 'number').length;
            const rest = args.slice(start);
            if (rest.length > 0) cliValues[key] = rest;
          } else if (args[spec.positional] !== undefined) {
            cliValues[key] = args[spec.positional];
          }
        }
        // 在读取任何 stdin 前先检测重复消费冲突（如 --input-json - 与 @- 同时出现，或多个 @- 参数）。
        const inputSource = inputJson.value.trim();
        let stdinConsumers = inputSource === '-' ? 1 : 0;
        for (const [key, spec] of Object.entries(op.params)) {
          if (typeof cliValues[key] === 'string' && supportsFileRef(key, spec) && cliValues[key] === '@-') {
            stdinConsumers++;
          }
        }
        if (stdinConsumers > 1) {
          throw new ParamError(
            `onset ${op.cli.join(' ')} 不能同时在多个参数中从 stdin（- / @-）读取输入，请改用文件路径或合并到一个 --input-json -`,
          );
        }
        if (inputSource !== '') {
          const fromJson = loadInputJson(inputSource, readStdin);
          for (const key of Object.keys(fromJson)) {
            if (!Object.hasOwn(op.params, key)) {
              throw new ParamError(`onset ${op.cli.join(' ')} 的 --input-json 包含未知参数 ${key}`);
            }
            values[key] = fromJson[key];
          }
        }
        // 仅对命令行显式传入的参数解析 @file / @-（--input-json 中的字符串按字面值保留，不做隐式文件读取）。
        for (const [key, spec] of Object.entries(op.params)) {
          if (!Object.hasOwn(cliValues, key)) continue;
          const raw = cliValues[key];
          values[key] = typeof raw === 'string' ? resolveAtFileValue(op, key, spec, raw, readStdin) : raw;
        }
      }
      const normalized = normalizeParams(op, values, { mode: 'cli' });
      // 未自带局部 json 参数的操作，开启全局 --json 时将人类可读输出重定向到 stderr，stdout 输出单条合法 JSON。
      const wrapJson = !Object.hasOwn(op.params, 'json') && jsonMode.value;
      const result = await op.run(normalized, {
        out: wrapJson ? stderr : stdout,
        err: stderr,
        signal: c.context(),
        unsafe: unsafe.value,
        invocation: 'cli',
      });
      if (wrapJson) {
        stdout.write(
          marshalIndent({
            ok: true,
            command: op.cli.join(' '),
            op: op.name,
            data: result?.data ?? null,
          }) + '\n',
        );
      }
    },
  });
  if (!op.passthrough) {
    for (const [key, spec] of Object.entries(op.params)) {
      if (spec.positional !== undefined) continue;
      const name = flagName(key, spec);
      const usage = formatFlagUsage(key, spec);
      const short = spec.shorthand ?? '';
      const f = cmd.flags();
      switch (spec.type) {
        case 'boolean': {
          const r = ref(Boolean(spec.default ?? false));
          f.boolVar(r, name, r.value, usage, short);
          refs.set(key, r as Ref<unknown>);
          break;
        }
        case 'integer': {
          const r = ref(Number(spec.default ?? 0));
          f.intVar(r, name, r.value, usage, short);
          refs.set(key, r as Ref<unknown>);
          break;
        }
        case 'number': {
          const r = ref(Number(spec.default ?? 0));
          f.float64Var(r, name, r.value, usage, short);
          refs.set(key, r as Ref<unknown>);
          break;
        }
        case 'strings': {
          const r = ref<string[]>(Array.isArray(spec.default) ? [...spec.default] : []);
          f.stringArrayVar(r, name, r.value, usage, short);
          refs.set(key, r as Ref<unknown>);
          break;
        }
        case 'duration': {
          // 命令行照 Go 的写法解析（90s、2h），交给操作时转回字符串，与工具服务的写法一致。
          const def = String(spec.default ?? '0s');
          const r = ref(parseDuration(def));
          f.durationVar(r, name, r.value, usage, short);
          const text = {
            get value(): unknown {
              return durationText(r.value);
            },
            set value(_v: unknown) {},
          };
          refs.set(key, text as Ref<unknown>);
          break;
        }
        default: {
          const r = ref(String(spec.default ?? ''));
          f.stringVar(r, name, r.value, usage, short);
          refs.set(key, r as Ref<unknown>);
        }
      }
    }
  }
  return cmd;
}

/** Duration（纳秒）→ Go 写法，交给操作再解析。 */
function durationText(ns: number): string {
  return `${ns}ns`;
}

/** 把全部操作挂进根命令，按 cli 路径建出中间的命令组。 */
export function mountOps(
  root: Command,
  stdout: Out,
  stderr: Out,
  unsafe: Ref<boolean>,
  opts: OpCommandOptions = {},
): void {
  const groupCommands = new Map<string, Command>();
  const groupOf = (path: string[]): Command => {
    if (path.length === 0) return root;
    const key = path.join(' ');
    let g = groupCommands.get(key);
    if (g) return g;
    const parent = groupOf(path.slice(0, -1));
    const name = path[path.length - 1]!;
    // 命令行专用的内部命令（studio permission-mcp 等）先挂上了同名的组时，接着往里挂。
    const existing = parent.commands().find((c) => c.name() === name);
    if (existing) {
      groupCommands.set(key, existing);
      return existing;
    }
    const def = groups.get(key);
    g = new Command({ use: name, short: def?.summary ?? '', long: def?.description ?? '' });
    parent.addCommand(g);
    groupCommands.set(key, g);
    return g;
  };
  for (const op of allOps()) groupOf(op.cli.slice(0, -1)).addCommand(opCommand(op, stdout, stderr, unsafe, opts));
}
