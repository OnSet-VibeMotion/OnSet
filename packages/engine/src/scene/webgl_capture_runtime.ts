/**
 * Runtime helpers, cross-platform GPU/ANGLE/GC flag builder, loopback Blob receiver,
 * and browser-side WebGL dual-buffer capture scripts.
 *
 * Inspired by NVIDIA NVlabs/nanolize (nano-code2video/skill/assets/capture.cjs), Apache-2.0.
 * Keeps extra browser GPU/ANGLE/GC flags here so `sceneqa/cdp_client.ts` stays untouched (400-line cap).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';

export const CaptureModes = ['auto', 'webgl', 'cdp'] as const;
export type CaptureMode = (typeof CaptureModes)[number];

/** Raised when a scene cannot use WebGL `gl.readPixels` fast-capture (e.g. DOM overlay or no WebGL context). */
export class WebglCaptureUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebglCaptureUnavailableError';
  }
}

/** Validate and normalize a capture mode string (`auto | webgl | cdp`). */
export function parseCaptureMode(raw: string): CaptureMode {
  const value = raw.trim().toLowerCase();
  if (value === '' || value === 'auto') return 'auto';
  if (value === 'webgl' || value === 'cdp') return value;
  throw new Error(`无效的 capture 模式：${raw}（可选：auto | webgl | cdp）`);
}

/**
 * Cross-platform safe GPU/ANGLE + `--js-flags=--expose-gc` browser flags.
 * macOS selects Metal/ANGLE, Windows selects D3D11/ANGLE, Linux selects Vulkan/ANGLE when DRI exists.
 * NEVER hardcodes Vulkan on macOS or Windows.
 */
export function webglBrowserExtraArgs(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const args = ['--js-flags=--expose-gc', '--ignore-gpu-blocklist', '--disable-gpu-watchdog'];
  const override = (env.ONSET_WEBGL_ANGLE ?? '').trim().toLowerCase();
  if (override && ['metal', 'd3d11', 'vulkan', 'gl', 'swiftshader'].includes(override)) {
    args.push('--use-gl=angle', `--use-angle=${override}`);
    if (override === 'vulkan') args.push('--enable-features=Vulkan');
    return args;
  }
  if (platform === 'darwin') {
    args.push('--use-gl=angle', '--use-angle=metal');
  } else if (platform === 'win32') {
    args.push('--use-gl=angle', '--use-angle=d3d11');
  } else {
    const hasDri = env.ONSET_WEBGL_SOFTWARE !== '1' && fs.existsSync('/dev/dri');
    if (hasDri) args.push('--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan');
    else args.push('--use-gl=angle');
  }
  return args;
}

/** Compose WebGL GPU/ANGLE/GC flags with an optional outer launch wrapper (e.g. macOS Seatbelt sandbox). */
export function composeWebglBrowserWrapper(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  outerWrap?: (argv: string[]) => string[],
): (argv: string[]) => string[] {
  const extras = webglBrowserExtraArgs(platform, env);
  return (argv: string[]) => {
    const existing = new Set(argv);
    const merged = [...argv, ...extras.filter((flag) => !existing.has(flag))];
    return outerWrap ? outerWrap(merged) : merged;
  };
}

/** Convert a bottom-up WebGL RGBA buffer (`w*h*4`) into a top-down RGB24 buffer (`w*h*3`). */
export function rgbaBottomUpToRgbTopDown(
  rgba: Uint8Array,
  width: number,
  height: number,
  out?: Uint8Array,
): Uint8Array {
  const expected = width * height * 4;
  if (rgba.length !== expected) {
    throw new Error(`RGBA 帧字节长度不匹配：期望 ${expected}，实测 ${rgba.length}`);
  }
  const dst = out ?? new Uint8Array(width * height * 3);
  if (dst.length !== width * height * 3) {
    throw new Error(`RGB24 输出缓冲长度不匹配：期望 ${width * height * 3}，实测 ${dst.length}`);
  }
  const srcStride = width * 4;
  const dstStride = width * 3;
  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * srcStride;
    const dstRow = y * dstStride;
    for (let x = 0; x < width; x++) {
      const si = srcRow + x * 4;
      const di = dstRow + x * 3;
      dst[di] = rgba[si]!;
      dst[di + 1] = rgba[si + 1]!;
      dst[di + 2] = rgba[si + 2]!;
    }
  }
  return dst;
}

export interface WebglFrameReceiver {
  readonly url: string;
  readonly receivedFrames: number;
  readonly firstError: Error | null;
  close(): Promise<void>;
}

/**
 * Localhost-only loopback HTTP receiver with random token path, strict exact byte-count checking,
 * restricted CORS origin, and serialized backpressure into `onFrame`.
 */
