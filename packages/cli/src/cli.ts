/**
 * onset 的根命令与命令之间共用的小工具。
 *
 * 既是独立发布的 Agent-First CLI（@onset-vibemotion/cli），也是桌面客户端的后台运行器与 MCP 工具服务：
 * 制作步骤都是操作表里的操作（ops/），由 mountOps 挂进命令树；
 * 这里另挂几个核心入口（setup、init、install-cli 与 studio 下的两个 MCP 服务）。
 */
import * as envutil from '@onset/engine/envutil';
import { formatFixed } from '@onset/engine/gofmt';
import { marshalIndent } from '@onset/engine/gojson';
import { PinnedVersion } from '@onset/engine/hyperframes';
import { Command, ExitError, type Out, type PositionalArgs, parseGoBool, type Ref, ref } from './cobra';
// 各模块在加载时把自己的操作登记进操作表（ops/op.ts）；命令行与工具服务都从那张表来。
import './align';
import './audition_cmd';
import './audio';
import './audio_mix';
import './blink_map_cmd';
import './blender_cmd';
import './brand_bumper_cmd';
import './brandkit_cmd';
import './cad_cmd';
import './character_cmd';
import './collect_cmd';

import './timing_report';

import './film_metrics_cmd';
import './filmstyle';
import './filmstyle_refs_cmd';
import './font_cmd';
import './frame_qc_cmd';
import './hyperframes';
import './jianying_cmd';
import './layer_cmd';
import './logs_cmd';
import './media';
import './mediagen_cmd';
import './mimic_cmd';
import './motion_cmd';
import './patterns_cmd';
import './phrase_frames';
import './presenter_cmd';
import './projectzip_cmd';
import './publish_cmd';
import './recreate_cmd';

import './memory_cmd';
import './reads_cmd';
import './review_cmd';
import './review_film_cmd';
import './review_gates_cmd';
import './review_lookdev_cmd';
import './review_math_cmd';
import './review_seams_cmd';
import './reviewcomments_cmd';
import './scene_cmd';
import './scene_preview';
import './seams_cmd';
import './scene_cues';
import './series_cmd';
import './series_manage_cmd';
import './sfx_cmd';
import './story25d_cmd';
import './shot_cmd';
import './skill_sync_cmd';
import './smear_probe_cmd';
import './split_cmd';
import './station_cmd';
import './status_gate_cmd';
import './ops_introspect_cmd';
import './upload_cmd';
import './usage_cmd';
import './validate_cmd';
// 内置插件登记的操作（例如发布的 validate_publish）。
import './plugin_ops';
import './prompt_cmd';
import './promptopt_cmd';
import './voice_cmd';
import './windows_cmd';
import { setToolVersion } from '@onset/engine/scene';
import { newInstallCliCommand } from './install_cli_cmd';
import { mountOps } from './ops/cli';
import { newInitCommand } from './project_cmds';
import { newSetupCommand } from './setup';
import { newStudioCommand } from './studio';

/**
 * `onset --version` 的版本号。构建时由 build.mjs 注入（优先 ONSET_VERSION，缺省读 package.json）；
 * 源码直接运行（未打包测试环境）时为 dev。
 */
declare const ONSET_VERSION: string | undefined;
export const Version = typeof ONSET_VERSION === 'string' && ONSET_VERSION.trim() !== '' ? ONSET_VERSION.trim() : 'dev';

/** 本包内的简写，真相在 hyperframes.PinnedVersion（也是下发提示词里锁定指令的取值来源）。 */
export const hyperframesVersion = PinnedVersion;

export function currentEnvironment(): Record<string, string> {
  return envutil.envMap();
}

export function addExecutableLocation(env: Record<string, string>, stderr: Out): void {
  try {
    envutil.addExecutableLocation(env);
  } catch (err) {
    stderr.write(`警告：${(err as Error).message}\n`);
  }
}

