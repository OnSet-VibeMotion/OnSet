/**
 * Deterministic CDP scene renderer with physical 180-degree shutter linear-light
 * motion blur and adaptive inter-frame velocity gating.
 *
 * Uses OnSet's zero-dependency CDP transport (sceneqa) and pipes raw RGB24 frames
 * directly into FFmpeg via mediaprobe.encodeRawRgbVideoFromPipe with O(1) memory.
 */
import * as mediaprobe from '../mediaprobe';
import {
  type AttachedWebglFrameSource,
  type CaptureMode,
  composeWebglBrowserWrapper,
  tryAttachWebglFrameSource,
  WebglInitHookScript,
} from '../scene/webgl_capture';
import { buildWaitReadyScript, launchCDPBrowser, startSceneStaticServer } from '../sceneqa';
import {
  downsampleLumaGrid,
  type MotionBlurConfig,
  type MotionBlurMode,
  type ResolvedMotionBlurConfig,
  resolveMotionBlurConfig,
  type ShutterAlignment,
  shouldSupersampleFrame,
  shutterSampleTimes,
} from './shutter';
import { LinearFrameAccumulator } from './srgb';

export interface RenderMotionBlurOptions {
  sceneDir: string;
  widthPx: number;
  heightPx: number;
  fps: number;
  totalFrames: number;
  dest: string;
  browserEnv: Record<string, string | undefined>;
  toolchain: mediaprobe.Toolchain;
  motionBlur: MotionBlurConfig;
  crf?: number;
  preset?: string;
  captureMode?: CaptureMode;
  signal?: AbortSignal;
  /** Optional launch wrapper (e.g. macOS sandbox-exec) applied to the headless browser argv. */
  wrapBrowserLaunch?: (argv: string[]) => string[];
}

export interface MotionBlurRenderStats {
  mode: MotionBlurMode;
  shutter_angle: number;
  alignment: ShutterAlignment;
  samples: number;
  mad_threshold: number;
  total_frames: number;
  blurred_frames: number;
  skipped_frames: number;
  total_captures: number;
}

/**
 * Deterministic seek script compatible with GSAP timelines (`window.__timelines`),
 * HyperFrames (`window.__hf.seek`, `hf-seek` event), Lottie (`window.__hfLottie`),
 * and CSS/WAAPI animations (`document.getAnimations()`), followed by a 2x rAF paint flush.
 */
export function buildDeterministicSeekScript(atSeconds: number, frameValue: number): string {
  const payload = JSON.stringify({ atSeconds, frameValue });
  return `(async () => {
    const { atSeconds, frameValue } = ${payload};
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
      detail: {
        time: atSeconds,
        frame: frameValue,
        waitUntil: (p) => { if (p && typeof p.then === 'function') pending.push(p); },
      },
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
    return true;
  })()`;
}

export interface FrameCaptureSource {
  captureAt(atSeconds: number, frameValue: number): Promise<Uint8Array>;
}

/**
 * Pure frame-streaming driver for motion blur accumulation (decoupled from CDP so
 * unit tests can exercise all modes `off | auto | 4x | 8x` deterministically in-process).
 */
