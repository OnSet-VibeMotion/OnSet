/**
 * 独立 Chrome / Chromium 浏览器探测与隔离进程组启动器。
 * 复用 OnSet 既有的 webcollect/chrome 与 hyperframes/browser 发现路径，零新增重依赖。
 */
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { browserFor, cachedHeadlessShell } from '../hyperframes/browser';
import { groupSpawnOptions, killTree } from '../procgroup';
import { findChromeExecutable } from '../webcollect/chrome';
import { StationBrowserBinEnv } from './browser';
import { attachCdpPageSession, CdpSocketClient, type StandaloneCdpSession } from './browser_cdp';

export interface LaunchSessionOptions {
  profileDir: string;
  headed: boolean;
  env: Record<string, string | undefined>;
  explicitBrowserPath?: string;
  signal?: AbortSignal;
}

export type SessionLauncher = (opts: LaunchSessionOptions) => Promise<StandaloneCdpSession>;

function existingFile(candidate: string | undefined): string | null {
  if (!candidate) return null;
  try {
    return fs.statSync(candidate).isFile() ? candidate : null;
  } catch {
    return null;
  }
}

function isHeadlessShellBinary(binPath: string): boolean {
  return path.basename(binPath).toLowerCase().includes('chrome-headless-shell');
}

function linuxNeedsNoSandbox(): boolean {
  if (process.platform !== 'linux') return false;
  if (typeof process.getuid === 'function' && process.getuid() === 0) return true;
  if (process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true') return true;
  try {
    if (fs.readFileSync('/proc/sys/kernel/unprivileged_userns_clone', 'utf8').trim() === '0') return true;
  } catch {
    // 非 Debian 内核无此 sysctl
  }
  try {
    if (fs.readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1') return true;
  } catch {
    // 非 AppArmor 限制环境
  }
  return false;
}

/**
 * 探测可用于 CLI 插件浏览器宿主的 Chrome / Chromium 可执行文件。
 * `--headed` 模式要求完整浏览器（非 headless-shell）。
 */
export function findStandaloneBrowser(
  env: Record<string, string | undefined> = process.env,
  options: { headed?: boolean; explicitPath?: string } = {},
): string {
  const headed = Boolean(options.headed);
  if (headed && process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY && !options.explicitPath) {
    throw Error(
      '当前无图形显示环境（未设置 DISPLAY / WAYLAND_DISPLAY），无法使用 --headed，请改用默认 --headless 模式',
    );
  }
  const explicit = existingFile(options.explicitPath) ?? existingFile(env[StationBrowserBinEnv]);
  if (explicit) {
    if (headed && isHeadlessShellBinary(explicit)) {
      throw Error(`--headed 模式不支持 headless-shell（${explicit}），请安装完整 Chrome/Chromium 或改用 --headless`);
    }
    return explicit;
  }

  const recordEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) recordEnv[k] = v;

  const chromeFound = findChromeExecutable(undefined, recordEnv);
  if (chromeFound && (!headed || !isHeadlessShellBinary(chromeFound))) return chromeFound;

  if (!headed) {
    const hfExplicit = existingFile(browserFor(env));
    if (hfExplicit) return hfExplicit;
    const hfCached = existingFile(cachedHeadlessShell(env));
    if (hfCached) return hfCached;
    if (chromeFound) return chromeFound;
    throw Error(
      '未找到可用的 Chrome / Chromium 浏览器。请安装 Chrome/Chromium，或运行 `onset setup` / 设置 ONSET_CHROME_PATH 后重试',
    );
  }
  throw Error('--headed 模式需要本机安装完整版 Chrome / Chromium（或设置 ONSET_CHROME_PATH），否则请改用 --headless');
}

function childExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (childExited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(childExited(child));
    }, timeoutMs);
    timer.unref?.();
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', onExit);
  });
}