export const rootLong = `片场（OnSet）MG 视频制作工具（独立 CLI：@onset-vibemotion/cli，支持竖屏 3:4 / 9:16 与横屏 16:9）。

把定稿 SRT 拆成并发渲染的动画镜头，或从文章/口播稿走完 TTS、字幕、封面、
声音与发布交付的全流程。渲染由外部 AI CLI 完成，onset 负责契约、调度与校验。

支持两种 Agent 接入方式：
  CLI 模式   可执行命令加 --json 输出纯净结构化 JSON（--help 与命令组帮助仍输出人类可读说明，机器可读发现请用 ops list/schema --json）；
             --input-json <file|-> 传入完整参数对象，命令行显式 flag 可覆盖（CLI 复杂参数另支持 @file / @-，@@ 转义字面 @）；
             用 onset ops list --json / onset ops schema <cmd> --json 一次完成命令与 Schema 自省；
             用 onset prompt guide <stage> --mode cli|studio 按阶段读取规则，onset scene run-all scenes --skip-pilot-gate 支持纯 CLI 自主批量渲染；
             用 onset status --json 与 onset gate list|confirm|reset 查看进度并管理审核关卡；
             可通过 npm i -g @onset-vibemotion/cli 安装，或用 onset install-cli 安装 shim 到 ~/.local/bin/onset。
  MCP 模式   外部编排工具可挂载 onset studio tools-mcp --profile orchestrator --workdir <项目目录>。

配置解析优先级（高到低）：环境变量 > 项目 .env > onset.conf > 客户端设置页的全局设置 > 内置默认。
用 onset config get 读取解析结果，不要自己解析配置文件。
项目 .env 不允许出现以 API_KEY / TOKEN / SECRET / PASSWORD 结尾的键，出现则拒绝启动。

外部 AI CLI 默认运行在限制于项目工作区的安全模式。安全模式下子进程只继承白名单
环境变量加上 .env 覆盖层；缺变量用 ONSET_PASSTHROUGH_ENV=NAME1,NAME2 显式列出，
不要改用 --unsafe 绕过隔离。

退出码：
  0    成功
  1    一般失败（参数、校验、配置、IO）
  127  缺少必需的外部命令
  130  被中断（SIGINT / 上下文取消）
  其他 透传子进程退出码：onset scene run-all 用镜头汇总退出码

所有错误写 stderr（--json 模式下向 stdout 输出规范错误 JSON），正常输出写 stdout；失败时不打印 usage，只打印一行错误。`;

/** 全局持久参数，由各命令与操作表适配层读取。 */
export interface RootFlags {
  unsafe: Ref<boolean>;
  json: Ref<boolean>;
  inputJson: Ref<string>;
}

export function newRoot(stdout: Out, stderr: Out): { root: Command; flags: RootFlags } {
  const unsafe = ref(false);
  const json = ref(false);
  const inputJson = ref('');
  setToolVersion(Version);
  const root = new Command({
    use: 'onset',
    short: '片场（OnSet）MG 视频制作工具（@onset-vibemotion/cli）',
    long: rootLong,
    version: Version,
    onVersion: (cmd) => {
      if (!json.value) return false;
      cmd.outOrStdout().write(marshalIndent({ ok: true, command: 'version', data: { version: cmd.version } }) + '\n');
      return true;
    },
  });
  root.setOut(stdout);
  root.setErr(stderr);
  root
    .persistentFlags()
    .boolVar(
      unsafe,
      'unsafe',
      false,
      '关闭 AI CLI 的权限隔离（危险）。只对会启动 AI CLI 的 studio / scene run / scene run-all 生效，对 init、config、validate、archive 无作用；会传递给嵌套镜头任务',
    );
  root
    .persistentFlags()
    .boolVar(
      json,
      'json',
      false,
      '以单条结构化 JSON 输出到 stdout（进度与人类日志重定向到 stderr；--help 与命令组帮助除外，自省请用 ops list/schema --json）',
    );
  root
    .persistentFlags()
    .stringVar(inputJson, 'input-json', '', '从 JSON 文件或 stdin（-）读取操作参数对象，命令行显式 flag 可覆盖');
  const flags: RootFlags = { unsafe, json, inputJson };
  root.addCommand(
    newSetupCommand(stdout, stderr, json),
    newInitCommand(stdout, stderr, json),
    newInstallCliCommand(stdout, stderr, json),
    newStudioCommand(stdout),
  );
  mountOps(root, stdout, stderr, unsafe, { json, inputJson });
  return { root, flags };
}

/**
 * 按目标命令的实际 flag 定义判定本次调用是否开启了 --json：
 * 跳过带值参数的操作数（避免把 `--text --json` 误判为开关），并复用 pflag 完整的布尔值语义（含 TRUE/FALSE）。
 */
