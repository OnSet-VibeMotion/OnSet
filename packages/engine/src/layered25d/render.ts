/**
 * 离线 2.5D 分层视差 HTML 场景生成器与无头 Chromium + FFmpeg 帧步进视频导出器。
 * 兼容 OnSet 的 window.ONSET_SCENE / window.__timelines / hf-seek 确定性时间协议。
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetsBase } from '../assets';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { marshalIndent } from '../gojson';
import {
  computePreviewDimensions,
  encodeBumperVideoFromPngPipe,
  encodePreviewVideoFromPngPipe,
  newToolchain,
} from '../mediaprobe';
import { launchCDPBrowser, startSceneStaticServer } from '../sceneqa';
import type { RenderLayeredOptions, RenderLayeredResult, Scene25DConfig } from './types';

function evenDimension(v: number): number {
  const n = Math.max(2, Math.round(v));
  return n % 2 === 0 ? n : n - 1;
}

/** 读取并校验 <outDir>/scene-25d.json。 */
export function loadScene25DConfig(outDir: string): Scene25DConfig {
  const cfgPath = path.join(path.resolve(outDir), 'scene-25d.json');
  if (!fs.existsSync(cfgPath)) {
    throw new Error(`找不到 2.5D 场景配置：${cfgPath}（请先运行 onset layer align）`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch (err) {
    throw new Error(`scene-25d.json 不是合法 JSON：${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
  const obj = parsed as Partial<Scene25DConfig>;
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.layers) || obj.layers.length === 0) {
    throw new Error('scene-25d.json 缺少有效的 layers 数组');
  }
  return obj as Scene25DConfig;
}

/** 将离线 layered-25d 运行时模块复制到 <outDir>/vendor/showcase-fx/，确保 scene.html 100% 自包含离线运行。 */
export function stageLayeredRuntime(outDir: string): void {
  const srcDir = path.join(assetsBase(), 'assets', 'runtime', 'showcase-fx');
  const dstDir = path.join(path.resolve(outDir), 'vendor', 'showcase-fx');
  fs.mkdirSync(dstDir, { recursive: true });
  for (const file of ['common.js', 'layered-25d.js']) {
    const src = path.join(srcDir, file);
    if (!fs.existsSync(src)) {
      throw new Error(`缺少内置 2.5D 渲染运行时文件：${src}`);
    }
    atomicWrite(path.join(dstDir, file), fs.readFileSync(src));
  }
}

/** 生成 100% 离线确定性的 <outDir>/scene.html（支持 window.__timelines 与 hf-seek 任意帧步进）。 */
export function buildLayeredSceneHtml(
  spec: Scene25DConfig,
  opts: { mode: 'loop' | 'oneshot'; durationSec: number; fps: number; width: number; height: number },
): string {
  const configPayload = {
    mode: opts.mode,
    durationSec: opts.durationSec,
    fps: opts.fps,
    width: opts.width,
    height: opts.height,
    depthMap: spec.depth_map ?? null,
    camera: {
      focusDepth: spec.camera.focus_depth,
      focusDepthEnd: spec.camera.focus_depth_end,
      pushScale: spec.camera.push_scale,
      panX: spec.camera.pan_x,
      panY: spec.camera.pan_y,
      orbitX: spec.camera.orbit_x,
      orbitY: spec.camera.orbit_y,
      depthDisplace: spec.camera.depth_displace,
      dofStrength: spec.camera.dof_strength,
      vignette: spec.camera.vignette,
      motes: spec.camera.motes,
      seed: spec.camera.seed,
    },
    layers: spec.layers.map((l) => ({
      name: l.name,
      kind: l.kind,
      src: `./${l.src.replace(/^\/+/, '')}`,
      width: l.width,
      height: l.height,
      depth: l.depth,
      parallax: l.parallax,
      sway: l.sway,
      drift: l.drift,
    })),
  };

  const onsetScene = {
    id: 'layered-25d',
    duration_seconds: opts.durationSec,
    fps: opts.fps,
    width_px: opts.width,
    height_px: opts.height,
    canvas: { width_px: opts.width, height_px: opts.height, fps: opts.fps },
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=${opts.width},height=${opts.height},initial-scale=1" />
<title>OnSet Layered 2.5D Scene</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #0d1016; }
  #composition { position: relative; width: ${opts.width}px; height: ${opts.height}px; overflow: hidden; }
  #layered-stage { position: absolute; inset: 0; width: 100%; height: 100%; }
</style>
</head>
<body>
<div id="composition" data-composition-id="layered-25d" data-start="0" data-duration="${opts.durationSec}" data-width="${opts.width}" data-height="${opts.height}">
  <div id="layered-stage"></div>
</div>
<script>
  window.ONSET_SCENE = ${marshalIndent(onsetScene, '  ', true)};
  window.__LAYERED_25D_CONFIG = ${marshalIndent(configPayload, '  ', true)};
  window.__layered25dReady = false;
  window.__layered25dError = null;
</script>
<script type="module">
  import { createLayered25D } from './vendor/showcase-fx/layered-25d.js';

  const cfg = window.__LAYERED_25D_CONFIG;
  const stage = document.getElementById('layered-stage');

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(() => resolve(img), () => resolve(img));
        } else {
          resolve(img);
        }
      };
      img.onerror = () => reject(new Error('Failed to load layer image: ' + url));
      img.src = url;
    });
  }

  async function boot() {
    const loadedLayers = [];
    for (const layer of cfg.layers) {
      const image = await loadImage(layer.src);
      loadedLayers.push({ ...layer, image });
    }
    const depthImage = cfg.depthMap ? await loadImage('./' + cfg.depthMap.replace(/^\\/+/, '')) : null;

    const fx = createLayered25D(stage, {
      width: cfg.width,
      height: cfg.height,
      fps: cfg.fps,
      mode: cfg.mode,
      duration: cfg.durationSec,
      layers: loadedLayers,
      depthMap: depthImage,
      camera: cfg.camera,
    });

    let currentTime = 0;
    const seekTo = (t) => {
      currentTime = typeof t === 'number' && Number.isFinite(t) ? Math.max(0, t) : 0;
      fx.render(currentTime);
    };
    seekTo(0);

    const timeline = {
      pause() { return timeline; },
      time(t) {
        if (typeof t === 'number') {
          seekTo(t);
          return timeline;
        }
        return currentTime;
      },
      duration() { return cfg.durationSec; },
    };
    window.__timelines = { 'layered-25d': timeline };
    window.__layered25dInstance = fx;
    window.addEventListener('hf-seek', (ev) => {
      const detail = ev && ev.detail ? ev.detail : {};
      seekTo(typeof detail.time === 'number' ? detail.time : 0);
    });
    window.__layered25dReady = true;
  }

  boot().catch((err) => {
    window.__layered25dError = String(err && err.message ? err.message : err);
  });
</script>
</body>
</html>
`;
}

function buildWaitLayeredReadyScript(timeoutMs: number): string {
  return `(async () => {
    const deadline = Date.now() + ${Math.max(1000, Math.trunc(timeoutMs))};
    while (Date.now() < deadline) {
      if (window.__layered25dError) throw new Error(window.__layered25dError);
      if (window.__layered25dReady === true) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('等待 layered-25d 场景资源解码超时');
  })()`;
}

function buildLayeredSeekScript(atSeconds: number): string {
  return `(async () => {
    const t = ${JSON.stringify(atSeconds)};
    const ev = new CustomEvent('hf-seek', { detail: { time: t } });
    window.dispatchEvent(ev);
    await new Promise((r) => setTimeout(r, 0));
    return true;
  })()`;
}

/**
 * 构建 scene.html 并通过无头 Chromium（CDP）+ FFmpeg 管道逐帧渲染 2.5D 视差 MP4。
 */
export async function renderLayeredScene(
  outDir: string,
  opts: RenderLayeredOptions = {},
): Promise<RenderLayeredResult> {
  const absOut = path.resolve(outDir);
  const spec = loadScene25DConfig(absOut);
  const mode: 'loop' | 'oneshot' = opts.mode ?? spec.mode ?? 'oneshot';
  const durationSec = opts.durationSec && opts.durationSec > 0 ? opts.durationSec : spec.duration_sec;
  const fps = opts.fps && opts.fps > 0 ? Math.round(opts.fps) : Math.round(spec.fps);
  const preview = Boolean(opts.preview);

  const canvasW = evenDimension(spec.width);
  const canvasH = evenDimension(spec.height);
  const previewDims = computePreviewDimensions(canvasW, canvasH);
  const outW = preview ? previewDims.widthPx : canvasW;
  const outH = preview ? previewDims.heightPx : canvasH;
  const totalFrames = Math.max(1, goRound(durationSec * fps));

  stageLayeredRuntime(absOut);
  const sceneHtmlPath = path.join(absOut, 'scene.html');
  atomicWrite(sceneHtmlPath, buildLayeredSceneHtml(spec, { mode, durationSec, fps, width: canvasW, height: canvasH }));

  const defaultOutFile = preview
    ? path.join(absOut, 'out', 'layered-25d.preview.mp4')
    : path.join(absOut, 'out', 'layered-25d.mp4');
  const outputPath = path.resolve(opts.outPath ?? defaultOutFile);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  const env = opts.env ?? (process.env as Record<string, string>);
  const toolchain = newToolchain(env);
  const server = await startSceneStaticServer(absOut);
  let transport: Awaited<ReturnType<typeof launchCDPBrowser>> | null = null;

  try {
    transport = await launchCDPBrowser(env, canvasW, canvasH, undefined, opts.signal);
    const { targetId } = (await transport.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await transport.send('Target.attachToTarget', { targetId, flatten: true })) as {
      sessionId: string;
    };
    let resolveLoad: (() => void) | null = null;
    const loadPromise = new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });
    const off = transport.onEvent((method, _params, sid) => {
      if ((!sid || sid === sessionId) && method === 'Page.loadEventFired') resolveLoad?.();
    });

    try {
      await transport.send('Page.enable', {}, sessionId);
      await transport.send('Runtime.enable', {}, sessionId);
      await transport.send(
        'Emulation.setDeviceMetricsOverride',
        {
          width: canvasW,
          height: canvasH,
          deviceScaleFactor: preview ? outW / Math.max(1, canvasW) : 1,
          mobile: false,
        },
        sessionId,
      );
      const navRes = (await transport.send('Page.navigate', { url: `${server.baseUrl}/scene.html` }, sessionId)) as {
        errorText?: string;
      };
      if (typeof navRes?.errorText === 'string' && navRes.errorText !== '') {
        throw new Error(`layered-25d 页面导航失败：${navRes.errorText}`);
      }
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          opts.signal?.removeEventListener('abort', onAbort);
          fn();
        };
        const onAbort = () => finish(() => reject(opts.signal?.reason ?? new Error('layered-25d 页面加载已取消')));
        const timer = setTimeout(() => finish(() => reject(new Error('layered-25d 页面加载超时（20s）'))), 20_000);
        if (opts.signal?.aborted) {
          onAbort();
          return;
        }
        opts.signal?.addEventListener('abort', onAbort, { once: true });
        loadPromise.then(
          () => finish(resolve),
          (err) => finish(() => reject(err)),
        );
      });

      const readyEval = (await transport.send(
        'Runtime.evaluate',
        { expression: buildWaitLayeredReadyScript(20_000), awaitPromise: true, returnByValue: true },
        sessionId,
      )) as { exceptionDetails?: { text?: string; exception?: { description?: string } } };
      if (readyEval.exceptionDetails) {
        const msg =
          readyEval.exceptionDetails.exception?.description || readyEval.exceptionDetails.text || '场景初始化失败';
        throw new Error(`layered-25d 场景初始化失败：${msg}`);
      }

      const captureFrames = async (writePng: (png: Buffer) => Promise<void>, pipeSignal: AbortSignal) => {
        for (let frame = 0; frame < totalFrames; frame++) {
          pipeSignal.throwIfAborted();
          await transport!.send(
            'Runtime.evaluate',
            { expression: buildLayeredSeekScript(frame / fps), awaitPromise: true, returnByValue: true },
            sessionId,
          );
          const shot = await transport!.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, sessionId);
          if (typeof shot.data !== 'string' || shot.data.length === 0) {
            throw new Error(`第 ${frame} 帧截图返回为空`);
          }
          await writePng(Buffer.from(shot.data, 'base64'));
        }
      };

      if (preview) {
        await encodePreviewVideoFromPngPipe(toolchain, {
          dest: outputPath,
          widthPx: outW,
          heightPx: outH,
          fps,
          totalFrames,
          signal: opts.signal,
          writeFrames: captureFrames,
        });
      } else {
        await encodeBumperVideoFromPngPipe(toolchain, {
          dest: outputPath,
          fps,
          totalFrames,
          signal: opts.signal,
          writeFrames: captureFrames,
        });
      }

      await transport.send('Target.closeTarget', { targetId }).catch(() => {});
    } finally {
      off();
    }
  } finally {
    if (transport) await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }

  const probed = toolchain.probe(outputPath);
  if (!probed.video || probed.video.width_px <= 0 || probed.video.height_px <= 0) {
    throw new Error(`导出的 2.5D 视频缺少有效视频流：${outputPath}`);
  }

  return {
    outDir: absOut,
    sceneHtmlPath,
    outputPath,
    mode,
    preview,
    width: probed.video.width_px,
    height: probed.video.height_px,
    fps,
    frames: totalFrames,
    durationSec,
  };
}
