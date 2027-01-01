/**
 * xAI Grok CLI（`grok` 1.0.122 本机 --help 与 ~/.grok/docs 核对，不猜参数）。
 *
 * 无头：`grok --cwd <dir> --trust -p <prompt> --model … --reasoning-effort … [--always-approve | --permission-mode acceptEdits] [--session-id UUID | --resume UUID] --output-format streaming-messages-json`。
 * 提示词紧跟 `-p`。没有 `--print`，也没有 `--mcp-config`：MCP 写在项目 `.grok/config.toml` 的 `[mcp_servers.<name>]`，`--trust` 才加载项目配置。
 * 客户端编排走 `grok --trust agent [--always-approve] [--model] [--reasoning-effort] stdio`（ACP），MCP 经 session/new 传入。
 * 登录态在 `GROK_HOME/auth.json`（缺省 `~/.grok/auth.json`），或环境变量 `XAI_API_KEY`。探测只看有没有凭据形状，绝不返回或打印内容。
 */
import fs from 'node:fs';
import path from 'node:path';
import { lookPath, MissingToolError } from '../envutil';
import type { McpServer } from './tools_mcp';
import { ToolsMaxWaitEnv } from './tools_mcp';

export const GrokBinary = 'grok';
export const GrokMcpFile = path.join('.grok', 'config.toml');
export const GrokAuthHint =
  '运行 grok 登录，或设置环境变量 XAI_API_KEY。Grok is not signed in. Run grok to sign in, or set XAI_API_KEY.';

export interface GrokModelOption {
  id: string;
  label: string;
  isDefault?: boolean;
}

const recommended: readonly GrokModelOption[] = [
  { id: 'grok-4.7', label: 'grok-4.7', isDefault: true },
  { id: 'grok-4.7-build-fast', label: 'grok-4.7-build-fast' },
  { id: 'grok-4.6', label: 'grok-4.6' },
  { id: 'grok-4.5', label: 'grok-4.5' },
];

export function recommendedGrokModels(): GrokModelOption[] {
  return recommended.map((model) => ({ ...model }));
}

/** 数据目录：GROK_HOME，否则 ~/.grok。不读 os.homedir()，避免测试里的空 HOME 摸到真用户目录。 */
export function grokDataDir(env: Record<string, string | undefined>): string {
  const override = (env.GROK_HOME ?? '').trim();
  if (override !== '') return override;
  const home = env.HOME || env.USERPROFILE || '';
  return home === '' ? '' : path.join(home, '.grok');
}

const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const modelRe = /grok-[A-Za-z0-9._-]+/g;
const maxAuthBytes = 1024 * 1024;

export interface GrokAuthIO {
  readFile?: (file: string) => string;
  lstat?: (file: string) => fs.Stats;
}

/** 已登录：XAI_API_KEY 非空，或 auth.json 是 3 字节到 1MB 的普通文件且 JSON 对象里有字符串或嵌套对象。 */
export function grokAuthenticated(env: Record<string, string | undefined>, io: GrokAuthIO = {}): boolean {
  if ((env.XAI_API_KEY ?? '').trim() !== '') return true;
  const dir = grokDataDir(env);
  if (dir === '') return false;
  const file = path.join(dir, 'auth.json');
  const lstat = io.lstat ?? ((target: string) => fs.lstatSync(target));
  let info: fs.Stats;
  try {
    info = lstat(file);
  } catch {
    return false;
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size <= 2 || info.size >= maxAuthBytes) return false;
  const readFile = io.readFile ?? ((target: string) => fs.readFileSync(target, 'utf8'));
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFile(file));
  } catch {
    return false;
  }
  return credentialShape(parsed);
}

function credentialShape(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  for (const item of Object.values(value as Record<string, unknown>)) {
    if (typeof item === 'string' && item.trim() !== '') return true;
    if (item !== null && typeof item === 'object') return true;
  }
  return false;
}

/** PATH 里的 grok 优先；没有再看 ~/.grok/bin（Windows 试 grok.exe、grok.cmd、grok）。 */
export function resolveGrokBinary(
  pathValue: string,
  env: Record<string, string | undefined> = {},
  platform: NodeJS.Platform = process.platform,
): string {
  try {
    return lookPath(GrokBinary, pathValue, platform, env.PATHEXT ?? '');
  } catch (err) {
    if (!(err instanceof MissingToolError)) throw err;
  }
  const dir = grokDataDir(env);
  if (dir === '') throw new MissingToolError(GrokBinary);
  const names = platform === 'win32' ? ['grok.exe', 'grok.cmd', 'grok'] : ['grok'];
  for (const name of names) {
    const candidate = path.join(dir, 'bin', name);
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && (platform === 'win32' || (stat.mode & 0o111) !== 0)) return candidate;
    } catch {
      // 下一个名字。
    }
  }
  throw new MissingToolError(GrokBinary);
}

/** 只有 grok 在 PATH 找不到时才回退安装目录。调用方传入的 lookPath 不走这里。 */
export function resolveAgentCommand(
  name: string,
  pathValue: string,
  env: Record<string, string | undefined> = {},
  platform: NodeJS.Platform = process.platform,
): string {
  if (name === GrokBinary) return resolveGrokBinary(pathValue, env, platform);
  return lookPath(name, pathValue, platform, env.PATHEXT ?? '');
}

