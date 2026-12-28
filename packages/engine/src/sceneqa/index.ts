// Package sceneqa：游戏引擎级几何 / 视锥 / 黑帧 / 运行时异常 QA 探针入口。
import path from 'node:path';
import { goRound } from '../gofmt';
import { type ContactSheetTileInput, meanAbsoluteDifference, writeLabeledContactSheet } from '../mediaprobe';
import { launchCDPBrowser, type StaticSceneServer, startSceneStaticServer } from './cdp_client';
import {
  buildQAProbeReport,
  evaluateBlinkSamples,
  evaluateFrameSample,
  evaluateRuntimeErrors,
  evaluateStaticFrames,
  formatQAIssue,
} from './evaluate';
import { type DecodedPngFrame, decodePngFrame } from './png_stats';
import { buildFrameProbeScript, buildWaitReadyScript, initProbeScript } from './probe_browser_script';
import {
  defaultSampleFrames,
  formatExceptionDetails,
  raceWithSignal,
  resolveProbeEntry,
  sendCdp,
  writeQAProbeReportJSON,
} from './probe_helpers';
import type {
  CDPTransport,
  QAFrameStats,
  QAProbeIssue,
  QAProbeOptions,
  QAProbeReport,
  RawFrameSample,
  RawRuntimeError,
} from './types';

export * from './anti-slideshow';
export * from './camera-math-probe';
export * from './camera-repair';
export { launchCDPBrowser, PipeCDPTransport, resolveServedFile, startSceneStaticServer } from './cdp_client';
export * from './cdp_session';
export * from './clay-beauty-check';
export * from './continuity';
export * from './deliver-gate';
export * from './evaluate';
export * from './film_qa_types';
export * from './findings-ledger';
export * from './foot-skate-probe';
export * from './legibility';
export * from './lookdev-probe';
export { type DecodedPngFrame, decodePngFrame, decodePngGrayStats } from './png_stats';
export { buildFrameProbeScript, buildWaitReadyScript, initProbeScript, waitReadyScript } from './probe_browser_script';
export * from './rhythm';
export * from './spatial-lint';
export * from './tile-inspect';
export * from './types';
export { defaultSampleFrames, writeQAProbeReportJSON };

/**
 * 启动无头浏览器经原生 CDP 管道加载本地镜头合成，按帧执行四类探针并返回机器可读报告。
 */