export async function startWebglFrameReceiver(opts: {
  expectedBytes: number;
  allowedOrigin: string;
  onFrame: (rgba: Buffer, frameIndex: number) => Promise<void> | void;
}): Promise<WebglFrameReceiver> {
  if (!Number.isSafeInteger(opts.expectedBytes) || opts.expectedBytes < 4) {
    throw new Error(`无效的 expectedBytes：${opts.expectedBytes}`);
  }
  const route = `/f/${crypto.randomBytes(16).toString('hex')}`;
  let received = 0;
  let firstError: Error | null = null;
  let chain: Promise<void> = Promise.resolve();

  const server = http.createServer((req, res) => {
    const setCors = () => {
      res.setHeader('Access-Control-Allow-Origin', opts.allowedOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Vary', 'Origin');
    };
    if (req.url !== route) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === 'OPTIONS') {
      setCors();
      res.writeHead(204).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    setCors();
    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > opts.expectedBytes) {
        aborted = true;
        if (!firstError) {
          firstError = new Error(`WebGL 帧字节数超限：期望 ${opts.expectedBytes}，已收 >${opts.expectedBytes}`);
        }
        res.statusCode = 400;
        res.end('frame too large');
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      if (total !== opts.expectedBytes) {
        if (!firstError) firstError = new Error(`WebGL 帧字节数不匹配：期望 ${opts.expectedBytes}，实测 ${total}`);
        res.statusCode = 400;
        res.end('bad frame length');
        return;
      }
      const frameIndex = received++;
      const payload = Buffer.concat(chunks, total);
      chain = chain
        .then(() => opts.onFrame(payload, frameIndex))
        .then(
          () => {
            res.statusCode = 200;
            res.end('ok');
          },
          (err) => {
            if (!firstError) firstError = err instanceof Error ? err : new Error(String(err));
            res.statusCode = 500;
            res.end('sink error');
          },
        );
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('WebGL 帧接收服务未能绑定本地端口');
  }
  return {
    url: `http://127.0.0.1:${addr.port}${route}`,
    get receivedFrames() {
      return received;
    },
    get firstError() {
      return firstError;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Injected before scene scripts run: tracks WebGL contexts, preserves drawing buffer, records context loss. */
export const WebglInitHookScript = `(() => {
  const contexts = [];
  window.__onsetWebglContexts = contexts;
  window.__onsetWebglLost = false;
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(type, attrs) {
    const isGl = type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl';
    const nextAttrs = isGl ? { ...(attrs || {}), preserveDrawingBuffer: true } : attrs;
    const ctx = orig.call(this, type, nextAttrs);
    if (isGl && ctx) {
      if (!contexts.some((c) => c.gl === ctx)) contexts.push({ canvas: this, gl: ctx });
      this.addEventListener('webglcontextlost', () => { window.__onsetWebglLost = true; }, { once: true });
    }
    return ctx;
  };
})();`;

export const DetectWebglScript = `(() => {
  const hasInitFilm = typeof window.initFilm === 'function';
  const stage = window.__ONSET_STAGE__;
  const stageGl = stage && (stage.gl || (stage.renderer && typeof stage.renderer.getContext === 'function' ? stage.renderer.getContext() : null));
  const tracked = Array.isArray(window.__onsetWebglContexts) ? window.__onsetWebglContexts : [];
  const hasGl = Boolean(hasInitFilm || stageGl || tracked.length > 0);
  if (!hasGl) return { available: false, reason: '未检测到 WebGL 上下文或 window.initFilm', hasDomOverlay: false };
  let hasDomOverlay = false;
  const body = document.body;
  if (body && !hasInitFilm) {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      const el = node.parentElement;
      if (!el || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
      const cs = getComputedStyle(el);
      if (cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0.05) {
        hasDomOverlay = true;
        break;
      }
    }
  }
  return { available: true, hasInitFilm, hasDomOverlay, lost: Boolean(window.__onsetWebglLost) };
})()`;

/** Deterministic async seek expression honoring GSAP `__timelines`, `__hf.seek`, `__player.seek`, and `hf-seek`. */
export function buildDeterministicSeekExpr(atSeconds: number): string {
  const t = JSON.stringify(atSeconds);
  return `(async () => {
    const t = ${t};
    if (window.__timelines && typeof window.__timelines === 'object') {
      for (const tl of Object.values(window.__timelines)) {
        if (!tl) continue;
        if (typeof tl.pause === 'function') tl.pause(t, false);
        else if (typeof tl.seek === 'function') tl.seek(t, false);
        else if (typeof tl.time === 'function') tl.time(t);
      }
    }
    if (window.__hf && typeof window.__hf.seek === 'function') await window.__hf.seek(t);
    if (window.__player && typeof window.__player.seek === 'function') await window.__player.seek(t);
    const pending = [];
    window.dispatchEvent(new CustomEvent('hf-seek', { detail: { time: t, waitUntil: (p) => { if (p && typeof p.then === 'function') pending.push(p); } } }));
    if (pending.length > 0) await Promise.all(pending);
    await new Promise((r) => setTimeout(r, 0));
    return true;
  })()`;
}

const ResolveGlHelperJS = `
const __onsetResolveGl = async (w, h) => {
  if (typeof window.initFilm === 'function') {
    const film = await window.initFilm(w, h);
    if (!film || !film.gl || typeof film.draw !== 'function') throw new Error('window.initFilm 必须返回 { draw, gl }');
    return { gl: film.gl, draw: async (t) => { await film.draw(t); } };
  }
  const stage = window.__ONSET_STAGE__;
  const gl = (stage && (stage.gl || (stage.renderer && typeof stage.renderer.getContext === 'function' ? stage.renderer.getContext() : null)))
    || ((window.__onsetWebglContexts && window.__onsetWebglContexts[0] && window.__onsetWebglContexts[0].gl) || null);
  if (!gl) throw new Error('未找到可用的 WebGL 上下文');
  const draw = async (t) => {
    if (window.__timelines && typeof window.__timelines === 'object') {
      for (const tl of Object.values(window.__timelines)) {
        if (!tl) continue;
        if (typeof tl.pause === 'function') tl.pause(t, false);
        else if (typeof tl.seek === 'function') tl.seek(t, false);
        else if (typeof tl.time === 'function') tl.time(t);
      }
    }
    if (window.__hf && typeof window.__hf.seek === 'function') await window.__hf.seek(t);
    if (window.__player && typeof window.__player.seek === 'function') await window.__player.seek(t);
    const pending = [];
    window.dispatchEvent(new CustomEvent('hf-seek', { detail: { time: t, waitUntil: (p) => { if (p && typeof p.then === 'function') pending.push(p); } } }));
    if (pending.length > 0) await Promise.all(pending);
    if (stage && stage.renderer && stage.scene && stage.camera && typeof stage.renderer.render === 'function') {
      stage.renderer.render(stage.scene, stage.camera);
    }
  };
  return { gl, draw };
};
`;

export function buildCaptureLoopScript(w: number, h: number, timestamps: readonly number[], postUrl: string): string {
  return `(async () => {
    ${ResolveGlHelperJS}
    const w = ${w}, h = ${h}, frames = ${JSON.stringify(timestamps)}, url = ${JSON.stringify(postUrl)};
    const { gl, draw } = await __onsetResolveGl(w, h);
    const bufs = [new Uint8Array(w * h * 4), new Uint8Array(w * h * 4)];
    let req = Promise.resolve();
    for (let i = 0; i < frames.length; i++) {
      await draw(frames[i]);
      const b = bufs[i & 1];
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
      if (window.__onsetWebglLost || gl.isContextLost()) throw new Error('WebGL context lost at frame ' + i);
      const glErr = gl.getError();
      if (glErr !== 0) throw new Error('WebGL error ' + glErr + ' at frame ' + i);
      await req;
      req = fetch(url, { method: 'POST', body: new Blob([b], { type: 'text/plain' }) }).then((r) => {
        if (!r.ok) throw new Error('WebGL pipe HTTP ' + r.status + ' at frame ' + i);
      });
      if ((i & 15) === 15 && typeof globalThis.gc === 'function') globalThis.gc();
    }
    await req;
    return frames.length;
  })()`;
}

export function buildSingleFrameScript(w: number, h: number, t: number, postUrl: string): string {
  return `(async () => {
    ${ResolveGlHelperJS}
    const state = window.__onsetSingleGl || (window.__onsetSingleGl = { ...(await __onsetResolveGl(${w}, ${h})), buf: new Uint8Array(${w * h * 4}), n: 0 });
    await state.draw(${JSON.stringify(t)});
    state.gl.readPixels(0, 0, ${w}, ${h}, state.gl.RGBA, state.gl.UNSIGNED_BYTE, state.buf);
    if (window.__onsetWebglLost || state.gl.isContextLost()) throw new Error('WebGL context lost');
    const glErr = state.gl.getError();
    if (glErr !== 0) throw new Error('WebGL error ' + glErr);
    const r = await fetch(${JSON.stringify(postUrl)}, { method: 'POST', body: new Blob([state.buf], { type: 'text/plain' }) });
    if (!r.ok) throw new Error('WebGL pipe HTTP ' + r.status);
    if (((++state.n) & 15) === 0 && typeof globalThis.gc === 'function') globalThis.gc();
    return true;
  })()`;
}

export function assertEvalNoException(res: Record<string, unknown>, label: string): void {
  if (!res.exceptionDetails) return;
  const d = res.exceptionDetails as { text?: string; exception?: { description?: string } };
  throw new Error(`${label}：${d.exception?.description ?? d.text ?? 'unknown'}`);
}

export async function assertWebglStageAvailable(
  transport: { send: (m: string, p?: Record<string, unknown>, sid?: string) => Promise<Record<string, unknown>> },
  sessionId: string,
  captureMode: CaptureMode,
): Promise<void> {
  const probe = await transport.send(
    'Runtime.evaluate',
    { expression: DetectWebglScript, returnByValue: true },
    sessionId,
  );
  const info = (
    probe as { result?: { value?: { available?: boolean; reason?: string; hasDomOverlay?: boolean; lost?: boolean } } }
  ).result?.value;
  if (!info?.available || info.lost) {
    throw new WebglCaptureUnavailableError(info?.lost ? 'WebGL 上下文已丢失' : info?.reason || '未检测到 WebGL 舞台');
  }
  if (captureMode === 'auto' && info.hasDomOverlay) {
    throw new WebglCaptureUnavailableError('检测到叠加 DOM 文字层，auto 模式回退至 CDP 截图');
  }
}