async function terminateProcessGroup(child: ChildProcess): Promise<void> {
  if (childExited(child)) return;
  if (child.pid !== undefined) {
    if (!killTree(child.pid, 'SIGTERM')) child.kill('SIGTERM');
  } else {
    child.kill('SIGTERM');
  }
  if (await waitForChildExit(child, 1500)) return;
  if (child.pid !== undefined) {
    if (!killTree(child.pid, 'SIGKILL')) child.kill('SIGKILL');
  } else {
    child.kill('SIGKILL');
  }
  await waitForChildExit(child, 1500);
}

/** 启动独立持久化 Chrome 进程并建立 CDP 页面会话。 */
export async function launchStandaloneChromeSession(opts: LaunchSessionOptions): Promise<StandaloneCdpSession> {
  opts.signal?.throwIfAborted();
  const browser = findStandaloneBrowser(opts.env, { headed: opts.headed, explicitPath: opts.explicitBrowserPath });
  const activePortFile = path.join(opts.profileDir, 'DevToolsActivePort');
  fs.rmSync(activePortFile, { force: true });

  const args = [
    '--remote-debugging-port=0',
    `--user-data-dir=${opts.profileDir}`,
    '--window-size=1280,860',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-blink-features=AutomationControlled',
  ];
  if (!opts.headed && !isHeadlessShellBinary(browser)) args.push('--headless=new');
  // 避免 macOS SSH / CI 无解锁图形钥匙串、Linux 无桌面 keyring 时挂起或丢失持久化 cookie，
  // 同时保证同一 0o700 profile 目录在 --headed 与 --headless 切换时使用一致的加密密钥。
  if (process.platform === 'darwin') args.push('--use-mock-keychain');
  if (process.platform === 'linux') args.push('--password-store=basic');
  if (linuxNeedsNoSandbox()) args.push('--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage');
  args.push('about:blank');

  const child = spawn(browser, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: opts.env as NodeJS.ProcessEnv,
    ...groupSpawnOptions(),
  });

  const wsUrl = await new Promise<string>((resolve, reject) => {
    let settled = false;
    let stderr = '';
    const finish = (err?: Error, url?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(portPoll);
      opts.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(url!);
    };
    const onAbort = () => finish(Error('浏览器启动已取消'));
    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => finish(Error(`启动独立浏览器超时：${stderr.trim().slice(-240)}`)), 15_000);
    const portPoll = setInterval(() => {
      try {
        const [port, wsPath] = fs.readFileSync(activePortFile, 'utf8').split('\n');
        if (port?.trim() && wsPath?.trim()) finish(undefined, `ws://127.0.0.1:${port.trim()}${wsPath.trim()}`);
      } catch {
        // 尚未写出 DevToolsActivePort
      }
    }, 80);
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4096);
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (match?.[1]) finish(undefined, match[1]);
    });
    child.once('error', (err) => finish(Error(`启动独立浏览器失败：${err.message}`)));
    child.once('exit', (code) =>
      finish(Error(`独立浏览器未就绪即退出（code=${code ?? 'signal'}）：${stderr.trim().slice(-240)}`)),
    );
  }).catch(async (err) => {
    await terminateProcessGroup(child);
    throw err;
  });

  // 取消监听覆盖整个 CDP 握手与页面附加阶段，避免握手期取消仍返回已取消的 session。
  let client: CdpSocketClient | undefined;
  let onInitAbort: (() => void) | undefined;
  const initAbortPromise = new Promise<never>((_, reject) => {
    onInitAbort = () => {
      client?.close();
      reject(Error('浏览器启动已取消'));
    };
    if (opts.signal?.aborted) onInitAbort();
    else opts.signal?.addEventListener('abort', onInitAbort, { once: true });
  });
  try {
    client = await Promise.race([CdpSocketClient.connect(wsUrl), initAbortPromise]);
    const session = await Promise.race([
      attachCdpPageSession(client, opts.profileDir, async () => {
        await waitForChildExit(child, 5000);
        await terminateProcessGroup(child);
      }),
      initAbortPromise,
    ]);
    if (opts.signal?.aborted) throw Error('浏览器启动已取消');
    return session;
  } catch (err) {
    client?.close();
    await terminateProcessGroup(child);
    throw err;
  } finally {
    if (onInitAbort) opts.signal?.removeEventListener('abort', onInitAbort);
  }
}
