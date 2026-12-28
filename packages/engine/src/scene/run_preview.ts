/**
 * 镜头半分辨率 ultrafast 快速预览渲染（--preview）。
 *
 * 输出到专属路径 `.onset/preview/<stem>.preview.mp4`，绝不覆盖正式高清产物 `s.output`
 * 与 `.onset-render.json` 缓存，供导演在全高清最终渲染前快速核验动态节奏。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from '../config';
import { lookPath } from '../envutil';
import { goRound } from '../gofmt';
import * as hyperframes from '../hyperframes';
import * as mediaprobe from '../mediaprobe';
import { ExitError, start } from '../procgroup';
import { buildWaitReadyScript, launchCDPBrowser, QAProbeUnavailableError, startSceneStaticServer } from '../sceneqa';
import { acquireSceneLease } from './lease';
import { buildChildEnv, buildHyperFramesEnv, sandboxReadDirs, TerminateGrace } from './run_encode';
import type { Writer } from './run_verify';
import { sandboxAvailable, sandboxed, sandboxProfile } from './sandbox';
import { contained, findProjectRoot, type Scene, sceneCanvas } from './scene';
import {
  type CaptureMode,
  captureSceneKeyframeSheet,
  captureSceneVideoViaWebgl,
  WebglCaptureUnavailableError,
} from './webgl_capture';

export interface EncodeScenePreviewOptions {
  captureMode?: CaptureMode;
  keyframes?: number[];
  sheet?: string;
}

export interface EncodeScenePreviewResult {
  output: string;
  relativeOutput: string;
  preview: true;
  widthPx: number;
  heightPx: number;
  fps: number;
  frames: number;
  preset: typeof mediaprobe.PreviewX264Preset;
  method: 'webgl-blob' | 'cdp-half-res' | 'hyperframes-draft';
  sheet?: string;
}

/** 镜头专属半分辨率预览输出路径（始终隔离在 .onset/preview/，绝不覆盖正式产物或缓存）。 */
export function previewOutputPath(s: Pick<Scene, 'directory' | 'output'>): string {
  const base = path.basename(s.output || 'out.mp4');
  const ext = path.extname(base) || '.mp4';
  const stem = ext ? base.slice(0, -ext.length) : base;
  return path.join(s.directory, '.onset', 'preview', `${stem}.preview${ext}`);
}

function buildSeekScript(atSeconds: number): string {
  return `(async () => {
    const t = ${JSON.stringify(atSeconds)};
    if (window.__timelines && typeof window.__timelines === 'object') {
      for (const tl of Object.values(window.__timelines)) {
        if (tl && typeof tl.pause === 'function' && typeof tl.time === 'function') {
          tl.pause();
          tl.time(t);
        }
      }
    }
    const pending = [];
    const ev = new CustomEvent('hf-seek', {
      detail: { time: t, waitUntil: (p) => pending.push(Promise.resolve(p)) },
    });
    window.dispatchEvent(ev);
    if (pending.length > 0) await Promise.all(pending);
    await new Promise((r) => setTimeout(r, 0));
    return true;
  })()`;
}

