import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

/**
 * onset 程序。客户端自带 Node（Electron 以 ELECTRON_RUN_AS_NODE=1 运行即是 Node），所以 onset 是打包进资源目录的
 * 一个 JS 文件（resources/cli/onset.cjs），由一段私有 shim 脚本调起。这份 shim 只给客户端自己用（与用户经 `onset install-cli` 安装的外部 shim 隔离）——
 * 后台任务直接调它，编排工具与渲染器经它启动的工具服务（onset studio tools-mcp）调用 onset，onset 不在它们的 PATH 里。
 * ONSET_SELF 指向它，onset 起子进程时据此找到自己。
 */

/** 资源目录：打包后是 .app/Contents/Resources，开发时是仓库根。 */
export function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../../..');
}

/** 命令行入口文件。开发时用 packages/cli/dist。 */
export function cliEntry(): string {
  return app.isPackaged
    ? path.join(resourcesDir(), 'cli', 'onset.cjs')
    : path.join(resourcesDir(), 'packages', 'cli', 'dist', 'onset.cjs');
}

/** 内置资产目录。 */
export function assetsDir(): string {
  return path.join(resourcesDir(), 'assets');
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * 随客户端下发的 npm（打包前由 scripts/vendor.mjs 取到 vendor/npm，打进 .app/Contents/Resources/npm）。
 * 没有时（开发时没跑过 npm run vendor）为空，onset 退回 PATH 里的 npm。
 */
export function npmCLI(): string {
  const file = app.isPackaged
    ? path.join(resourcesDir(), 'npm', 'bin', 'npm-cli.js')
    : path.join(resourcesDir(), 'apps', 'desktop', 'vendor', 'npm', 'bin', 'npm-cli.js');
  return fs.existsSync(file) ? file : '';
}

/** 借给 HyperFrames 渲染的浏览器（包装脚本 browserScript）的位置，与私有 onset 放在一起。 */
export function browserPath(): string {
  return path.join(app.getPath('userData'), 'bin', 'onset-browser');
}

/** shim 里给 onset 的浏览器变量：与主进程（main.ts 的 lendBrowser）设的一致。 */
function browserVars(): string {
  if (process.env.ONSET_BROWSER_HOOK === '1') {
    const appArg = process.env.ONSET_BROWSER_APP_ARG
      ? ` ONSET_BROWSER_APP_ARG=${q(process.env.ONSET_BROWSER_APP_ARG)}`
      : '';
    return `ONSET_BROWSER=${q(process.execPath)} ONSET_BROWSER_HOOK=1${appArg}`;
  }
  return `ONSET_BROWSER=${q(browserPath())}`;
}

/** shim 的内容：用本应用的 Electron 当 Node 运行命令行。路径用单引号包住，含空格或中文都没关系。 */
export function shimScript(): string {
  const npm = npmCLI();
  const npmVar = npm === '' ? '' : ` ONSET_NPM_CLI=${q(npm)}`;
  return [
    '#!/bin/sh',
    '# 由片场客户端写出：用客户端自带的运行时执行 onset，只供客户端内部使用。',
    `ELECTRON_RUN_AS_NODE=1 ONSET_ASSETS_DIR=${q(assetsDir())} ${browserVars()}${npmVar} ONSET_SELF="$0" exec ${q(process.execPath)} ${q(cliEntry())} "$@"`,
    '',
  ].join('\n');
}

/**
 * 浏览器包装脚本：HyperFrames 把它当 Chrome 启动（HYPERFRAMES_BROWSER_PATH），它以浏览器模式启动本应用（browser.ts）。
 * 去掉 puppeteer 加的调试管道与端口参数（浏览器模式自己接管 fd 3/4）、无头参数（Electron 不认，窗口本来就不显示），
 * 以及 `--single-process`（HyperFrames 在 codex 沙箱里会加，Electron 不支持单进程）。
 * 开发时 Electron 不知道要加载哪个应用，要把应用目录作为第一个参数；打包后它总是加载自己。
 * HyperFrames 开工前会跑一次 `--version` 确认浏览器能用，并从中取主版本号：直接回答，不必真的启动。
 */
export function browserScript(): string {
  const appArg = app.isPackaged ? '' : ` ${q(app.getAppPath())}`;
  // macOS 上无头/后台 Chromium 仍可能激活桌面搜索菜单栏图标，显式关闭 OmniboxEverywhere。
  const platformFlags = process.platform === 'darwin' ? ' --disable-features=OmniboxEverywhere' : '';
  return [
    '#!/bin/sh',
    '# 由片场客户端写出：HyperFrames 渲染用的浏览器，借用客户端自带的 Chromium。',
    'unset ELECTRON_RUN_AS_NODE',
    `if [ "$1" = --version ]; then echo 'Chromium ${process.versions.chrome} (OnSet)'; exit 0; fi`,
    'for a; do',
    '  shift',
    '  case "$a" in',
    '    --remote-debugging-pipe|--remote-debugging-port=*|--headless|--headless=*|--single-process) ;;',
    '    *) set -- "$@" "$a" ;;',
    '  esac',
    'done',
    `ONSET_BROWSER_MODE=1 exec ${q(process.execPath)}${appArg}${platformFlags} "$@"`,
    '',
  ].join('\n');
}

/** 把内容写到 file（内容相同就不动），可执行。 */
export function writeScript(file: string, body: string): void {
  let existing = '';
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch {
    existing = '';
  }
  if (existing === body) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', body, { mode: 0o755 });
  fs.renameSync(file + '.tmp', file);
}
