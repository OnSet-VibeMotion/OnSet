/**
 * WebGL `gl.readPixels` dual-buffer `Blob` POST loopback fast-capture driver & half-res keyframe contact sheet.
 *
 * Inspired by NVIDIA NVlabs/nanolize (nano-code2video/skill/assets/capture.cjs), Apache-2.0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import * as mediaprobe from '../mediaprobe';
import { buildWaitReadyScript, launchCDPBrowser, startSceneStaticServer } from '../sceneqa';
import {
  assertEvalNoException,
  assertWebglStageAvailable,
  buildCaptureLoopScript,
  buildDeterministicSeekExpr,
  buildSingleFrameScript,
  type CaptureMode,
  composeWebglBrowserWrapper,
  rgbaBottomUpToRgbTopDown,
  startWebglFrameReceiver,
  WebglCaptureUnavailableError,
  type WebglFrameReceiver,
  WebglInitHookScript,
} from './webgl_capture_runtime';

export * from './webgl_capture_runtime';

async function openWebglPage(opts: {
  sceneDir: string;
  widthPx: number;
  heightPx: number;
  env: Record<string, string | undefined>;
  captureMode: CaptureMode;
  signal?: AbortSignal;
  wrapBrowserLaunch?: (argv: string[]) => string[];
}) {
  const server = await startSceneStaticServer(opts.sceneDir);
  const transport = await launchCDPBrowser(
    opts.env,
    opts.widthPx,
    opts.heightPx,
    undefined,
    opts.signal,
    composeWebglBrowserWrapper(process.platform, opts.env, opts.wrapBrowserLaunch),
  );
  const runtimeErrors: string[] = [];
  let sessionId = '';
  let targetId = '';
  try {
    targetId = ((await transport.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string }).targetId;
    sessionId = ((await transport.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string })
      .sessionId;
    let resolveLoad: (() => void) | null = null;
    const loadPromise = new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });
    const off = transport.onEvent((method, params, sid) => {
      if (sid && sid !== sessionId) return;
      if (method === 'Page.loadEventFired') resolveLoad?.();
      else if (method === 'Runtime.exceptionThrown') {
        const d = params.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
        runtimeErrors.push(d?.exception?.description ?? d?.text ?? 'exceptionThrown');
      } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
        const args = Array.isArray(params.args) ? params.args : [];
        runtimeErrors.push(
          args
            .map((a) =>
              String(
                (a as { value?: unknown; description?: string }).value ??
                  (a as { description?: string }).description ??
                  '',
              ),
            )
            .join(' '),
        );
      }
    });
    await transport.send('Page.enable', {}, sessionId);
    await transport.send('Runtime.enable', {}, sessionId);
    await transport.send(
      'Emulation.setDeviceMetricsOverride',
      { width: opts.widthPx, height: opts.heightPx, deviceScaleFactor: 1, mobile: false },
      sessionId,
    );
    await transport.send('Page.addScriptToEvaluateOnNewDocument', { source: WebglInitHookScript }, sessionId);
    await transport.send('Page.navigate', { url: `${server.baseUrl}/index.html` }, sessionId);
    await loadPromise;
    await transport.send(
      'Runtime.evaluate',
      { expression: buildWaitReadyScript(15_000), awaitPromise: true, returnByValue: true },
      sessionId,
    );
    await assertWebglStageAvailable(transport, sessionId, opts.captureMode);
    return {
      server,
      transport,
      sessionId,
      targetId,
      runtimeErrors,
      close: async () => {
        off();
        await transport.send('Target.closeTarget', { targetId }).catch(() => {});
        await transport.close().catch(() => {});
        await server.close().catch(() => {});
      },
    };
  } catch (err) {
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
    throw err;
  }
}

export interface WebglVideoCaptureOptions {
  sceneDir: string;
  widthPx: number;
  heightPx: number;
  fps: number;
  totalFrames: number;
  dest: string;
  env: Record<string, string | undefined>;
  toolchain: mediaprobe.Toolchain;
  captureMode?: CaptureMode;
  crf?: number;
  preset?: string;
  signal?: AbortSignal;
  wrapBrowserLaunch?: (argv: string[]) => string[];
}

/** Stream `gl.readPixels` RGBA frames via dual-buffer `Blob` POST directly into FFmpeg BT.709 vflip encoder. */
export async function captureSceneVideoViaWebgl(opts: WebglVideoCaptureOptions): Promise<void> {
  const page = await openWebglPage({ ...opts, captureMode: opts.captureMode ?? 'auto' });
  const timestamps = Array.from({ length: opts.totalFrames }, (_, i) => i / opts.fps);
  let receiver: WebglFrameReceiver | null = null;
  try {
    await mediaprobe.encodeRawRgbaVideoFromPipe(opts.toolchain, {
      dest: opts.dest,
      widthPx: opts.widthPx,
      heightPx: opts.heightPx,
      fps: opts.fps,
      totalFrames: opts.totalFrames,
      crf: opts.crf,
      preset: opts.preset,
      vflip: true,
      signal: opts.signal,
      writeFrames: async (writeRgba) => {
        receiver = await startWebglFrameReceiver({
          expectedBytes: opts.widthPx * opts.heightPx * 4,
          allowedOrigin: page.server.baseUrl,
          onFrame: async (buf) => {
            await writeRgba(buf);
          },
        });
        const res = await page.transport.send(
          'Runtime.evaluate',
          {
            expression: buildCaptureLoopScript(opts.widthPx, opts.heightPx, timestamps, receiver.url),
            awaitPromise: true,
            returnByValue: true,
          },
          page.sessionId,
        );
        assertEvalNoException(res, 'WebGL 捕获失败');
        if (page.runtimeErrors.length > 0) throw new Error(`WebGL 页面报错：${page.runtimeErrors[0]}`);
        if (receiver.firstError) throw receiver.firstError;
        if (receiver.receivedFrames !== opts.totalFrames) {
          throw new Error(`WebGL 捕获帧数不足：期望 ${opts.totalFrames}，实测 ${receiver.receivedFrames}`);
        }
      },
    });
  } finally {
    if (receiver) await (receiver as WebglFrameReceiver).close().catch(() => {});
    await page.close();
  }
}