async function captureHalfResViaCDP(opts: {
  sceneDir: string;
  canvasW: number;
  canvasH: number;
  previewW: number;
  previewH: number;
  fps: number;
  totalFrames: number;
  dest: string;
  env: Record<string, string>;
  toolchain: mediaprobe.Toolchain;
  signal?: AbortSignal;
}): Promise<void> {
  const server = await startSceneStaticServer(opts.sceneDir);
  let transport: Awaited<ReturnType<typeof launchCDPBrowser>> | null = null;
  try {
    transport = await launchCDPBrowser(opts.env, opts.canvasW, opts.canvasH, undefined, opts.signal);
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
    const onAbortLoad = () => rejectLoad?.(new Error('已中断：预览页面加载已取消'));
    opts.signal?.addEventListener('abort', onAbortLoad, { once: true });
    const loadTimer = setTimeout(() => rejectLoad?.(new Error('预览页面加载超时（15s）')), 15_000);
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
          width: opts.canvasW,
          height: opts.canvasH,
          deviceScaleFactor: opts.previewW / Math.max(1, opts.canvasW),
          mobile: false,
        },
        sessionId,
      );
      await transport.send('Page.navigate', { url: `${server.baseUrl}/index.html` }, sessionId);
      await loadPromise;
      clearTimeout(loadTimer);
      opts.signal?.removeEventListener('abort', onAbortLoad);
      await transport.send(
        'Runtime.evaluate',
        { expression: buildWaitReadyScript(15_000), awaitPromise: true, returnByValue: true },
        sessionId,
      );

      await mediaprobe.encodePreviewVideoFromPngPipe(opts.toolchain, {
        dest: opts.dest,
        widthPx: opts.previewW,
        heightPx: opts.previewH,
        fps: opts.fps,
        totalFrames: opts.totalFrames,
        signal: opts.signal,
        writeFrames: async (writePng, pipeSignal) => {
          for (let frame = 0; frame < opts.totalFrames; frame++) {
            pipeSignal.throwIfAborted();
            await transport!.send(
              'Runtime.evaluate',
              { expression: buildSeekScript(frame / opts.fps), awaitPromise: true, returnByValue: true },
              sessionId,
            );
            const shot = await transport!.send(
              'Page.captureScreenshot',
              { format: 'png', fromSurface: true },
              sessionId,
            );
            if (typeof shot.data !== 'string' || shot.data.length === 0) {
              throw new Error(`预览帧 ${frame} 截图返回为空`);
            }
            await writePng(Buffer.from(shot.data, 'base64'));
          }
        },
      });
      await transport.send('Target.closeTarget', { targetId }).catch(() => {});
    } finally {
      clearTimeout(loadTimer);
      opts.signal?.removeEventListener('abort', onAbortLoad);
      off();
    }
  } finally {
    if (transport) await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

async function captureHalfResViaHyperFramesDraft(opts: {
  s: Scene;
  cfg: Config;
  unsafe: boolean;
  baseEnv: Record<string, string>;
  previewW: number;
  previewH: number;
  fps: number;
  dest: string;
  toolchain: mediaprobe.Toolchain;
  signal?: AbortSignal;
}): Promise<void> {
  const { s, cfg, unsafe, baseEnv, previewW, previewH, fps, dest, toolchain, signal } = opts;
  const cliEnv = buildHyperFramesEnv(cfg, baseEnv);
  const cli = hyperframes.requireCLI(cliEnv);
  const browser = hyperframes.requireBrowser(cliEnv);
  const childEnv = buildChildEnv(s, cfg, unsafe, baseEnv);
  const renderEnv: Record<string, string> = { ...childEnv, [hyperframes.BrowserEnv]: browser };
  for (const key of [
    hyperframes.HyperFramesBrowserEnv,
    hyperframes.BrowserHookEnv,
    hyperframes.BrowserAppArgEnv,
    hyperframes.CLIDirEnv,
  ]) {
    if (cliEnv[key]) renderEnv[key] = cliEnv[key]!;
  }
  const stage = fs.mkdtempSync(path.join(s.directory, '.onset-preview-stage-'));
  try {
    const rawOutRel = path.relative(s.directory, path.join(stage, 'draft.mp4'));
    const args = [
      'render',
      '--quality',
      'draft',
      '--output',
      rawOutRel,
      ...(s.renderWorkers > 0 ? ['--workers', String(s.renderWorkers)] : []),
    ];
    const spec = hyperframes.cliCommandFor(cli, renderEnv, args);
    let argv = [spec.file, ...spec.args];
    argv[0] = lookPath(argv[0], baseEnv.PATH ?? '');
    const projectRoot = findProjectRoot(s.directory);
    if (!unsafe && projectRoot !== '' && sandboxAvailable()) {
      const profile = sandboxProfile({
        sceneDir: s.directory,
        projectRoot,
        env: { ...baseEnv, ...renderEnv },
        toolStateDirs: [],
        readDirs: sandboxReadDirs(argv[0], childEnv, cliEnv),
      });
      argv = sandboxed(argv, profile);
    }
    const started = await start(
      argv[0],
      argv.slice(1),
      { cwd: s.directory, env: spec.env, stdio: ['ignore', 'pipe', 'pipe'], signal },
      TerminateGrace,
    );
    let tail = '';
    started.child.stderr?.setEncoding('utf8');
    started.child.stderr?.on('data', (chunk: string) => {
      tail = (tail + chunk).slice(-4000);
    });
    try {
      await started.wait();
    } catch (e) {
      if (signal?.aborted) throw new Error('已中断：预览渲染进程组已终止');
      const reason = e instanceof ExitError ? `HyperFrames 预览渲染退出码 ${e.code}` : (e as Error).message;
      throw new Error(tail.trim() ? `${reason}\n${tail.trim()}` : reason, { cause: e });
    }
    await mediaprobe.transcodeHalfResPreview(toolchain, path.join(stage, 'draft.mp4'), dest, {
      widthPx: previewW,
      heightPx: previewH,
      fps,
      signal,
    });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/**
 * 执行半分辨率 ultrafast 快速预览渲染。
 * 绝不覆盖正式产物 `s.output`，也不修改 `.onset-render.json` 生产缓存。
 */
export async function encodeScenePreview(
  s: Scene,
  cfg: Config,
  unsafe: boolean,
  baseEnv: Record<string, string>,
  userOutput: Writer,
  signal?: AbortSignal,
  skipLease = false,
  options?: EncodeScenePreviewOptions,
): Promise<EncodeScenePreviewResult> {
  const release = skipLease ? () => {} : acquireSceneLease(s.directory, s.id);
  try {
    signal?.throwIfAborted();
    const html = contained(s.directory, 'index.html', '合成入口');
    if (!fs.existsSync(html)) throw new Error('快速预览模式（--preview）需要镜头目录已有 index.html 合成');
    const canvas = sceneCanvas(s);
    const dims = mediaprobe.computePreviewDimensions(canvas.widthPx, canvas.heightPx);
    const totalFrames = Math.max(1, goRound(s.duration_seconds * canvas.fps));
    const dest = previewOutputPath(s);
    const relativeOutput = path.relative(s.directory, dest).split(path.sep).join('/');
    contained(s.directory, relativeOutput, '预览输出路径');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const toolchain = mediaprobe.newToolchain(baseEnv);
    const cliEnv = buildHyperFramesEnv(cfg, baseEnv);
    const captureMode: CaptureMode = options?.captureMode ?? 'auto';
    if (options?.keyframes && options.keyframes.length > 0) {
      const sheetPath = options.sheet || path.join(s.directory, '.onset', 'preview', 'keyframes-sheet.jpg');
      const sheet = await captureSceneKeyframeSheet({
        sceneDir: s.directory,
        widthPx: dims.widthPx,
        heightPx: dims.heightPx,
        fps: canvas.fps,
        keyframes: options.keyframes,
        sheetPath,
        env: cliEnv,
        toolchain,
        captureMode,
        signal,
      });
      userOutput.write(`[${s.id}] 关键帧联系表预览已完成（${sheet.tiles} 帧，${sheet.method}）：${sheet.sheetPath}\n`);
      return {
        output: sheet.sheetPath,
        relativeOutput: path.relative(s.directory, sheet.sheetPath).split(path.sep).join('/'),
        preview: true,
        widthPx: dims.widthPx,
        heightPx: dims.heightPx,
        fps: canvas.fps,
        frames: sheet.tiles,
        preset: mediaprobe.PreviewX264Preset,
        method: sheet.method,
        sheet: sheet.sheetPath,
      };
    }
    userOutput.write(
      `[${s.id}] 正在快速预览渲染（${dims.widthPx}×${dims.heightPx} @ ${canvas.fps}fps，${mediaprobe.PreviewX264Preset}，${totalFrames} 帧）…\n`,
    );
    let method: 'webgl-blob' | 'cdp-half-res' | 'hyperframes-draft' =
      captureMode === 'cdp' ? 'cdp-half-res' : 'webgl-blob';
    if (captureMode !== 'cdp') {
      try {
        await captureSceneVideoViaWebgl({
          sceneDir: s.directory,
          widthPx: dims.widthPx,
          heightPx: dims.heightPx,
          fps: canvas.fps,
          totalFrames,
          dest,
          env: cliEnv,
          toolchain,
          captureMode,
          preset: mediaprobe.PreviewX264Preset,
          crf: mediaprobe.DefaultPreviewCRF,
          signal,
        });
      } catch (err) {
        if (captureMode === 'webgl') throw err;
        if (err instanceof WebglCaptureUnavailableError) method = 'cdp-half-res';
        else if (err instanceof QAProbeUnavailableError) method = 'hyperframes-draft';
        else throw err;
      }
    }
    if (method === 'cdp-half-res') {
      try {
        await captureHalfResViaCDP({
          sceneDir: s.directory,
          canvasW: canvas.widthPx,
          canvasH: canvas.heightPx,
          previewW: dims.widthPx,
          previewH: dims.heightPx,
          fps: canvas.fps,
          totalFrames,
          dest,
          env: cliEnv,
          toolchain,
          signal,
        });
      } catch (err) {
        if (!(err instanceof QAProbeUnavailableError)) throw err;
        method = 'hyperframes-draft';
      }
    }
    if (method === 'hyperframes-draft') {
      await captureHalfResViaHyperFramesDraft({
        s,
        cfg,
        unsafe,
        baseEnv,
        previewW: dims.widthPx,
        previewH: dims.heightPx,
        fps: canvas.fps,
        dest,
        toolchain,
        signal,
      });
    }

    const media = toolchain.probe(dest);
    if (!media.video || media.video.width_px !== dims.widthPx || media.video.height_px !== dims.heightPx) {
      throw new Error(
        `预览产物分辨率异常：期望 ${dims.widthPx}×${dims.heightPx}，实测 ${media.video?.width_px ?? 0}×${media.video?.height_px ?? 0}`,
      );
    }
    userOutput.write(`[${s.id}] 半分辨率预览已完成（不影响正式高清产物）：${relativeOutput}\n`);
    return {
      output: dest,
      relativeOutput,
      preview: true,
      widthPx: dims.widthPx,
      heightPx: dims.heightPx,
      fps: canvas.fps,
      frames: totalFrames,
      preset: mediaprobe.PreviewX264Preset,
      method,
    };
  } finally {
    release();
  }
}
