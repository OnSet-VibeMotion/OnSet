/**
 * 确定性末帧状态交接（state-exit.json）CDP 抽取器：
 * 复用 W1-A sceneqa/cdp_client.ts 通过原生 CDP 管道 seek 至目标帧并调用
 * `window.__onsetStage.exportState(frame, atSeconds)`，严格校验后落盘。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as determinism from '../determinism';
import {
  buildWaitReadyScript,
  type CDPTransport,
  initProbeScript,
  launchCDPBrowser,
  resolveServedFile,
  startSceneStaticServer,
} from '../sceneqa';
import { finalizeStageExitState, type StageExitState, writeStageExitState } from './state_validate';

export {
  computeStageStateSha256,
  finalizeStageExitState,
  loadStageExitState,
  type StageActorState,
  type StageCameraState,
  type StageExitState,
  StageExitStateSchema,
  type StageLightingState,
  type StageStateExpected,
  writeStageExitState,
} from './state_validate';

export interface ExtractStageStateOptions {
  sceneDir: string;
  frame: number;
  fps?: number;
  widthPx?: number;
  heightPx?: number;
  stageId?: string;
  stageSha256?: string;
  sceneId?: string;
  entry?: string;
  outputPath?: string;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  timeoutMs?: number;
  browserPath?: string;
  connect?: (url: string, widthPx: number, heightPx: number, signal?: AbortSignal) => Promise<CDPTransport>;
}

function buildExtractScript(frame: number, atSeconds: number): string {
  const payload = JSON.stringify({ frame, atSeconds });
  return `(async () => {
  const { frame, atSeconds } = ${payload};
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
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const api = window.__onsetStage;
  if (!api || typeof api.exportState !== 'function') {
    return { __missing: true };
  }
  const state = await api.exportState(frame, atSeconds);
  return { __ok: true, state };
})()`;
}

function resolveEntryPath(sceneDir: string, explicit?: string): { entry: string; encodedPath: string } {
  const realRoot = fs.realpathSync(sceneDir);
  if (explicit && explicit.trim() !== '') {
    const clean = explicit.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    const encodedPath = clean.split('/').map(encodeURIComponent).join('/');
    if (!resolveServedFile(realRoot, '', '/' + encodedPath)) {
      throw new Error(`找不到指定的合成入口文件：${clean}`);
    }
    return { entry: clean, encodedPath };
  }
  const scan = determinism.scan(sceneDir);
  if (scan.entries.length === 0) throw new Error(`镜头目录找不到 HTML 合成入口：${sceneDir}`);
  const entry = scan.entries[0]!;
  return { entry, encodedPath: entry.split('/').map(encodeURIComponent).join('/') };
}

function raceWithSignal<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(signal.reason ?? new Error('舞台状态抽取已中断'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('舞台状态抽取已中断'));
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

function sendCdp(
  transport: CDPTransport,
  signal: AbortSignal,
  method: string,
  params: Record<string, unknown> = {},
  sessionId?: string,
): Promise<Record<string, unknown>> {
  return raceWithSignal(signal, transport.send(method, params, sessionId));
}

/** 经原生 CDP 管道 seek 到指定帧并调用 window.__onsetStage.exportState(frame) 抽取确定性末帧状态。 */
export async function extractStageExitState(options: ExtractStageStateOptions): Promise<StageExitState> {
  const startedAt = Date.now();
  const sceneDir = path.resolve(options.sceneDir);
  const { entry, encodedPath } = resolveEntryPath(sceneDir, options.entry);
  const fps = options.fps && options.fps > 0 ? options.fps : 30;
  const widthPx = options.widthPx && options.widthPx > 0 ? options.widthPx : 1920;
  const heightPx = options.heightPx && options.heightPx > 0 ? options.heightPx : 1080;
  const frame = Math.max(0, Math.floor(options.frame));
  const atSeconds = frame / fps;
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 20_000;

  const ac = new AbortController();
  const onParentAbort = () => ac.abort(options.signal?.reason);
  if (options.signal) {
    if (options.signal.aborted) ac.abort(options.signal.reason);
    else options.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => ac.abort(new Error(`舞台状态抽取超时（>${timeoutMs}ms）`)), timeoutMs);
  let server: Awaited<ReturnType<typeof startSceneStaticServer>> | null = null;
  let transport: CDPTransport | null = null;
  let closed = false;

  try {
    ac.signal.throwIfAborted();
    const serverStart = startSceneStaticServer(sceneDir);
    serverStart.then(
      (started) => {
        if (closed) started.close().catch(() => {});
      },
      () => {},
    );
    server = await raceWithSignal(ac.signal, serverStart);
    ac.signal.throwIfAborted();
    const url = `${server.baseUrl}/${encodedPath}`;
    const transportStart = options.connect
      ? options.connect(url, widthPx, heightPx, ac.signal)
      : launchCDPBrowser(options.env ?? process.env, widthPx, heightPx, options.browserPath, ac.signal);
    transportStart.then(
      (started) => {
        if (closed) started.close().catch(() => {});
      },
      () => {},
    );
    transport = await raceWithSignal(ac.signal, transportStart);

    const { targetId } = (await sendCdp(transport, ac.signal, 'Target.createTarget', { url: 'about:blank' })) as {
      targetId: string;
    };
    const { sessionId } = (await sendCdp(transport, ac.signal, 'Target.attachToTarget', {
      targetId,
      flatten: true,
    })) as { sessionId: string };

    let loadResolve: (() => void) | null = null;
    const loadPromise = new Promise<void>((resolve) => {
      loadResolve = resolve;
    });
    const off = transport.onEvent((method, _params, sid) => {
      if ((!sid || sid === sessionId) && method === 'Page.loadEventFired') loadResolve?.();
    });
    try {
      await sendCdp(transport, ac.signal, 'Page.enable', {}, sessionId);
      await sendCdp(transport, ac.signal, 'Runtime.enable', {}, sessionId);
      await sendCdp(
        transport,
        ac.signal,
        'Emulation.setDeviceMetricsOverride',
        { width: widthPx, height: heightPx, deviceScaleFactor: 1, mobile: false },
        sessionId,
      );
      await sendCdp(
        transport,
        ac.signal,
        'Page.addScriptToEvaluateOnNewDocument',
        { source: initProbeScript },
        sessionId,
      );
      const nav = await sendCdp(transport, ac.signal, 'Page.navigate', { url }, sessionId);
      if (typeof nav.errorText === 'string' && nav.errorText) {
        throw new Error(`导航到合成入口失败：${nav.errorText} (${entry})`);
      }
      await raceWithSignal(ac.signal, loadPromise);

      const readyBudget = Math.max(1000, timeoutMs - (Date.now() - startedAt) - 1000);
      const readyRes = await sendCdp(
        transport,
        ac.signal,
        'Runtime.evaluate',
        { expression: buildWaitReadyScript(readyBudget), awaitPromise: true, returnByValue: true },
        sessionId,
      );
      if (readyRes.exceptionDetails) throw new Error('等待共享舞台初始化就绪失败');
      const readyVal = (
        readyRes.result as { value?: { ok?: boolean; timedOut?: boolean; reason?: string } } | undefined
      )?.value;
      if (!readyVal || readyVal.ok !== true || readyVal.timedOut) {
        throw new Error(readyVal?.reason || '等待共享舞台初始化就绪未通过');
      }
      const evalRes = await sendCdp(
        transport,
        ac.signal,
        'Runtime.evaluate',
        { expression: buildExtractScript(frame, atSeconds), awaitPromise: true, returnByValue: true },
        sessionId,
      );
      if (evalRes.exceptionDetails) {
        const d = evalRes.exceptionDetails as { text?: string; exception?: { description?: string } };
        throw new Error(
          `调用 window.__onsetStage.exportState 异常：${d.exception?.description || d.text || 'unknown'}`,
        );
      }
      const val = (evalRes.result as { value?: { __missing?: boolean; __ok?: boolean; state?: unknown } } | undefined)
        ?.value;
      if (!val || val.__missing) {
        throw new Error('镜头未注册 window.__onsetStage.exportState(frame)，无法抽取确定性状态快照');
      }
      const state = finalizeStageExitState(val.state, {
        frame,
        atSeconds,
        stageId: options.stageId,
        stageSha256: options.stageSha256,
        sceneId: options.sceneId,
        elapsedMs: Date.now() - startedAt,
      });
      if (options.outputPath) writeStageExitState(state, options.outputPath);
      await sendCdp(transport, ac.signal, 'Target.closeTarget', { targetId }).catch(() => {});
      return state;
    } finally {
      off();
    }
  } finally {
    closed = true;
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);
    if (transport) await transport.close().catch(() => {});
    if (server) await server.close().catch(() => {});
  }
}
