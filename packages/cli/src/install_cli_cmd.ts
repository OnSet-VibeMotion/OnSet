/**
 * onset install-cli：把 onset 命令安全安装到用户 PATH 目录（默认 ~/.local/bin/onset）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { marshalIndent } from '@onset/engine/gojson';
import { currentEnvironment, noArgs, Version } from './cli';
import { Command, type Out, type Ref, ref } from './cobra';
import { type SkillSyncReport, syncOnsetSkill } from './skill_sync';

const ShimMarker = 'onset-cli-shim';

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function defaultInstallDir(env: Record<string, string>): string {
  if (process.platform === 'win32') {
    const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local');
    return path.join(base, 'onset', 'bin');
  }
  return path.join(os.homedir(), '.local', 'bin');
}

function resolveTargetBundle(explicit: string): string {
  if (explicit.trim() !== '') {
    const resolved = path.resolve(explicit);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`指定的目标文件不存在：${resolved}`);
    }
    return resolved;
  }
  const candidates: string[] = [];
  if (process.argv[1] && process.argv[1].endsWith('.cjs')) candidates.push(path.resolve(process.argv[1]));
  if (typeof __dirname === 'string') {
    candidates.push(path.resolve(__dirname, '..', 'dist', 'onset.cjs'));
    candidates.push(path.resolve(__dirname, 'onset.cjs'));
  }
  if (process.platform === 'darwin') {
    candidates.push('/Applications/片场.app/Contents/Resources/cli/onset.cjs');
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  throw new Error(
    '找不到可安装的 onset.cjs：请先运行 `npm run build -w @onset-vibemotion/cli`，或使用 `--target <path/to/onset.cjs>` 显式指定路径',
  );
}

export function resolveBundledNpmCli(target: string, env: Record<string, string> = {}): string {
  const fromEnv = (env.ONSET_NPM_CLI ?? '').trim();
  if (fromEnv !== '' && fs.existsSync(fromEnv) && fs.statSync(fromEnv).isFile()) {
    return path.resolve(fromEnv);
  }
  const sibling = path.resolve(path.dirname(target), '..', 'npm', 'bin', 'npm-cli.js');
  if (fs.existsSync(sibling) && fs.statSync(sibling).isFile()) {
    return sibling;
  }
  return '';
}

export function buildShimBody(
  target: string,
  isElectron: boolean,
  execPath: string,
  platform: NodeJS.Platform = process.platform,
  bundledNpmCli = '',
): { filename: string; content: string } {
  if (platform === 'win32') {
    // 批处理按系统代码页解析，中文 Windows 为 GBK，必须先切 UTF-8 再引用含中文的路径（docs/dev/windows.md）。
    const lines = ['@echo off', `rem ${ShimMarker}`, 'chcp 65001 >nul'];
    if (isElectron) {
      lines.push('set ELECTRON_RUN_AS_NODE=1');
      if (bundledNpmCli !== '') {
        lines.push(`if "%ONSET_NPM_CLI%"=="" set "ONSET_NPM_CLI=${bundledNpmCli}"`);
      }
      lines.push(`"${execPath}" "${target}" %*`);
    } else {
      lines.push(`node "${target}" %*`);
    }
    return { filename: 'onset.cmd', content: lines.join('\r\n') + '\r\n' };
  }
  const quotedTarget = shellSingleQuote(target);
  const quotedExec = shellSingleQuote(execPath);
  const lines = ['#!/bin/sh', `# ${ShimMarker}`];
  if (isElectron) {
    lines.push('export ELECTRON_RUN_AS_NODE=1');
    if (bundledNpmCli !== '') {
      lines.push(`if [ -z "\${ONSET_NPM_CLI:-}" ]; then export ONSET_NPM_CLI=${shellSingleQuote(bundledNpmCli)}; fi`);
    }
    lines.push(`exec ${quotedExec} ${quotedTarget} "$@"`);
  } else {
    lines.push('if command -v node >/dev/null 2>&1; then');
    lines.push(`  exec node ${quotedTarget} "$@"`);
    lines.push('fi');
    lines.push(`exec ${quotedExec} ${quotedTarget} "$@"`);
  }
  return { filename: 'onset', content: lines.join('\n') + '\n' };
}

export function isOwnedShim(content: string, platform: NodeJS.Platform = process.platform): boolean {
  const normalized = content.replace(/\r\n/g, '\n');
  if (platform === 'win32') {
    return normalized.startsWith(`@echo off\nrem ${ShimMarker}\n`);
  }
  return normalized.startsWith(`#!/bin/sh\n# ${ShimMarker}\n`);
}

function dirInPath(dir: string, env: Record<string, string>): boolean {
  const raw = env.PATH ?? env.Path ?? '';
  const target = path.resolve(dir);
  for (const part of raw.split(path.delimiter)) {
    if (!part) continue;
    if (path.resolve(part) === target) return true;
  }
  return false;
}

export interface InstallCliOptions {
  dir?: string;
  target?: string;
  force?: boolean;
  dryRun?: boolean;
  env?: Record<string, string>;
}

export interface InstallCliResult {
  shim: string;
  dir: string;
  target: string;
  bundled_npm_cli?: string;
  in_path: boolean;
  dry_run: boolean;
  overwritten: boolean;
  path_hint: string;
}

export function installCliShim(opts: InstallCliOptions = {}): InstallCliResult {
  const env = opts.env ?? currentEnvironment();
  const dir = path.resolve(opts.dir?.trim() || defaultInstallDir(env));
  const target = resolveTargetBundle(opts.target ?? '');
  const isElectron = Boolean((process.versions as Record<string, string | undefined>).electron);
  const bundledNpmCli = isElectron ? resolveBundledNpmCli(target, env) : '';
  const { filename, content } = buildShimBody(target, isElectron, process.execPath, process.platform, bundledNpmCli);
  const shim = path.join(dir, filename);

  let overwritten = false;
  const existingStat = fs.lstatSync(shim, { throwIfNoEntry: false });
  if (existingStat) {
    let owned = false;
    if (!existingStat.isSymbolicLink() && existingStat.isFile()) {
      try {
        owned = isOwnedShim(fs.readFileSync(shim, 'utf8'));
      } catch {
        owned = false;
      }
    }
    if (!owned && !opts.force) {
      throw new Error(`目标路径已存在且不是 onset 安装的 shim：${shim}（确认覆盖请传 --force）`);
    }
    overwritten = true;
  }

  if (!opts.dryRun) {
    fs.mkdirSync(dir, { recursive: true });
    // 通过同目录临时文件 + rename 原子替换，绝不沿符号链接修改或 chmod 目标程序。
    const tmpShim = path.join(dir, `.${filename}.${process.pid}.${Date.now()}.tmp`);
    try {
      fs.writeFileSync(tmpShim, content, { mode: 0o755 });
      if (process.platform !== 'win32') fs.chmodSync(tmpShim, 0o755);
      fs.renameSync(tmpShim, shim);
    } catch (err) {
      fs.rmSync(tmpShim, { force: true });
      throw err;
    }
  }

  const inPath = dirInPath(dir, env);
  const pathHint = inPath
    ? ''
    : process.platform === 'win32'
      ? `请把 ${dir} 加入用户环境变量 PATH 后重开终端。`
      : `请将以下一行加入 ~/.zshrc 或 ~/.bashrc 后重开终端：\n  export PATH=${shellSingleQuote(dir)}:"$PATH"`;

  return {
    shim,
    dir,
    target,
    ...(bundledNpmCli !== '' ? { bundled_npm_cli: bundledNpmCli } : {}),
    in_path: inPath,
    dry_run: Boolean(opts.dryRun),
    overwritten,
    path_hint: pathHint,
  };
}

export function newInstallCliCommand(stdout: Out, stderr: Out, jsonMode: Ref<boolean>): Command {
  const dir = ref('');
  const target = ref('');
  const force = ref(false);
  const dryRun = ref(false);
  const skillSync = ref(true);
  const cmd = new Command({
    use: 'install-cli',
    args: noArgs,
    short: '把 onset 命令安装到 ~/.local/bin/onset（或指定目录）供终端与外部 AI Agent 直接调用',
    long: `在用户可执行目录（macOS / Linux 默认 ~/.local/bin，Windows 默认 %LOCALAPPDATA%\\onset\\bin）写入 onset 启动脚本（shim），
指向本机已构建或随客户端打包的 onset.cjs，方便终端用户与外部 AI Agent（Claude Code / Codex / Antigravity）直接调用。

默认保护同名非 onset 文件：若目标路径已存在且不是 onset 写入的脚本，必须显式传 --force 才覆盖。
安装完成后会自动检查目标目录是否已在 PATH 中，未加入时给出配置命令，并自动将内置 onset-cli Skill 同步到已存在的外部 Agent 目录（传 --no-skill-sync 关闭）。`,
    example: `  # 安装到默认目录 ~/.local/bin/onset
  onset install-cli

  # 预览将要写入的 shim 路径，不实际修改磁盘
  onset install-cli --dry-run --json

  # 安装到自定义目录并指向指定 onset.cjs
  onset install-cli --dir /usr/local/bin --target /Applications/片场.app/Contents/Resources/cli/onset.cjs`,
    runE: () => {
      const env = currentEnvironment();
      const result = installCliShim({
        dir: dir.value,
        target: target.value,
        force: force.value,
        dryRun: dryRun.value,
        env,
      });
      let skillSyncReport: SkillSyncReport | undefined;
      let skillSyncSkipped: string | undefined;
      if (skillSync.value) {
        try {
          skillSyncReport = syncOnsetSkill({
            targetBundle: result.target,
            dryRun: dryRun.value,
            env,
            cliVersion: Version,
          });
        } catch (err) {
          skillSyncSkipped = err instanceof Error ? err.message : String(err);
        }
      }
      if (jsonMode.value) {
        stdout.write(
          marshalIndent({
            ok: true,
            command: 'install-cli',
            data: {
              ...result,
              ...(skillSyncReport ? { skill_sync: skillSyncReport } : {}),
              ...(skillSyncSkipped ? { skill_sync_skipped: skillSyncSkipped } : {}),
            },
          }) + '\n',
        );
        return;
      }
      const action = result.dry_run ? '预览安装' : result.overwritten ? '已更新' : '已安装';
      stdout.write(`${action} onset CLI shim：${result.shim}\n`);
      stdout.write(`指向程序：${result.target}\n`);
      if (skillSyncReport && skillSyncReport.targets.length > 0) {
        stdout.write(
          `Skill 同步：${skillSyncReport.summary.updated} 更新 / ${skillSyncReport.summary.in_sync} 已同步 / ${skillSyncReport.summary.drifted} 漂移（源 ${skillSyncReport.source_dir}）\n`,
        );
      } else if (skillSyncSkipped) {
        stderr.write(`提示：已跳过 onset-cli Skill 自动同步（${skillSyncSkipped}）。\n`);
      }
      if (result.in_path) {
        stdout.write(`目录 ${result.dir} 已在 PATH 中，可直接运行 onset --version 验证。\n`);
      } else {
        stderr.write(`提示：${result.dir} 尚未在当前 PATH 中。\n${result.path_hint}\n`);
      }
    },
  });
  cmd.flags().stringVar(dir, 'dir', '', '安装目录（默认 ~/.local/bin）');
  cmd.flags().stringVar(target, 'target', '', '指向的 onset.cjs 路径（默认自动探测当前运行文件或仓库 dist）');
  cmd.flags().boolVar(force, 'force', false, '目标路径已有非 onset 文件时强制覆盖');
  cmd.flags().boolVar(dryRun, 'dry-run', false, '仅预览安装路径与 PATH 检查结果，不写入文件');
  cmd
    .flags()
    .boolVar(
      skillSync,
      'skill-sync',
      true,
      '安装后自动将内置 onset-cli Skill 同步到已存在的外部 Agent 目录（--no-skill-sync 关闭）',
    );
  return cmd;
}
