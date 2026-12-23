// 共享的无头 Chromium CDP 场景会话管理与确定性时间轴 seek 脚本构造器（供 continuity / legibility 探针复用）。
import fs from 'node:fs';
import path from 'node:path';
import * as determinism from '../determinism';
import { launchCDPBrowser, resolveServedFile, type StaticSceneServer, startSceneStaticServer } from './cdp_client';
import { buildWaitReadyScript, initProbeScript } from './probe_browser_script';
import type { CDPTransport } from './types';

export interface SceneSessionOptions {
  sceneDir: string;
  entry?: string;
  widthPx?: number;
  heightPx?: number;
  fps?: number;
  durationSeconds?: number;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  timeoutMs?: number;
  browserPath?: string;
  connect?: (url: string, widthPx: number, heightPx: number, signal?: AbortSignal) => Promise<CDPTransport>;
}

export interface SceneSession {
  readonly sceneDir: string;
  readonly entry: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly fps: number;
  readonly durationSeconds: number;
  /** Capture a PNG screenshot on the same page, or synthesize a deterministic test frame. */
  captureScreenshot?(): Promise<Buffer>;
  readonly signal: AbortSignal;
  evaluate<T>(expression: string): Promise<T>;
  evaluate<T>(expression: string, options: { collectErrors: true }): Promise<{ value: T; errors: RawPageError[] }>;
}

/** 解析相对路径入口 HTML：显式 entry 须为镜头目录内合法 HTML 常规文件，并按路径段编码。 */
export function resolveSceneEntry(sceneDir: string, explicit?: string): { entry: string; encodedPath: string } {
  const realRoot = fs.realpathSync(sceneDir);
  if (explicit && explicit.trim() !== '') {
    const clean = explicit.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    const ext = path.posix.extname(clean).toLowerCase();
    if (ext !== '.html' && ext !== '.htm') {
      throw new Error(`指定的合成入口必须是 HTML 文件：${clean}`);
    }
    const encodedPath = clean.split('/').map(encodeURIComponent).join('/');
    if (!resolveServedFile(realRoot, '', '/' + encodedPath)) {
      throw new Error(`找不到指定的合法合成入口文件：${clean}`);
    }
    return { entry: clean, encodedPath };
  }
  const scan = determinism.scan(sceneDir);
  if (scan.entries.length === 0) {
    throw new Error(`镜头目录里找不到 index.html 或顶层 .html 合成入口：${sceneDir}`);
  }
  const entry = scan.entries[0]!;
  return { entry, encodedPath: entry.split('/').map(encodeURIComponent).join('/') };
}

/** 生成按采样率均匀覆盖 [0, durationSeconds] 的时间戳序列（含首尾点）。 */
export function buildSampleTimestamps(durationSeconds: number, sampleHz: number, maxSamples = 180): number[] {
  const dur = Math.max(0, Number.isFinite(durationSeconds) ? durationSeconds : 0);
  if (dur <= 0) return [0];
  const hz = sampleHz > 0 && Number.isFinite(sampleHz) ? sampleHz : 5;
  const rawSteps = Math.max(1, Math.ceil(dur * hz));
  const steps = Math.min(Math.max(1, maxSamples - 1), rawSteps);
  const out: number[] = [];
  for (let i = 0; i <= steps; i++) {
    out.push(Number(((dur * i) / steps).toFixed(4)));
  }
  return out;
}

/**
 * 返回浏览器内确定性 seek 代码片段：暂停并对齐 __timelines / __hf / __player / hf-seek / Lottie / Web Animations，
 * 再等待两帧 rAF 让布局与合成层完全生效。
 */
export const browserSeekHelperJS = `
async function __onsetSeekTo(frame, atSeconds) {
  if (window.__timelines && typeof window.__timelines === 'object') {
    for (const tl of Object.values(window.__timelines)) {
      if (!tl) continue;
      if (typeof tl.pause === 'function') tl.pause(atSeconds, false);
      else if (typeof tl.seek === 'function') tl.seek(atSeconds, false);
      else if (typeof tl.time === 'function') tl.time(atSeconds);
    }
  }
  if (window.__hf && typeof window.__hf.seek === 'function') await window.__hf.seek(atSeconds);
  if (window.__player && typeof window.__player.seek === 'function') await window.__player.seek(atSeconds);
  const pending = [];
  window.dispatchEvent(new CustomEvent('hf-seek', {
    detail: { time: atSeconds, frame, waitUntil: (p) => { if (p && typeof p.then === 'function') pending.push(p); } },
  }));
  if (pending.length > 0) await Promise.all(pending);
  if (Array.isArray(window.__hfLottie)) {
    for (const inst of window.__hfLottie) {
      if (inst && typeof inst.goToAndStop === 'function') inst.goToAndStop(atSeconds * 1000, false);
    }
  }
  if (typeof document.getAnimations === 'function') {
    for (const anim of document.getAnimations()) {
      try { anim.pause(); anim.currentTime = atSeconds * 1000; } catch (_) {}
    }
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}
`;

