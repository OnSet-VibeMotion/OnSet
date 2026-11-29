// 零依赖原生 CDP 浏览器启动器（支持 macOS/Linux fd 3/4 管道、Windows 命名管道与 WebSocket 兜底）。
import { type ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { BrowserAppArgEnv, BrowserEnv, BrowserHookEnv, browserStatus } from '../hyperframes';
import { PipeCDPTransport, WebSocketCDPTransport } from './cdp_transport';
import { type CDPTransport, QAProbeUnavailableError } from './types';

export { PipeCDPTransport, WebSocketCDPTransport } from './cdp_transport';
export { resolveServedFile, type StaticSceneServer, startSceneStaticServer } from './static_server';

/** 构造浏览器启动参数，兼容 onset-browser、chrome-headless-shell 与 Chromium。 */
function browserLaunchArgs(
  browser: string,
  userDataDir: string,
  widthPx: number,
  heightPx: number,
  usePipe: boolean,
): string[] {
  const args: string[] = [usePipe ? '--remote-debugging-pipe' : '--remote-debugging-port=0'];
  const base = path.basename(browser).toLowerCase();
  if (!base.includes('chrome-headless-shell')) args.push('--headless=new');
  args.push(
    `--user-data-dir=${userDataDir}`,
    `--window-size=${widthPx},${heightPx}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
  );
  if (process.platform === 'linux') {
    args.push('--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage');
  }
  return args;
}

function killAndCleanup(child: ChildProcess, userDataDir: string): () => Promise<void> {
  return async () => {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
          resolve();
        }, 1500);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    fs.rmSync(userDataDir, { recursive: true, force: true });
  };
}

/**
 * 启动片场已有浏览器（onset-browser / Windows hook 命名管道 / chrome-headless-shell）并建立 CDP 通道。
 */
export async function launchCDPBrowser(
  env: Record<string, string | undefined>,
  widthPx: number,
  heightPx: number,
  browserOverride?: string,
  signal?: AbortSignal,
): Promise<CDPTransport> {
  signal?.throwIfAborted();
  const browser = browserOverride || (browserStatus(env).ok ? browserStatus(env).where : '');
  if (!browser) {
    throw new QAProbeUnavailableError('未找到可用的渲染浏览器（onset-browser 或 chrome-headless-shell）');
  }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-qa-browser-'));
  const useHookPipe = env[BrowserHookEnv] === '1' && browser === env[BrowserEnv];
  if (useHookPipe) {
    return launchHookPipeBrowser(browser, env, userDataDir, widthPx, heightPx, signal);
  }
  if (process.platform === 'win32') {
    return launchWebSocketBrowser(browser, env, userDataDir, widthPx, heightPx, signal);
  }
  return launchFdPipeBrowser(browser, env, userDataDir, widthPx, heightPx, signal);
}

async function launchFdPipeBrowser(
  browser: string,
  env: Record<string, string | undefined>,
  userDataDir: string,
  widthPx: number,
  heightPx: number,
  signal?: AbortSignal,
): Promise<CDPTransport> {
  const args = browserLaunchArgs(browser, userDataDir, widthPx, heightPx, true);
  const child = spawn(browser, args, {
    stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
    env: env as NodeJS.ProcessEnv,
  });
  let stdoutHead = '';
  let stderrTail = '';
  child.stdout?.on('data', (d: Buffer) => {
    if (stdoutHead.length < 256) stdoutHead += d.toString('utf8');
  });
  child.stderr?.on('data', (d: Buffer) => {
    stderrTail = (stderrTail + d.toString('utf8')).slice(-1500);
  });
  const writer = child.stdio[3] as Writable;
  const reader = child.stdio[4] as Readable;
  const cleanup = killAndCleanup(child, userDataDir);
  const transport = new PipeCDPTransport(writer, reader, cleanup);

  const onAbort = () => {
    void cleanup();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await Promise.race([
      transport.send('Browser.getVersion').catch((err) => {
        const detail = (stdoutHead + '\n' + stderrTail).trim();
        throw new QAProbeUnavailableError(
          `浏览器 CDP 管道握手失败（${err instanceof Error ? err.message : String(err)}）${detail ? `：${detail}` : ''}`,
          { cause: err },
        );
      }),
      new Promise<never>((_, reject) => {
        child.once('error', (err) =>
          reject(new QAProbeUnavailableError(`启动浏览器失败：${err.message}`, { cause: err })),
        );
        child.once('exit', (code) => {
          const detail = (stdoutHead + '\n' + stderrTail).trim();
          reject(new QAProbeUnavailableError(`浏览器未建立 CDP 管道即退出（code=${code ?? 'signal'}）：${detail}`));
        });
      }),
    ]);
    return transport;
  } catch (err) {
    await cleanup();
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

async function launchHookPipeBrowser(
  browser: string,
  env: Record<string, string | undefined>,
  userDataDir: string,
  widthPx: number,
  heightPx: number,
  signal?: AbortSignal,
): Promise<CDPTransport> {
  const token = crypto.randomBytes(16).toString('hex');
  const address =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\onset-qa-${token}`
      : path.join(os.tmpdir(), `onset-qa-${token.slice(0, 16)}.sock`);
  let child: ChildProcess | null = null;
  const server = net.createServer();
  const socketPromise = new Promise<net.Socket>((resolve, reject) => {
    server.on('error', reject);
    server.on('connection', (socket) => {
      let head = Buffer.alloc(0);
      const onData = (chunk: Buffer) => {
        head = Buffer.concat([head, chunk]);
        const nl = head.indexOf(10);
        if (nl < 0) {
          if (head.length > 128) socket.destroy();
          return;
        }
        socket.off('data', onData);
        if (head.subarray(0, nl).toString('latin1') !== token) {
          socket.destroy();
          return;
        }
        server.close();
        const rest = head.subarray(nl + 1);
        if (rest.length > 0) socket.unshift(rest);
        resolve(socket);
      };
      socket.on('data', onData);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(address, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const childEnv: Record<string, string | undefined> = {
    ...env,
    ONSET_BROWSER_MODE: '1',
    ONSET_BROWSER_PIPE: address,
    ONSET_BROWSER_TOKEN: token,
  };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const appArg = env[BrowserAppArgEnv] ?? '';
  const args = browserLaunchArgs(browser, userDataDir, widthPx, heightPx, true).filter(
    (a) => !/^--(remote-debugging-pipe|remote-debugging-port=.*|headless(=.*)?|single-process)$/.test(a),
  );
  child = spawn(browser, appArg ? [appArg, ...args] : args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: childEnv as NodeJS.ProcessEnv,
  });
  const cleanup = async () => {
    server.close();
    if (child) await killAndCleanup(child, userDataDir)();
    else fs.rmSync(userDataDir, { recursive: true, force: true });
  };
  const onAbort = () => {
    void cleanup();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const socket = await Promise.race([
      socketPromise,
      new Promise<never>((_, reject) => {
        child!.once('error', (err) =>
          reject(new QAProbeUnavailableError(`启动浏览器失败：${err.message}`, { cause: err })),
        );
        child!.once('exit', (code) =>
          reject(new QAProbeUnavailableError(`浏览器未连上 CDP 命名管道即退出（code=${code ?? 'signal'}）`)),
        );
      }),
    ]);
    const transport = new PipeCDPTransport(socket, socket, cleanup);
    await transport.send('Browser.getVersion').catch((err) => {
      throw new QAProbeUnavailableError(
        `浏览器 CDP 命名管道握手失败：${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    });
    return transport;
  } catch (err) {
    await cleanup();
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

async function launchWebSocketBrowser(
  browser: string,
  env: Record<string, string | undefined>,
  userDataDir: string,
  widthPx: number,
  heightPx: number,
  signal?: AbortSignal,
): Promise<CDPTransport> {
  const args = browserLaunchArgs(browser, userDataDir, widthPx, heightPx, false);
  const child = spawn(browser, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: env as NodeJS.ProcessEnv,
  });
  const cleanup = killAndCleanup(child, userDataDir);
  const onAbort = () => {
    void cleanup();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
        if (m?.[1]) resolve(m[1]);
      });
      child.once('error', (err) =>
        reject(new QAProbeUnavailableError(`启动浏览器失败：${err.message}`, { cause: err })),
      );
      child.once('exit', (code) =>
        reject(new QAProbeUnavailableError(`浏览器未暴露 CDP 端口即退出（code=${code ?? 'signal'}）`)),
      );
    });
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new QAProbeUnavailableError('连接浏览器 CDP WebSocket 失败')), {
        once: true,
      });
    });
    return new WebSocketCDPTransport(ws, cleanup);
  } catch (err) {
    await cleanup();
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