export interface AttachedWebglFrameSource {
  captureAt(atSeconds: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** Attach a single-frame `gl.readPixels` `Blob` POST reader to an already-loaded CDP WebGL session. */
export async function attachWebglFrameSource(opts: {
  transport: { send: (m: string, p?: Record<string, unknown>, sid?: string) => Promise<Record<string, unknown>> };
  sessionId: string;
  allowedOrigin: string;
  widthPx: number;
  heightPx: number;
  captureMode: CaptureMode;
}): Promise<AttachedWebglFrameSource> {
  await assertWebglStageAvailable(opts.transport, opts.sessionId, opts.captureMode);
  let latestRgba: Buffer | null = null;
  const receiver = await startWebglFrameReceiver({
    expectedBytes: opts.widthPx * opts.heightPx * 4,
    allowedOrigin: opts.allowedOrigin,
    onFrame: (buf) => {
      latestRgba = buf;
    },
  });
  const rgbBuf = new Uint8Array(opts.widthPx * opts.heightPx * 3);
  return {
    captureAt: async (atSeconds: number): Promise<Uint8Array> => {
      latestRgba = null;
      const res = await opts.transport.send(
        'Runtime.evaluate',
        {
          expression: buildSingleFrameScript(opts.widthPx, opts.heightPx, atSeconds, receiver.url),
          awaitPromise: true,
          returnByValue: true,
        },
        opts.sessionId,
      );
      assertEvalNoException(res, 'WebGL 单帧捕获失败');
      if (receiver.firstError) throw receiver.firstError;
      if (!latestRgba) throw new Error(`WebGL 单帧未收到像素数据（t=${atSeconds.toFixed(4)}s）`);
      return rgbaBottomUpToRgbTopDown(latestRgba, opts.widthPx, opts.heightPx, rgbBuf);
    },
    close: () => receiver.close().catch(() => {}),
  };
}

/** Convenience wrapper returning `null` in `cdp` mode or when `auto` mode cleanly falls back. */
export async function tryAttachWebglFrameSource(
  transport: { send: (m: string, p?: Record<string, unknown>, sid?: string) => Promise<Record<string, unknown>> },
  sessionId: string,
  allowedOrigin: string,
  widthPx: number,
  heightPx: number,
  captureMode: CaptureMode,
): Promise<AttachedWebglFrameSource | null> {
  if (captureMode === 'cdp') return null;
  try {
    return await attachWebglFrameSource({ transport, sessionId, allowedOrigin, widthPx, heightPx, captureMode });
  } catch (err) {
    if (captureMode === 'webgl' || !(err instanceof WebglCaptureUnavailableError)) throw err;
    return null;
  }
}

/** Capture half-res timestamp keyframes straight into a contact sheet JPEG/PNG without full MP4 encoding. */
export async function captureSceneKeyframeSheet(opts: {
  sceneDir: string;
  widthPx: number;
  heightPx: number;
  fps: number;
  keyframes: readonly number[];
  sheetPath: string;
  env: Record<string, string | undefined>;
  toolchain: mediaprobe.Toolchain;
  captureMode?: CaptureMode;
  signal?: AbortSignal;
}): Promise<{ sheetPath: string; tiles: number; method: 'webgl-blob' | 'cdp-half-res' }> {
  if (opts.keyframes.length === 0) throw new Error('关键帧联系表至少需要一个时间戳');
  const captureMode = opts.captureMode ?? 'auto';
  const tilePngs: mediaprobe.ContactSheetTileInput[] = [];
  let method: 'webgl-blob' | 'cdp-half-res' = 'webgl-blob';

  if (captureMode !== 'cdp') {
    let page: Awaited<ReturnType<typeof openWebglPage>> | null = null;
    let receiver: WebglFrameReceiver | null = null;
    try {
      page = await openWebglPage({ ...opts, captureMode });
      const received: Buffer[] = [];
      receiver = await startWebglFrameReceiver({
        expectedBytes: opts.widthPx * opts.heightPx * 4,
        allowedOrigin: page.server.baseUrl,
        onFrame: (buf) => {
          received.push(buf);
        },
      });
      const res = await page.transport.send(
        'Runtime.evaluate',
        {
          expression: buildCaptureLoopScript(opts.widthPx, opts.heightPx, opts.keyframes, receiver.url),
          awaitPromise: true,
          returnByValue: true,
        },
        page.sessionId,
      );
      assertEvalNoException(res, 'WebGL 关键帧预览失败');
      if (receiver.firstError) throw receiver.firstError;
      if (received.length !== opts.keyframes.length) {
        throw new Error(`WebGL 关键帧数量不匹配：期望 ${opts.keyframes.length}，实测 ${received.length}`);
      }
      for (let i = 0; i < received.length; i++) {
        const rgb = rgbaBottomUpToRgbTopDown(received[i]!, opts.widthPx, opts.heightPx);
        tilePngs.push({
          png: mediaprobe.encodePngRgb({ width: opts.widthPx, height: opts.heightPx, rgb }),
          frame: Math.round(opts.keyframes[i]! * opts.fps),
          atSeconds: opts.keyframes[i]!,
        });
      }
    } catch (err) {
      if (captureMode === 'webgl' || !(err instanceof WebglCaptureUnavailableError)) throw err;
      method = 'cdp-half-res';
    } finally {
      if (receiver) await receiver.close().catch(() => {});
      if (page) await page.close().catch(() => {});
    }
  } else {
    method = 'cdp-half-res';
  }

  if (method === 'cdp-half-res') {
    const server = await startSceneStaticServer(opts.sceneDir);
    const transport = await launchCDPBrowser(opts.env, opts.widthPx, opts.heightPx, undefined, opts.signal);
    try {
      const { targetId } = (await transport.send('Target.createTarget', { url: 'about:blank' })) as {
        targetId: string;
      };
      const { sessionId } = (await transport.send('Target.attachToTarget', { targetId, flatten: true })) as {
        sessionId: string;
      };
      await transport.send('Page.enable', {}, sessionId);
      await transport.send('Runtime.enable', {}, sessionId);
      await transport.send(
        'Emulation.setDeviceMetricsOverride',
        { width: opts.widthPx, height: opts.heightPx, deviceScaleFactor: 1, mobile: false },
        sessionId,
      );
      let resolveLoad: (() => void) | null = null;
      const loaded = new Promise<void>((r) => {
        resolveLoad = r;
      });
      const off = transport.onEvent((m, _p, sid) => {
        if ((!sid || sid === sessionId) && m === 'Page.loadEventFired') resolveLoad?.();
      });
      try {
        await transport.send('Page.navigate', { url: `${server.baseUrl}/index.html` }, sessionId);
        await loaded;
        await transport.send(
          'Runtime.evaluate',
          { expression: buildWaitReadyScript(15_000), awaitPromise: true, returnByValue: true },
          sessionId,
        );
        for (const t of opts.keyframes) {
          opts.signal?.throwIfAborted();
          await transport.send(
            'Runtime.evaluate',
            { expression: buildDeterministicSeekExpr(t), awaitPromise: true, returnByValue: true },
            sessionId,
          );
          const shot = await transport.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, sessionId);
          if (typeof shot.data !== 'string' || !shot.data) throw new Error(`关键帧 t=${t} 截图为空`);
          tilePngs.push({ png: Buffer.from(shot.data, 'base64'), frame: Math.round(t * opts.fps), atSeconds: t });
        }
      } finally {
        off();
        await transport.send('Target.closeTarget', { targetId }).catch(() => {});
      }
    } finally {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  }

  const sheetOut = path.resolve(opts.sheetPath);
  fs.mkdirSync(path.dirname(sheetOut), { recursive: true });
  const composed = mediaprobe.composeContactSheet(tilePngs, { tileWidth: Math.min(480, opts.widthPx) });
  const ext = path.extname(sheetOut).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') {
    const img = mediaprobe.decodePngRgb(composed.png);
    await mediaprobe.encodeRgbImageToJpeg(opts.toolchain, img, sheetOut, 2, opts.signal);
  } else {
    atomicWrite(sheetOut, composed.png, 0o644);
  }
  return { sheetPath: sheetOut, tiles: tilePngs.length, method };
}
