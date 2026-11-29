// Package sceneqa：游戏引擎级几何 / 视锥 / 黑帧 / 运行时异常 QA 探针入口。
import fs from 'node:fs';
import path from 'node:path';
import * as determinism from '../determinism';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { marshalIndent } from '../gojson';
import { launchCDPBrowser, startSceneStaticServer } from './cdp_client';
import { buildQAProbeReport, evaluateFrameSample, formatQAIssue } from './evaluate';
import { decodePngGrayStats } from './png_stats';
import { buildFrameProbeScript, initProbeScript, waitReadyScript } from './probe_browser_script';
import type {
  CDPTransport,
  QAFrameStats,
  QAProbeIssue,
  QAProbeOptions,
  QAProbeReport,
  RawFrameSample,
  RawRuntimeError,
} from './types';

export { launchCDPBrowser, PipeCDPTransport, resolveServedFile, startSceneStaticServer } from './cdp_client';
export {
  buildQAProbeReport,
  evaluateBlankFrame,
  evaluateFrameSample,
  evaluateHeroFrustum,
  evaluateSafeAreaOverflow,
  evaluateTextOverlaps,
  formatQAIssue,
  projectBoxToClip,
} from './evaluate';
export { decodePngGrayStats } from './png_stats';
export { buildFrameProbeScript, initProbeScript, waitReadyScript } from './probe_browser_script';
export * from './types';

/** 默认采样 5 帧：0、25%、50%、75%、末帧（去重排序）。 */
export function defaultSampleFrames(totalFrames: number): number[] {
  const last = Math.max(0, totalFrames - 1);
  return [...new Set([0, goRound(last / 4), goRound(last / 2), goRound((last * 3) / 4), last])].sort((a, b) => a - b);
}

/** 原子写出探针 JSON 报告（遵循引擎 gojson 编码约定）。 */
export function writeQAProbeReportJSON(report: QAProbeReport, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  atomicWrite(dest, marshalIndent(report) + '\n', 0o644);
}

/** 解析相对路径入口 HTML，优先用显式 entry，否则按 determinism.scan 发现主入口。 */
function resolveEntry(sceneDir: string, explicit?: string): string {
  if (explicit && explicit.trim() !== '') {
    const clean = explicit.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!fs.existsSync(path.join(sceneDir, clean))) {
      throw new Error(`找不到指定的合成入口：${clean}`);
    }
    return clean;
  }
  const scan = determinism.scan(sceneDir);
  if (scan.entries.length === 0) {
    throw new Error(`镜头目录里找不到 index.html 或顶层 .html 合成入口：${sceneDir}`);
  }
  return scan.entries[0]!;
}

/**
 * 启动无头浏览器经原生 CDP 管道加载本地镜头合成，按帧执行四类探针并返回机器可读报告。
 */
export async function probeScene(options: QAProbeOptions): Promise<QAProbeReport> {
  const startedAt = Date.now();
  const sceneDir = path.resolve(options.sceneDir);
  const entry = resolveEntry(sceneDir, options.entry);
  const fps = options.fps && options.fps > 0 ? options.fps : 30;
  const widthPx = options.widthPx && options.widthPx > 0 ? options.widthPx : 1920;
  const heightPx = options.heightPx && options.heightPx > 0 ? options.heightPx : 1080;
  const totalFrames =
    options.durationSeconds && options.durationSeconds > 0 ? Math.max(1, goRound(options.durationSeconds * fps)) : 1;
  const frames =
    options.frames && options.frames.length > 0
      ? [...new Set(options.frames)].sort((a, b) => a - b)
      : defaultSampleFrames(totalFrames);

  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 20_000;
  const ac = new AbortController();
  const onParentAbort = () => ac.abort(options.signal?.reason);
  if (options.signal) {
    if (options.signal.aborted) ac.abort(options.signal.reason);
    else options.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => ac.abort(new Error(`QA 探针超时（>${timeoutMs}ms）`)), timeoutMs);

  const server = await startSceneStaticServer(sceneDir);
  const url = `${server.baseUrl}/${entry.split('/').map(encodeURIComponent).join('/')}`;
  let transport: CDPTransport | null = null;

  try {
    ac.signal.throwIfAborted();
    transport = options.connect
      ? await options.connect(url, widthPx, heightPx, ac.signal)
      : await launchCDPBrowser(options.env ?? process.env, widthPx, heightPx, options.browserPath, ac.signal);

    const { targetId } = (await transport.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await transport.send('Target.attachToTarget', {
      targetId,
      flatten: true,
    })) as { sessionId: string };

    const cdpErrors: RawRuntimeError[] = [];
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
      if (method === 'Runtime.exceptionThrown') {
        const details = params.exceptionDetails as
          | { text?: string; url?: string; lineNumber?: number; exception?: { description?: string } }
          | undefined;
        const msg = details?.exception?.description || details?.text || 'Uncaught runtime exception';
        const src = details?.url
          ? `${details.url}${details.lineNumber !== undefined ? `:${details.lineNumber + 1}` : ''}`
          : '';
        cdpErrors.push({ kind: 'exception', message: msg.split('\n')[0] ?? msg, source: src });
      }
    });

    try {
      await transport.send('Page.enable', {}, sessionId);
      await transport.send('Runtime.enable', {}, sessionId);
      await transport.send(
        'Emulation.setDeviceMetricsOverride',
        { width: widthPx, height: heightPx, deviceScaleFactor: 1, mobile: false },
        sessionId,
      );
      await transport.send('Page.addScriptToEvaluateOnNewDocument', { source: initProbeScript }, sessionId);
      await transport.send('Page.navigate', { url }, sessionId);

      await Promise.race([
        loadPromise,
        new Promise<never>((_, reject) => {
          ac.signal.addEventListener('abort', () => reject(ac.signal.reason ?? new Error('QA 探针已中断')), {
            once: true,
          });
        }),
      ]);

      await transport.send(
        'Runtime.evaluate',
        { expression: waitReadyScript, awaitPromise: true, returnByValue: true },
        sessionId,
      );

      const allIssues: QAProbeIssue[] = [];
      const allStats: QAFrameStats[] = [];

      for (const frame of frames) {
        ac.signal.throwIfAborted();
        const atSeconds = frame / fps;
        const evalRes = await transport.send(
          'Runtime.evaluate',
          { expression: buildFrameProbeScript(frame, atSeconds), awaitPromise: true, returnByValue: true },
          sessionId,
        );
        const resultObj = evalRes.result as { value?: RawFrameSample } | undefined;
        const sample: RawFrameSample = resultObj?.value ?? {
          frame,
          at_seconds: atSeconds,
          texts: [],
          safe_area: null,
          heroes: [],
          runtime_errors: [],
        };
        if (cdpErrors.length > 0) {
          sample.runtime_errors = [...cdpErrors.splice(0), ...sample.runtime_errors];
        }

        let screenshotStats = null;
        if (!options.skipBlankCheck) {
          const shot = await transport.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, sessionId);
          if (typeof shot.data === 'string' && shot.data.length > 0) {
            screenshotStats = decodePngGrayStats(Buffer.from(shot.data, 'base64'), atSeconds);
          }
        }
        const evaluated = evaluateFrameSample(sample, screenshotStats);
        allIssues.push(...evaluated.issues);
        if (evaluated.frameStats) allStats.push(evaluated.frameStats);
      }

      await transport.send('Target.closeTarget', { targetId }).catch(() => {});
      return buildQAProbeReport(sceneDir, entry, frames, Date.now() - startedAt, allIssues, allStats);
    } finally {
      off();
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);
    if (transport) await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

export { formatQAIssue as formatIssue };