export async function streamMotionBlurFrames(opts: {
  widthPx: number;
  heightPx: number;
  fps: number;
  totalFrames: number;
  config: ResolvedMotionBlurConfig;
  source: FrameCaptureSource;
  writeRgb: (rgb: Uint8Array) => Promise<void>;
  signal?: AbortSignal;
}): Promise<MotionBlurRenderStats> {
  const { widthPx, heightPx, fps, totalFrames, config, source, writeRgb, signal } = opts;
  const stats: MotionBlurRenderStats = {
    mode: config.mode,
    shutter_angle: config.shutterAngle,
    alignment: config.alignment,
    samples: config.samples,
    mad_threshold: config.madThreshold,
    total_frames: totalFrames,
    blurred_frames: 0,
    skipped_frames: 0,
    total_captures: 0,
  };

  const capture = async (atSeconds: number, frameValue: number): Promise<Uint8Array> => {
    signal?.throwIfAborted();
    stats.total_captures++;
    return source.captureAt(atSeconds, frameValue);
  };

  if (config.mode === 'off' || config.samples <= 1) {
    for (let frame = 0; frame < totalFrames; frame++) {
      signal?.throwIfAborted();
      const rgb = await capture(frame / fps, frame);
      stats.skipped_frames++;
      await writeRgb(rgb);
    }
    return stats;
  }

  const acc = new LinearFrameAccumulator(widthPx, heightPx);
  const outBuf = new Uint8Array(widthPx * heightPx * 3);

  const renderBlurredFrame = async (frame: number): Promise<Uint8Array> => {
    const times = shutterSampleTimes(frame, fps, totalFrames, {
      shutterAngle: config.shutterAngle,
      samples: config.samples,
      alignment: config.alignment,
    });
    acc.reset();
    for (const t of times) {
      const sub = await capture(t, t * fps);
      acc.addFrame(sub, 1);
    }
    return acc.resolve(outBuf);
  };

  if (config.mode === '4x' || config.mode === '8x') {
    for (let frame = 0; frame < totalFrames; frame++) {
      signal?.throwIfAborted();
      const rgb = await renderBlurredFrame(frame);
      stats.blurred_frames++;
      await writeRgb(rgb);
    }
    return stats;
  }

  // Adaptive mode ('auto'): 3-frame sliding window [i-1, i, i+1] on downscaled luma MAD.
  // Keeps still/slow frames at exactly 1 capture/frame and triggers N-sample shutter blur
  // only when motion exceeds madThreshold.
  let prevLuma: Uint8Array | null = null;
  let currRgb: Uint8Array = await capture(0, 0);
  let currLuma: Uint8Array = downsampleLumaGrid(currRgb, widthPx, heightPx).luma;
  let nextRgb: Uint8Array | null = totalFrames > 1 ? await capture(1 / fps, 1) : null;
  let nextLuma: Uint8Array | null = nextRgb ? downsampleLumaGrid(nextRgb, widthPx, heightPx).luma : null;

  for (let frame = 0; frame < totalFrames; frame++) {
    signal?.throwIfAborted();
    const decision = shouldSupersampleFrame(prevLuma, currLuma, nextLuma, config.madThreshold);
    if (decision.triggered) {
      const blurred = await renderBlurredFrame(frame);
      stats.blurred_frames++;
      await writeRgb(blurred);
    } else {
      stats.skipped_frames++;
      await writeRgb(currRgb);
    }

    // Advance sliding window by 1 frame, releasing previous RGB frame reference immediately.
    prevLuma = currLuma;
    if (frame + 1 < totalFrames) {
      currRgb = nextRgb!;
      currLuma = nextLuma!;
      if (frame + 2 < totalFrames) {
        nextRgb = await capture((frame + 2) / fps, frame + 2);
        nextLuma = downsampleLumaGrid(nextRgb, widthPx, heightPx).luma;
      } else {
        nextRgb = null;
        nextLuma = null;
      }
    }
  }
  return stats;
}

function assertEvalOk(res: Record<string, unknown>, what: string): void {
  if (!res.exceptionDetails) return;
  const d = res.exceptionDetails as { text?: string; exception?: { description?: string } };
  throw new Error(`${what}：${d.exception?.description ?? d.text ?? 'Runtime.evaluate failed'}`);
}

/**
 * Render an HTML scene (`index.html`) deterministically via headless Chromium CDP
 * with linear-light physical shutter motion blur and encode to H.264 MP4.
 */