function isJsonRequested(root: Command, args: string[]): boolean {
  const [cmd, rest] = root.resolveCommand(args);
  if (cmd.disableFlagParsing) return false;
  const flagSet = cmd.effectiveFlags();
  let enabled = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--') break;
    if (arg.startsWith('--') && arg.length > 2) {
      const body = arg.slice(2);
      const eq = body.indexOf('=');
      const name = eq >= 0 ? body.slice(0, eq) : body;
      const flag = flagSet.lookup(name);
      if (name === 'json') {
        if (eq < 0) {
          enabled = true;
        } else {
          try {
            enabled = parseGoBool(body.slice(eq + 1));
          } catch {
            // 非法布尔值保持之前状态，交给原错误上报。
          }
        }
        continue;
      }
      if (eq < 0 && flag && !flag.noOptDefVal && i + 1 < rest.length) i++;
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      const shorts = arg.slice(1);
      for (let j = 0; j < shorts.length; j++) {
        const flag = flagSet.shorthandLookup(shorts[j]);
        if (!flag) break;
        if (shorts[j + 1] === '=') break;
        if (!flag.noOptDefVal) {
          if (j + 1 === shorts.length && i + 1 < rest.length) i++;
          break;
        }
      }
    }
  }
  return enabled;
}

/**
 * 执行一条 onset 命令并返回退出码：0 成功，1 一般失败，127 缺外部命令，130 被中断，
 * 其余是 ExitError 透传的子进程退出码。错误写 stderr（--json 模式写结构化 JSON 到 stdout），失败时不打印 usage。
 */
export async function execute(args: string[], stdout: Out, stderr: Out, signal?: AbortSignal): Promise<number> {
  const { root } = newRoot(stdout, stderr);
  if (signal) root.setContext(signal);
  try {
    await root.execute(args);
    return 0;
  } catch (err) {
    const code =
      err instanceof ExitError
        ? err.code
        : signal?.aborted
          ? 130
          : String((err as Error)?.message ?? '').includes(envutil.MissingToolPrefix)
            ? 127
            : 1;
    // 自己已经把结果完整打在屏幕上的命令（例如 onset setup）抛出不带消息的 ExitError，这里不再补一行。
    if (err instanceof ExitError && err.bare === '') return code;
    const message = String((err as Error)?.message ?? err);
    if (isJsonRequested(root, args)) {
      stdout.write(marshalIndent({ ok: false, error: message, code }) + '\n');
    } else {
      stderr.write(message + '\n');
    }
    return code;
  }
}

/** cobra.ExactArgs 的中文版：调用方只读这一行就知道补什么。 */
export function exactArgs(count: number, name: string): PositionalArgs {
  return (cmd, args) => {
    if (args.length !== count)
      throw new Error(
        `${cmd.commandPath()} 需要 ${count} 个位置参数 ${name}，实际收到 ${args.length} 个；用法：${cmd.useLine()}`,
      );
  };
}

/** 可选位置参数。 */
export function maxArgs(count: number, name: string): PositionalArgs {
  return (cmd, args) => {
    if (args.length > count)
      throw new Error(
        `${cmd.commandPath()} 最多接受 ${count} 个位置参数 ${name}，实际收到 ${args.length} 个；用法：${cmd.useLine()}`,
      );
  };
}

/** 位置参数个数在 min 到 max 之间。 */
export function rangeArgs(min: number, max: number, name: string): PositionalArgs {
  return (cmd, args) => {
    if (args.length < min || args.length > max) {
      throw new Error(
        `${cmd.commandPath()} 需要 ${min} 到 ${max} 个位置参数 ${name}，实际收到 ${args.length} 个；用法：${cmd.useLine()}`,
      );
    }
  };
}

/** 不接受位置参数。 */
export const noArgs: PositionalArgs = (cmd, args) => {
  if (args.length > 0)
    throw new Error(
      `${cmd.commandPath()} 不接受位置参数，实际收到 ${args.length} 个：${args.join(' ')}；用法：${cmd.useLine()}`,
    );
};

export function validateTolerance(value: number): void {
  if (!Number.isFinite(value) || value < 0) throw new Error('--duration-tolerance 必须是有限且非负的数字');
}

export function rulesDisplay(path: string): string {
  return path === '' ? '（缺模板，未下发）' : path;
}

/**
 * 在终端里用一行回车刷新的进度显示 HyperFrames 技能与 CLI 的安装：克隆要一分钟上下，不显示的话像是卡住了。
 * 只在整数百分比或步骤变化时刷新。
 */
export function skillsProgressPrinter(
  w: Out,
): (p: { stage: string; percent: number; indeterminate?: boolean }) => void {
  let last = '';
  return (p) => {
    let line = `HyperFrames：${p.stage}`;
    if (!p.indeterminate) line += ` ${formatFixed(p.percent, 0).padStart(3)}%`;
    if (line === last) return;
    last = line;
    w.write(`\r\x1b[K${line}`);
    if (p.percent >= 100) w.write('\n');
  };
}
