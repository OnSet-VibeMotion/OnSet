// CDP 浏览器启动共享辅助与 hook 命名管道/Unix socket 握手通道。
import { type ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { BrowserAppArgEnv } from '../hyperframes';
import { PipeCDPTransport } from './cdp_transport';
import { type CDPTransport, QAProbeUnavailableError } from './types';

/** 仅在 Linux 确需关闭沙箱时（root、容器无 userns、或 AppArmor 禁用非特权 userns）返回 true。 */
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

/** 构造浏览器启动参数，兼容 onset-browser、chrome-headless-shell 与 Chromium。 */
export function browserLaunchArgs(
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
  if (linuxNeedsNoSandbox()) {
    args.push('--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage');
  }
  return args;
}

function childExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (childExited(child)) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(childExited(child));
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', onExit);
  });
}

/** 共享单一清理 Promise：严格等待子进程退出（SIGTERM → SIGKILL）后再删除临时 profile 目录。 */
export function killAndCleanup(child: ChildProcess, userDataDir: string): () => Promise<void> {
  let promise: Promise<void> | null = null;
  return () => {
    if (promise) return promise;
    promise = (async () => {
      if (!childExited(child)) {
        try {
          child.kill('SIGTERM');
        } catch {
          // 进程可能刚退出
        }
        const exitedGracefully = await waitForExit(child, 1500);
        if (!exitedGracefully && !childExited(child)) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          await waitForExit(child, 1500);
        }
      }
      fs.rmSync(userDataDir, { recursive: true, force: true });
    })();
    return promise;
  };
}

export function abortRace(signal?: AbortSignal): { promise: Promise<never>; dispose: () => void } {
  if (!signal) return { promise: new Promise<never>(() => {}), dispose: () => {} };
  let onAbort = () => {};
  const promise = new Promise<never>((_, reject) => {
    const fail = () => reject(signal.reason ?? new Error('浏览器启动已中断'));
    if (signal.aborted) {
      fail();
      return;
    }
    onAbort = fail;
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return { promise, dispose: () => signal.removeEventListener('abort', onAbort) };
}

export async function launchHookPipeBrowser(
  browser: string,
  env: Record<string, string | undefined>,
  userDataDir: string,
  widthPx: number,
  heightPx: number,
  signal?: AbortSignal,
  wrapLaunch?: (argv: string[]) => string[],
): Promise<CDPTransport> {
  const token = crypto.randomBytes(16).toString('hex');
  const address =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\onset-qa-${token}`
      : path.join(os.tmpdir(), `onset-qa-${token.slice(0, 16)}.sock`);
  let childCleanup: (() => Promise<void>) | null = null;
  const pendingSockets = new Set<net.Socket>();
  let handedOffSocket: net.Socket | null = null;
  let cleanupPromise: Promise<void> | null = null;
  const server = net.createServer();

  const cleanup = (): Promise<void> => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      server.close();
      for (const s of pendingSockets) {
        if (s !== handedOffSocket) s.destroy();
      }
      pendingSockets.clear();
      if (childCleanup) await childCleanup();
      else fs.rmSync(userDataDir, { recursive: true, force: true });
    })();
    return cleanupPromise;
  };

  const aborted = abortRace(signal);
  try {
    const socketPromise = new Promise<{ socket: net.Socket; onEarlyError: () => void }>((resolve, reject) => {
      server.on('error', reject);
      server.on('connection', (socket) => {
        pendingSockets.add(socket);
        const onEarlyError = () => socket.destroy();
        socket.on('error', onEarlyError);
        socket.on('close', () => pendingSockets.delete(socket));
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
          handedOffSocket = socket;
          pendingSockets.delete(socket);
          resolve({ socket, onEarlyError });
        };
        socket.on('data', onData);
      });
    });

    await Promise.race([
      aborted.promise,
      new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(address, () => {
          server.off('error', reject);
          resolve();
        });
      }),
    ]);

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
    const rawArgv = [browser, ...(appArg ? [appArg, ...args] : args)];
    const argv = wrapLaunch ? wrapLaunch(rawArgv) : rawArgv;
    const child = spawn(argv[0]!, argv.slice(1), {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: childEnv as NodeJS.ProcessEnv,
    });
    childCleanup = killAndCleanup(child, userDataDir);

    const { socket, onEarlyError } = await Promise.race([
      aborted.promise,
      socketPromise,
      new Promise<never>((_, reject) => {
        child.once('error', (err) =>
          reject(new QAProbeUnavailableError(`启动浏览器失败：${err.message}`, { cause: err })),
        );
        child.once('exit', (code) =>
          reject(new QAProbeUnavailableError(`浏览器未连上 CDP 命名管道即退出（code=${code ?? 'signal'}）`)),
        );
      }),
    ]);
    const transport = new PipeCDPTransport(socket, socket, cleanup);
    socket.off('error', onEarlyError);
    try {
      await Promise.race([
        aborted.promise,
        transport.send('Browser.getVersion').catch((err) => {
          throw new QAProbeUnavailableError(
            `浏览器 CDP 命名管道握手失败：${err instanceof Error ? err.message : String(err)}`,
            { cause: err },
          );
        }),
      ]);
      return transport;
    } catch (err) {
      await transport.close().catch(() => {});
      throw err;
    }
  } catch (err) {
    await cleanup();
    throw err;
  } finally {
    aborted.dispose();
  }
}