export async function renderSceneWithMotionBlur(opts: RenderMotionBlurOptions): Promise<MotionBlurRenderStats> {
  const config = resolveMotionBlurConfig(opts.motionBlur);
  const server = await startSceneStaticServer(opts.sceneDir);
  let transport: Awaited<ReturnType<typeof launchCDPBrowser>> | null = null;
  let onAbortClose: (() => void) | null = null;
  const captureMode: CaptureMode = opts.captureMode ?? 'auto';
  const wrapLaunch =
    captureMode !== 'cdp'
      ? composeWebglBrowserWrapper(process.platform, opts.browserEnv, opts.wrapBrowserLaunch)
      : opts.wrapBrowserLaunch;
  let webglSource: AttachedWebglFrameSource | null = null;
  try {
    transport = await launchCDPBrowser(
      opts.browserEnv,
      opts.widthPx,
      opts.heightPx,
      undefined,
      opts.signal,
      wrapLaunch,
    );
    // Host-side cancellation guard: immediately close CDP transport on abort even if the page main thread hangs.
    onAbortClose = () => {
      void transport?.close().catch(() => {});
    };
    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbortClose();
        opts.signal.throwIfAborted();
      }
      opts.signal.addEventListener('abort', onAbortClose, { once: true });
    }
    const { targetId } = (await transport.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await transport.send('Target.attachToTarget', { targetId, flatten: true })) as {
      sessionId: string;
    };

    let resolveLoad: (() => void) | null = null;
    let rejectLoad: ((err: Error) => void) | null = null;
    const loadPromise = new Promise<void>((resolve, reject) => {
      resolveLoad = resolve;
      rejectLoad = reject;
    });
    const onAbortLoad = () => rejectLoad?.(new Error('已中断：运动模糊页面加载已取消'));
    opts.signal?.addEventListener('abort', onAbortLoad, { once: true });
    const loadTimer = setTimeout(() => rejectLoad?.(new Error('运动模糊页面加载超时（15s）')), 15_000);
    const off = transport.onEvent((method, _params, sid) => {
      if ((!sid || sid === sessionId) && method === 'Page.loadEventFired') resolveLoad?.();
    });

    try {
      opts.signal?.throwIfAborted();
      await transport.send('Page.enable', {}, sessionId);
      await transport.send('Runtime.enable', {}, sessionId);
      await transport.send(
        'Emulation.setDeviceMetricsOverride',
        {
          width: opts.widthPx,
          height: opts.heightPx,
          deviceScaleFactor: 1,
          mobile: false,
        },
        sessionId,
      );
      if (captureMode !== 'cdp') {
        await transport.send('Page.addScriptToEvaluateOnNewDocument', { source: WebglInitHookScript }, sessionId);
      }
      await transport.send('Page.navigate', { url: `${server.baseUrl}/index.html` }, sessionId);
      await loadPromise;
      clearTimeout(loadTimer);
      opts.signal?.removeEventListener('abort', onAbortLoad);

      // Host-side deadline around buildWaitReadyScript so a hung main thread cannot stall cleanup or lease release.
      let readyTimer: ReturnType<typeof setTimeout> | null = null;
      const readyTimeout = new Promise<never>((_, reject) => {
        readyTimer = setTimeout(() => {
          void transport?.close().catch(() => {});
          reject(new Error('运动模糊等待合成就绪超时（20s）'));
        }, 20_000);
      });
      const readyRes = await Promise.race([
        transport.send(
          'Runtime.evaluate',
          { expression: buildWaitReadyScript(15_000), awaitPromise: true, returnByValue: true },
          sessionId,
        ),
        readyTimeout,
      ]).finally(() => {
        if (readyTimer) clearTimeout(readyTimer);
      });
      opts.signal?.throwIfAborted();
      assertEvalOk(readyRes, '等待合成就绪失败');
      const readyVal = (readyRes as { result?: { value?: { ok?: boolean; timedOut?: boolean; reason?: string } } })
        .result?.value;
      if (readyVal?.timedOut) {
        throw new Error(readyVal.reason || '合成初始化等待超时');
      }

      webglSource = await tryAttachWebglFrameSource(
        transport,
        sessionId,
        server.baseUrl,
        opts.widthPx,
        opts.heightPx,
        captureMode,
      );
      const source: FrameCaptureSource = {
        captureAt: async (atSeconds: number, frameValue: number): Promise<Uint8Array> => {
          if (webglSource) return webglSource.captureAt(atSeconds);
          const seekRes = await transport!.send(
            'Runtime.evaluate',
            {
              expression: buildDeterministicSeekScript(atSeconds, frameValue),
              awaitPromise: true,
              returnByValue: true,
            },
            sessionId,
          );
          assertEvalOk(seekRes, `运动模糊 seek 失败（t=${atSeconds.toFixed(4)}s）`);
          const shot = await transport!.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, sessionId);
          if (typeof shot.data !== 'string' || shot.data.length === 0) {
            throw new Error(`运动模糊捕获失败：t=${atSeconds.toFixed(4)}s 截图为空`);
          }
          const decoded = mediaprobe.decodePngRgb(Buffer.from(shot.data, 'base64'));
          if (decoded.width === opts.widthPx && decoded.height === opts.heightPx) {
            return decoded.rgb;
          }
          return mediaprobe.resizeRgb(decoded, opts.widthPx, opts.heightPx).rgb;
        },
      };

      let stats: MotionBlurRenderStats | null = null;
      await mediaprobe.encodeRawRgbVideoFromPipe(opts.toolchain, {
        dest: opts.dest,
        widthPx: opts.widthPx,
        heightPx: opts.heightPx,
        fps: opts.fps,
        totalFrames: opts.totalFrames,
        crf: opts.crf,
        preset: opts.preset,
        signal: opts.signal,
        writeFrames: async (writeRgb, pipeSignal) => {
          stats = await streamMotionBlurFrames({
            widthPx: opts.widthPx,
            heightPx: opts.heightPx,
            fps: opts.fps,
            totalFrames: opts.totalFrames,
            config,
            source,
            writeRgb,
            signal: pipeSignal,
          });
        },
      });
      await transport.send('Target.closeTarget', { targetId }).catch(() => {});
      return stats!;
    } finally {
      clearTimeout(loadTimer);
      opts.signal?.removeEventListener('abort', onAbortLoad);
      off();
    }
  } finally {
    if (onAbortClose) opts.signal?.removeEventListener('abort', onAbortClose);
    if (webglSource) await webglSource.close().catch(() => {});
    if (transport) await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}