export async function probeScene(options: QAProbeOptions): Promise<QAProbeReport> {
  const startedAt = Date.now();
  const sceneDir = path.resolve(options.sceneDir);
  const { entry, encodedPath } = resolveProbeEntry(sceneDir, options.entry);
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

  let server: StaticSceneServer | null = null;
  let transport: CDPTransport | null = null;

  try {
    ac.signal.throwIfAborted();
    server = await raceWithSignal(ac.signal, startSceneStaticServer(sceneDir));
    const url = `${server.baseUrl}/${encodedPath}`;
    transport = await raceWithSignal(
      ac.signal,
      options.connect
        ? options.connect(url, widthPx, heightPx, ac.signal)
        : launchCDPBrowser(options.env ?? process.env, widthPx, heightPx, options.browserPath, ac.signal),
    );

    const { targetId } = (await sendCdp(transport, ac.signal, 'Target.createTarget', { url: 'about:blank' })) as {
      targetId: string;
    };
    const { sessionId } = (await sendCdp(transport, ac.signal, 'Target.attachToTarget', {
      targetId,
      flatten: true,
    })) as { sessionId: string };

    const cdpErrors: RawRuntimeError[] = [];
    let mainFrameId = '';
    let mainLoaderId = '';
    let mainDocRequestId = '';
    const docRequests = new Map<string, { frameId: string; loaderId: string; url: string }>();
    let docFailMessage = '';
    let loadResolve: (() => void) | null = null;
    const loadPromise = new Promise<void>((resolve) => {
      loadResolve = resolve;
    });
    const isMainDocRequest = (reqId: string): boolean => {
      if (!reqId) return false;
      if (mainDocRequestId !== '') return reqId === mainDocRequestId;
      const info = docRequests.get(reqId);
      if (!info) return false;
      if (mainFrameId && info.frameId && info.frameId !== mainFrameId) return false;
      if (mainLoaderId && info.loaderId && info.loaderId !== mainLoaderId) return false;
      return true;
    };
    const off = transport.onEvent((method, params, sid) => {
      if (sid && sid !== sessionId) return;
      if (method === 'Page.loadEventFired') {
        loadResolve?.();
        return;
      }
      if (method === 'Network.requestWillBeSent') {
        if (String(params.type ?? '') === 'Document') {
          const reqId = String(params.requestId ?? '');
          const frameId = String(params.frameId ?? '');
          const loaderId = String(params.loaderId ?? '');
          const reqUrl = String((params.request as { url?: string } | undefined)?.url ?? '');
          if (reqId) {
            docRequests.set(reqId, { frameId, loaderId, url: reqUrl });
            const isMainFrame = mainFrameId !== '' ? frameId === mainFrameId : reqUrl === '' || reqUrl === url;
            if (isMainFrame) {
              mainDocRequestId = reqId;
              docFailMessage = '';
            }
          }
        }
        return;
      }
      if (method === 'Network.responseReceived') {
        const reqId = String(params.requestId ?? '');
        const type = String(params.type ?? '');
        const status = Number((params.response as { status?: number } | undefined)?.status ?? 200);
        if (type === 'Document' && isMainDocRequest(reqId) && status >= 400) {
          docFailMessage = `合成入口加载失败：HTTP ${status} (${entry})`;
        }
        return;
      }
      if (method === 'Network.loadingFailed') {
        const reqId = String(params.requestId ?? '');
        const type = String(params.type ?? '');
        if ((type === '' || type === 'Document') && isMainDocRequest(reqId)) {
          docFailMessage = `合成入口加载失败：${String(params.errorText ?? 'unknown')} (${entry})`;
        }
        return;
      }
      if (method === 'Runtime.exceptionThrown') {
        const details = params.exceptionDetails as
          | { text?: string; url?: string; lineNumber?: number; exception?: { description?: string } }
          | undefined;
        const msg = formatExceptionDetails(details);
        const src = details?.url
          ? `${details.url}${details.lineNumber !== undefined ? `:${details.lineNumber + 1}` : ''}`
          : '';
        cdpErrors.push({ kind: 'exception', message: msg, source: src });
      }
    });

    try {
      await sendCdp(transport, ac.signal, 'Page.enable', {}, sessionId);
      await sendCdp(transport, ac.signal, 'Runtime.enable', {}, sessionId);
      await sendCdp(transport, ac.signal, 'Network.enable', {}, sessionId).catch(() => {});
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
      const navRes = await sendCdp(transport, ac.signal, 'Page.navigate', { url }, sessionId);
      if (typeof navRes.frameId === 'string') mainFrameId = navRes.frameId;
      if (typeof navRes.loaderId === 'string') mainLoaderId = navRes.loaderId;
      if (typeof navRes.errorText === 'string' && navRes.errorText !== '') {
        throw new Error(`合成入口导航失败：${navRes.errorText} (${entry})`);
      }

      await raceWithSignal(ac.signal, loadPromise);
      if (docFailMessage) throw new Error(docFailMessage);

      const readyBudget = Math.max(1000, timeoutMs - (Date.now() - startedAt) - 1000);
      const readyRes = await sendCdp(
        transport,
        ac.signal,
        'Runtime.evaluate',
        { expression: buildWaitReadyScript(readyBudget), awaitPromise: true, returnByValue: true },
        sessionId,
      );
      if (readyRes.exceptionDetails) {
        throw new Error(`等待合成就绪失败：${formatExceptionDetails(readyRes.exceptionDetails)}`);
      }
      const readyVal = (
        readyRes.result as { value?: { ok?: boolean; timedOut?: boolean; reason?: string } } | undefined
      )?.value;
      if (readyVal && readyVal.timedOut) {
        throw new Error(readyVal.reason || '合成初始化等待超时');
      }

      const allIssues: QAProbeIssue[] = [];
      const allStats: QAFrameStats[] = [];
      const capturedTiles: ContactSheetTileInput[] = [];
      const blinkSamples: Array<{ frame: number; rgb: Uint8Array; width: number; height: number }> = [];
      let prevPng: DecodedPngFrame | null = null;
      const adjacentDiffs: number[] = [];
      const diffFrames: number[] = [];
      let declaredStatic = Boolean(options.allowStatic);
      let latestStageTelemetry: Record<string, unknown> | undefined;

      for (const frame of frames) {
        ac.signal.throwIfAborted();
        const atSeconds = frame / fps;
        const evalRes = await sendCdp(
          transport,
          ac.signal,
          'Runtime.evaluate',
          { expression: buildFrameProbeScript(frame, atSeconds), awaitPromise: true, returnByValue: true },
          sessionId,
        );
        const resultVal = (evalRes.result as { value?: RawFrameSample } | undefined)?.value;
        let sample: RawFrameSample;
        if (evalRes.exceptionDetails || !resultVal || typeof resultVal !== 'object') {
          const reason = evalRes.exceptionDetails
            ? formatExceptionDetails(evalRes.exceptionDetails)
            : '探针求值未返回有效帧快照';
          sample = {
            frame,
            at_seconds: atSeconds,
            texts: [],
            safe_area: null,
            heroes: [],
            runtime_errors: [{ kind: 'exception', message: `探针执行异常：${reason}`, source: 'probe' }],
          };
        } else {
          sample = resultVal;
        }
        if (sample.is_static) declaredStatic = true;
        if (sample.stage_telemetry) latestStageTelemetry = sample.stage_telemetry;
        if (cdpErrors.length > 0) {
          sample.runtime_errors = [...cdpErrors.splice(0), ...sample.runtime_errors];
        }

        let screenshotStats = null;
        if (!options.skipBlankCheck) {
          const shot = await sendCdp(
            transport,
            ac.signal,
            'Page.captureScreenshot',
            { format: 'png', fromSurface: true },
            sessionId,
          );
          if (typeof shot.data === 'string' && shot.data.length > 0) {
            const pngBuf = Buffer.from(shot.data, 'base64');
            if (options.contactSheetPath) {
              capturedTiles.push({ png: pngBuf, frame, atSeconds });
            }
            const decoded = decodePngFrame(pngBuf, atSeconds);
            screenshotStats = decoded.stats;
            if (options.checkBlink)
              blinkSamples.push({ frame, rgb: decoded.rgb, width: decoded.width, height: decoded.height });
            if (prevPng && prevPng.width === decoded.width && prevPng.height === decoded.height) {
              adjacentDiffs.push(meanAbsoluteDifference(prevPng.rgb, decoded.rgb));
            }
            prevPng = decoded;
            diffFrames.push(frame);
          }
        }
        const evaluated = evaluateFrameSample(sample, screenshotStats, { strictBroadcast: options.strictBroadcast });
        allIssues.push(...evaluated.issues);
        if (evaluated.frameStats) allStats.push(evaluated.frameStats);
      }

      const staticIssue = evaluateStaticFrames({
        totalFrames: Math.max(totalFrames, (frames[frames.length - 1] ?? 0) + 1),
        frames: diffFrames,
        adjacentDiffs,
        allowStatic: declaredStatic,
      });
      if (staticIssue) allIssues.push(staticIssue);
      const blinkEval = options.checkBlink ? evaluateBlinkSamples(blinkSamples, fps) : null;
      if (blinkEval) allIssues.push(...blinkEval.warnings);

      await sendCdp(transport, ac.signal, 'Target.closeTarget', { targetId }).catch(() => {});
      ac.signal.throwIfAborted();
      if (cdpErrors.length > 0) {
        const tailFrame = frames[frames.length - 1] ?? 0;
        allIssues.push(...evaluateRuntimeErrors(tailFrame, cdpErrors.splice(0)));
      }
      const report = buildQAProbeReport(sceneDir, entry, frames, Date.now() - startedAt, allIssues, allStats);
      if (blinkEval?.summary) report.blink_map = blinkEval.summary;
      if (latestStageTelemetry) report.stage_telemetry = latestStageTelemetry;
      if (options.contactSheetPath && capturedTiles.length > 0) {
        const s = writeLabeledContactSheet(options.contactSheetPath, capturedTiles, {
          columns: options.contactSheetColumns,
          tileWidth: options.contactSheetThumbWidth ?? 480,
        });
        report.contact_sheet = {
          path: options.contactSheetPath,
          width: s.width,
          height: s.height,
          columns: s.columns,
          rows: s.rows,
          tiles: s.tiles.map(({ index, frame, at_seconds, badge }) => ({ index, frame, at_seconds, badge })),
        };
      }
      return report;
    } finally {
      off();
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);
    if (transport) await transport.close().catch(() => {});
    if (server) await server.close().catch(() => {});
  }
}

export { formatQAIssue as formatIssue };
