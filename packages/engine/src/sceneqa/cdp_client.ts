// 零依赖原生 CDP 浏览器启动器（支持 macOS/Linux fd 3/4 管道、Windows 命名管道与 WebSocket 兜底）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { BrowserEnv, BrowserHookEnv, browserStatus } from '../hyperframes';
import { abortRace, browserLaunchArgs, killAndCleanup, launchHookPipeBrowser } from './cdp_launch_helpers';
import { PipeCDPTransport, WebSocketCDPTransport } from './cdp_transport';
import { type CDPTransport, QAProbeUnavailableError } from './types';

export { PipeCDPTransport, WebSocketCDPTransport } from './cdp_transport';
export { resolveServedFile, type StaticSceneServer, startSceneStaticServer } from './static_server';

/**
 * 启动片场已有浏览器（onset-browser / Windows hook 命名管道 / chrome-headless-shell）并建立 CDP 通道。
 */
export async function launchCDPBrowser(
  env: Record<string, string | undefined>,
  widthPx: number,
  heightPx: number,
  browserOverride?: string,
  signal?: AbortSignal,
  wrapLaunch?: (argv: string[]) => string[],
): Promise<CDPTransport> {
  signal?.throwIfAborted();
  const browser = browserOverride || (browserStatus(env).ok ? browserStatus(env).where : '');
  if (!browser) {
    throw new QAProbeUnavailableError('未找到可用的渲染浏览器（onset-browser 或 chrome-headless-shell）');
  }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-qa-browser-'));
  const useHookPipe = env[BrowserHookEnv] === '1' && browser === env[BrowserEnv];
  if (useHookPipe) {
    return launchHookPipeBrowser(browser, env, userDataDir, widthPx, heightPx, signal, wrapLaunch);
  }
  if (process.platform === 'win32') {
    return launchWebSocketBrowser(browser, env, userDataDir, widthPx, heightPx, signal, wrapLaunch);
  }
  return launchFdPipeBrowser(browser, env, userDataDir, widthPx, heightPx, signal, wrapLaunch);
}

async function launchFdPipeBrowser(
  browser: string,
  env: Record<string, string | undefined>,
  userDataDir: string,
  widthPx: number,
  heightPx: number,
  signal?: AbortSignal,
  wrapLaunch?: (argv: string[]) => string[],
): Promise<CDPTransport> {
  const rawArgv = [browser, ...browserLaunchArgs(browser, userDataDir, widthPx, heightPx, true)];
  const argv = wrapLaunch ? wrapLaunch(rawArgv) : rawArgv;
  const child = spawn(argv[0]!, argv.slice(1), {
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
  const aborted = abortRace(signal);
  try {
    await Promise.race([
      aborted.promise,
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
    await transport.close().catch(() => {});
    throw err;
  } finally {
    aborted.dispose();
  }
}

async function launchWebSocketBrowser(
  browser: string,
  env: Record<string, string | undefined>,
  userDataDir: string,
  widthPx: number,
  heightPx: number,
  signal?: AbortSignal,
  wrapLaunch?: (argv: string[]) => string[],
): Promise<CDPTransport> {
  const rawArgv = [browser, ...browserLaunchArgs(browser, userDataDir, widthPx, heightPx, false)];
  const argv = wrapLaunch ? wrapLaunch(rawArgv) : rawArgv;
  const child = spawn(argv[0]!, argv.slice(1), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: env as NodeJS.ProcessEnv,
  });
  const cleanup = killAndCleanup(child, userDataDir);
  const aborted = abortRace(signal);
  let ws: WebSocket | null = null;
  try {
    const wsUrl = await Promise.race([
      aborted.promise,
      new Promise<string>((resolve, reject) => {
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
      }),
    ]);
    ws = new WebSocket(wsUrl);
    await Promise.race([
      aborted.promise,
      new Promise<void>((resolve, reject) => {
        ws!.addEventListener('open', () => resolve(), { once: true });
        ws!.addEventListener('error', () => reject(new QAProbeUnavailableError('连接浏览器 CDP WebSocket 失败')), {
          once: true,
        });
      }),
    ]);
    return new WebSocketCDPTransport(ws, cleanup);
  } catch (err) {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    await cleanup();
    throw err;
  } finally {
    aborted.dispose();
  }
}