function raceWithSignal<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(signal.reason ?? new Error('QA 探针已中断'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('QA 探针已中断'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

interface RawPageError {
  kind?: string;
  message?: string;
  source?: string;
}

function formatCdpException(details: unknown): string {
  const d = details as { text?: string; exception?: { description?: string } } | undefined;
  const raw = d?.exception?.description || d?.text || 'Runtime.evaluate failed';
  return raw.split('\n')[0] ?? raw;
}

function formatPageErrors(errors: readonly RawPageError[]): string {
  const msgs: string[] = [];
  for (const e of errors) {
    const msg = (e.message || 'unknown error').trim();
    const src = e.source ? ` (${e.source})` : '';
    const line = `${e.kind || 'error'}: ${msg}${src}`;
    if (!msgs.includes(line)) msgs.push(line);
  }
  return `合成初始化或运行期发生页面错误：${msgs.slice(0, 3).join('；')}`;
}

/** 接管异步创建的可关闭资源：即使调用方已先取消并执行完 finally，也在创建成功后立即关闭以防泄漏。 */
function trackClosable<R extends { close(): Promise<void> }>(
  promise: Promise<R>,
  assign: (res: R) => void,
  isCleanedUp: () => boolean,
): Promise<R> {
  promise.then(
    (res) => {
      if (isCleanedUp()) res.close().catch(() => {});
      else assign(res);
    },
    () => {},
  );
  return promise;
}

/**
 * 启动本地只读静态服务与无头 Chromium CDP 会话，加载入口 HTML 并等待字体与 buildReady，
 * 在回调结束后保证关闭目标页、浏览器与静态服务。
 */
export async function withSceneSession<T>(
  options: SceneSessionOptions,
  fn: (session: SceneSession) => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  const sceneDir = path.resolve(options.sceneDir);
  const { entry, encodedPath } = resolveSceneEntry(sceneDir, options.entry);
  const fps = options.fps && options.fps > 0 ? options.fps : 30;
  const widthPx = options.widthPx && options.widthPx > 0 ? options.widthPx : 1920;
  const heightPx = options.heightPx && options.heightPx > 0 ? options.heightPx : 1080;
  const durationSeconds = options.durationSeconds && options.durationSeconds > 0 ? options.durationSeconds : 3;
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 30_000;

  const ac = new AbortController();
  const onParentAbort = () => ac.abort(options.signal?.reason);
  if (options.signal) {
    if (options.signal.aborted) ac.abort(options.signal.reason);
    else options.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => ac.abort(new Error(`QA 浏览器会话超时（>${timeoutMs}ms）`)), timeoutMs);

  let cleanedUp = false;
  let server: StaticSceneServer | null = null;
  let transport: CDPTransport | null = null;

  try {
    ac.signal.throwIfAborted();
    const serverPromise = trackClosable(
      startSceneStaticServer(sceneDir),
      (s) => {
        server = s;
      },
      () => cleanedUp,
    );
    server = await raceWithSignal(ac.signal, serverPromise);
    const url = `${server.baseUrl}/${encodedPath}`;
    const transportPromise = trackClosable(
      options.connect
        ? options.connect(url, widthPx, heightPx, ac.signal)
        : launchCDPBrowser(options.env ?? process.env, widthPx, heightPx, options.browserPath, ac.signal),
      (t) => {
        transport = t;
      },
      () => cleanedUp,
    );
    transport = await raceWithSignal(ac.signal, transportPromise);

    const send = (method: string, params: Record<string, unknown> = {}, sid?: string) =>
      raceWithSignal(ac.signal, transport!.send(method, params, sid));

    const { targetId } = (await send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };

    const cdpErrors: RawPageError[] = [];
    const consoleMessages: RawPageError[] = [];
    let loadResolve: (() => void) | null = null;
    const loadPromise = new Promise<void>((resolve) => {
      loadResolve = resolve;
    });
    const off = transport.onEvent((method, params, sid) => {
      if (sid && sid !== sessionId) return;
      if (method === 'Page.loadEventFired') {
        loadResolve?.();
        return;
      }
      if (method === 'Runtime.consoleAPICalled') {
        const level = String(params.type ?? '');
        if (level !== 'error' && level !== 'warning' && level !== 'warn') return;
        const args = Array.isArray(params.args) ? params.args : [];
        const message = args
          .map((arg) => {
            const a = arg as { value?: unknown; description?: string };
            return typeof a.value === 'string' ? a.value : (a.description ?? '');
          })
          .filter(Boolean)
          .join(' ');
        consoleMessages.push({ kind: level, message: message || 'console error', source: 'console' });
        return;
      }
      if (method === 'Runtime.exceptionThrown') {
        const details = params.exceptionDetails as
          | { text?: string; url?: string; lineNumber?: number; exception?: { description?: string } }
          | undefined;
        const src = details?.url
          ? `${details.url}${details.lineNumber !== undefined ? `:${details.lineNumber + 1}` : ''}`
          : '';
        cdpErrors.push({ kind: 'exception', message: formatCdpException(details), source: src });
      }
    });

    try {
      await send('Page.enable', {}, sessionId);
      await send('Runtime.enable', {}, sessionId);
      await send(
        'Emulation.setDeviceMetricsOverride',
        { width: widthPx, height: heightPx, deviceScaleFactor: 1, mobile: false },
        sessionId,
      );
      await send('Page.addScriptToEvaluateOnNewDocument', { source: initProbeScript }, sessionId);
      const navRes = await send('Page.navigate', { url }, sessionId);
      if (typeof navRes.errorText === 'string' && navRes.errorText !== '') {
        throw new Error(`合成入口导航失败：${navRes.errorText} (${entry})`);
      }
      await raceWithSignal(ac.signal, loadPromise);

      const readyBudget = Math.max(1000, timeoutMs - (Date.now() - startedAt) - 1000);
      const readyExpr = `(async () => {
        const __ready = await (${buildWaitReadyScript(readyBudget)});
        const __errors = Array.isArray(window.__onsetQAErrors) ? window.__onsetQAErrors.splice(0) : [];
        return { ...__ready, errors: __errors };
      })()`;
      const readyRes = await send(
        'Runtime.evaluate',
        { expression: readyExpr, awaitPromise: true, returnByValue: true },
        sessionId,
      );
      if (readyRes.exceptionDetails) {
        throw new Error(`等待合成就绪失败：${formatCdpException(readyRes.exceptionDetails)}`);
      }
      const readyVal = (
        readyRes.result as
          | { value?: { ok?: boolean; timedOut?: boolean; reason?: string; errors?: RawPageError[] } }
          | undefined
      )?.value;
      if (readyVal?.timedOut) {
        throw new Error(readyVal.reason || '合成初始化等待超时');
      }
      const initErrors = [...cdpErrors.splice(0), ...(Array.isArray(readyVal?.errors) ? readyVal.errors : [])];
      if (initErrors.length > 0) {
        throw new Error(formatPageErrors(initErrors));
      }

      const session: SceneSession = {
        sceneDir,
        entry,
        widthPx,
        heightPx,
        fps,
        durationSeconds,
        signal: ac.signal,
        async captureScreenshot(): Promise<Buffer> {
          const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true }, sessionId);
          if (typeof shot.data !== 'string' || shot.data === '') throw new Error('无头浏览器未返回有效 PNG 截图');
          return Buffer.from(shot.data, 'base64');
        },
        async evaluate<R>(
          expression: string,
          evaluateOptions?: { collectErrors?: boolean },
        ): Promise<R | { value: R; errors: RawPageError[] }> {
          ac.signal.throwIfAborted();
          if (cdpErrors.length > 0 && !evaluateOptions?.collectErrors)
            throw new Error(formatPageErrors(cdpErrors.splice(0)));
          const wrapped = `(async () => {
            const __val = await (${expression});
            const __errors = Array.isArray(window.__onsetQAErrors) ? window.__onsetQAErrors.splice(0) : [];
            return { __onsetQaWrap: true, value: __val, errors: __errors };
          })()`;
          const res = await send(
            'Runtime.evaluate',
            { expression: wrapped, awaitPromise: true, returnByValue: true },
            sessionId,
          );
          if (res.exceptionDetails) {
            throw new Error(`探针脚本执行异常：${formatCdpException(res.exceptionDetails)}`);
          }
          const raw = (res.result as { value?: unknown; description?: string } | undefined)?.value;
          const pageErrors = cdpErrors.splice(0);
          // Console warnings are diagnostic only for opt-in Lookdev. Existing probes retain
          // their historical exception/unhandled-rejection failure behavior.
          if (evaluateOptions?.collectErrors) pageErrors.push(...consoleMessages.splice(0));
          else consoleMessages.length = 0;
          if (!raw || typeof raw !== 'object' || (raw as { __onsetQaWrap?: boolean }).__onsetQaWrap !== true) {
            const description = (res.result as { description?: string } | undefined)?.description;
            throw new Error(`探针脚本返回值无法序列化为 CDP 结果${description ? `：${description}` : ''}`);
          }
          const env = raw as { value: R; errors?: RawPageError[] };
          if (Array.isArray(env.errors) && env.errors.length > 0) pageErrors.push(...env.errors);
          if (evaluateOptions?.collectErrors) return { value: env.value, errors: pageErrors } as R;
          if (pageErrors.length > 0) throw new Error(formatPageErrors(pageErrors));
          return env.value;
        },
      };

      const result = await fn(session);
      if (cdpErrors.length > 0) throw new Error(formatPageErrors(cdpErrors.splice(0)));
      await send('Target.closeTarget', { targetId }).catch(() => {});
      return result;
    } finally {
      off();
    }
  } finally {
    cleanedUp = true;
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);
    if (transport) await transport.close().catch(() => {});
    if (server) await server.close().catch(() => {});
  }
}