/** `grok models` 的纯文本。认不出时退回推荐的四档，选择器仍有可点的模型。 */
export function parseGrokModels(stdout: string): GrokModelOption[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const id = raw.replace(/\.+$/, '');
    if (!/^grok-[A-Za-z0-9._-]+$/.test(id) || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const raw of stdout.split('\n')) {
    const line = raw.replace(/\r/g, '').trim();
    if (line === '') continue;
    const bullet = /^[*\-]\s+(grok-[A-Za-z0-9._-]+)/.exec(line);
    if (bullet) {
      add(bullet[1]!);
      continue;
    }
    for (const match of line.matchAll(modelRe)) add(match[0]);
  }
  if (ids.length === 0) return recommendedGrokModels();
  const labeled = /default model:\s*(grok-[A-Za-z0-9._-]+)/i.exec(stdout)?.[1]?.replace(/\.+$/, '');
  const marked = labeled ?? ids.find((id) => stdout.includes(`${id} (default)`));
  return ids.map((id) => ({ id, label: id, ...(id === marked ? { isDefault: true } : {}) }));
}

export interface GrokHeadlessSpec {
  modelArgs: string[];
  prompt: string;
  workdir?: string;
  unsafe?: boolean;
  unfiltered?: boolean;
  commands?: string[];
  mcp?: boolean;
  sessionID?: string;
  resume?: boolean;
}

/** 无头一轮。非 UUID 的新会话 id 不传（grok 的 --session-id 会新建一个 UUID 会话）；续接非 UUID 直接报错。 */
export function grokHeadlessArgv(spec: GrokHeadlessSpec): string[] {
  const args = ['grok'];
  if (spec.workdir) args.push('--cwd', spec.workdir);
  args.push('--trust', '-p', spec.prompt, ...spec.modelArgs);
  if (spec.unsafe || spec.unfiltered) args.push('--always-approve');
  else {
    args.push('--permission-mode', 'acceptEdits');
    for (const command of spec.commands ?? []) args.push('--allow', `Bash(${command}*)`);
    if (spec.mcp) args.push('--allow', 'MCPTool(onset__*)');
  }
  const id = spec.sessionID ?? '';
  if (id !== '') {
    if (!uuidRe.test(id)) {
      if (spec.resume) throw new Error('grok 续接需要 UUID 会话 id');
    } else args.push(spec.resume ? '--resume' : '--session-id', id);
  }
  args.push('--output-format', 'streaming-messages-json');
  return args;
}

/**
 * ACP：`grok --trust [--permission-mode default] agent … stdio`。
 * --permission-mode / --trust 在子命令之前，--model / --always-approve 在之后（1.0.122）。
 * 安全模式显式 default（ask），盖过用户 config.toml 里的 always-approve。
 */
export function grokAcpArgv(o: { unsafe?: boolean; model?: string; effort?: string }): string[] {
  return [
    'grok',
    '--trust',
    ...(o.unsafe ? [] : ['--permission-mode', 'default']),
    'agent',
    ...(o.unsafe ? ['--always-approve'] : []),
    ...(o.model ? ['--model', o.model] : []),
    ...(o.effort ? ['--reasoning-effort', o.effort] : []),
    'stdio',
  ];
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key);
}

/**
 * 项目 MCP。tool_timeout_sec：环境里的等待上限加 120 秒；没有时渲染档 720、其余 600。
 * 只写调用方已经放进 server 的 args（紧凑或全量由 onset tools-mcp 决定），不另加工具名。
 */
export function grokMcpToml(server: McpServer): string {
  const env = { ...(server.env ?? {}) };
  const wait = Number(env[ToolsMaxWaitEnv] ?? '');
  const renderer =
    server.args.includes('tools-mcp') && server.args[server.args.indexOf('--profile') + 1] === 'renderer';
  const timeout = Number.isFinite(wait) && wait > 0 ? wait + 120 : renderer ? 720 : 600;
  const lines = [
    '# onset-tools-mcp',
    `[mcp_servers.${tomlKey(server.name)}]`,
    `command = ${tomlString(server.command)}`,
    `args = [${server.args.map(tomlString).join(', ')}]`,
    'enabled = true',
    'startup_timeout_sec = 30',
    `tool_timeout_sec = ${timeout}`,
  ];
  if (Object.keys(env).length > 0) {
    const pairs = Object.entries(env)
      .map(([key, value]) => `${tomlKey(key)} = ${tomlString(value)}`)
      .join(', ');
    lines.push(`env = { ${pairs} }`);
  }
  return lines.join('\n') + '\n';
}

/** 只认我们写的那一份：标记注释、恰好一个 onset 表、参数里有 tools-mcp。 */
export function isOursGrokMcp(text: string, serverName: string): boolean {
  if (!text.includes('# onset-tools-mcp') || !text.includes('tools-mcp')) return false;
  const tables = [...text.matchAll(/^\[mcp_servers\.([^\]]+)\]/gm)].map((match) => match[1]);
  return tables.length === 1 && tables[0] === serverName;
}
