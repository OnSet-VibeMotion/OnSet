/**
 * 离线确定性渲染方案 C 品牌片头 / 片尾 MP4 并写入内容寻址缓存。
 *
 * 复用 OnSet 已有无头浏览器 CDP 启动器（sceneqa.launchCDPBrowser），支持客户端内置 Chromium、
 * chrome-headless-shell 与系统 Chrome/Chromium/Edge 兜底；全链路离线，零网络请求。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { envMap, lookPath } from '../envutil';
import { atomicWrite } from '../fsutil';
import { browserStatus } from '../hyperframes';
import { encodeBumperVideoFromPngPipe, newToolchain, stripBumperAudio, type Toolchain } from '../mediaprobe';
import { launchCDPBrowser } from '../sceneqa';
import { synthesizeBumperAudio } from './audio';
import { bumperCacheDir, bumperCacheKey, bumperCachePath, readBumperCache } from './cache';
import { acquireBumperLock } from './receipt';
import { buildBumperHtml } from './template';
import { buildCustomBumperHtml } from './template_custom';
import { type BumperCacheEntry, type BumperSpec, bumperDurationSeconds, bumperFrameCount } from './types';

export type NormalizedBumperSpec = Omit<BumperSpec, 'audio'> & { audio: boolean };

function fileExists(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** 查找可用于离线渲染的本地浏览器：优先片场已配置/缓存浏览器，其次系统 Chrome/Chromium/Edge。 */
export function resolveBumperBrowser(env: Record<string, string | undefined>): string {
  const status = browserStatus(env);
  if (status.ok && status.where) return status.where;

  const platformCandidates: string[] =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ]
      : process.platform === 'win32'
        ? [
            path.join(env.PROGRAMFILES ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(
              env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)',
              'Google',
              'Chrome',
              'Application',
              'chrome.exe',
            ),
            path.join(env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(env.PROGRAMFILES ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            path.join(
              env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)',
              'Microsoft',
              'Edge',
              'Application',
              'msedge.exe',
            ),
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];

  for (const candidate of platformCandidates) {
    if (candidate && fileExists(candidate)) return candidate;
  }
  const pathVal = env.PATH ?? '';
  for (const bin of ['google-chrome', 'chromium', 'chromium-browser', 'chrome', 'msedge']) {
    const found = lookPath(bin, pathVal);
    if (found) return found;
  }
  return '';
}

export interface EnsureBumperOptions {
  spec: BumperSpec;
  env?: Record<string, string>;
  toolchain?: Toolchain;
  browserPath?: string;
  signal?: AbortSignal;
  /** 测试注入用：绕过真实无头浏览器直接提供逐帧 PNG。 */
  renderFrames?: (
    spec: NormalizedBumperSpec,
    totalFrames: number,
    writePng: (png: Buffer) => Promise<void>,
    signal?: AbortSignal,
  ) => Promise<void>;
}

async function captureFramesViaCDP(
  spec: NormalizedBumperSpec,
  totalFrames: number,
  env: Record<string, string>,
  browserPath: string | undefined,
  signal: AbortSignal | undefined,
  writePng: (png: Buffer) => Promise<void>,
): Promise<void> {
  const browser = browserPath || resolveBumperBrowser(env);
  if (!browser) {
    throw new Error('未找到可用于离线渲染品牌片头/片尾的本地浏览器（请先完成工具准备或安装 Chrome/Chromium）');
  }
  const html = spec.customBrand
    ? buildCustomBumperHtml({
        kind: spec.kind,
        widthPx: spec.widthPx,
        heightPx: spec.heightPx,
        fps: spec.fps,
        brand: spec.customBrand,
      })
    : buildBumperHtml({
        kind: spec.kind,
        widthPx: spec.widthPx,
        heightPx: spec.heightPx,
        fps: spec.fps,
      });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-bumper-html-'));
  const htmlPath = path.join(tmpDir, 'bumper.html');
  atomicWrite(htmlPath, Buffer.from(html, 'utf8'), 0o644);
  const fileUrl = pathToFileURL(htmlPath).href;

  const transport = await launchCDPBrowser(env, spec.widthPx, spec.heightPx, browser, signal);
  const onAbort = () => {
    void transport.close().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const { targetId } = (await transport.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await transport.send('Target.attachToTarget', { targetId, flatten: true })) as {
      sessionId: string;
    };
    await transport.send('Page.enable', {}, sessionId);
    await transport.send('Runtime.enable', {}, sessionId);
    await transport.send(
      'Emulation.setDeviceMetricsOverride',
      { width: spec.widthPx, height: spec.heightPx, deviceScaleFactor: 1, mobile: false },
      sessionId,
    );
    await transport.send('Page.navigate', { url: fileUrl }, sessionId);

    // 轮询等待内联脚本挂载 window.__renderBumperFrame 且离线图像资源解码就绪（纯本地文件通常 < 30ms）
    let readyOk = false;
    for (let attempt = 0; attempt < 300; attempt++) {
      signal?.throwIfAborted();
      const ready = (await transport.send(
        'Runtime.evaluate',
        {
          expression:
            'JSON.stringify({ fn: typeof window.__renderBumperFrame === "function", ready: window.__bumperReady !== false, err: window.__bumperError || "" })',
          returnByValue: true,
        },
        sessionId,
      )) as { result?: { value?: unknown } };
      if (typeof ready.result?.value === 'string') {
        const parsed = JSON.parse(ready.result.value) as { fn: boolean; ready: boolean; err: string };
        if (parsed.err) throw new Error(`自定义品牌标识初始化失败：${parsed.err}`);
        if (parsed.fn && parsed.ready) {
          readyOk = true;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    if (!readyOk) {
      throw new Error('品牌标识渲染模板初始化超时');
    }

    // 自定义品牌标识执行 Final Frame Contract 实时验收（确认落版静止帧非空白且与静态目标一致）。
    if (spec.customBrand) {
      const check = (await transport.send(
        'Runtime.evaluate',
        {
          expression: 'JSON.stringify(window.__verifyBumperContract ? window.__verifyBumperContract() : { ok: true })',
          returnByValue: true,
        },
        sessionId,
      )) as { result?: { value?: unknown }; exceptionDetails?: { text?: string } };
      if (check.exceptionDetails) {
        throw new Error(`自定义品牌终帧契约验收异常：${check.exceptionDetails.text ?? 'unknown error'}`);
      }
      if (typeof check.result?.value === 'string') {
        const report = JSON.parse(check.result.value) as {
          ok: boolean;
          inkCoverage?: number;
          pixelSimilarity?: number;
          reason?: string;
        };
        if (!report.ok) {
          throw new Error(
            `自定义品牌终帧契约未通过（ink=${((report.inkCoverage ?? 0) * 100).toFixed(2)}%, similarity=${((report.pixelSimilarity ?? 0) * 100).toFixed(2)}%${report.reason ? `, reason=${report.reason}` : ''}）`,
          );
        }
      }
    }

    const prefix = 'data:image/png;base64,';
    for (let f = 0; f < totalFrames; f++) {
      signal?.throwIfAborted();
      const res = (await transport.send(
        'Runtime.evaluate',
        { expression: `window.__renderBumperFrame(${f})`, returnByValue: true },
        sessionId,
      )) as { result?: { value?: unknown }; exceptionDetails?: { text?: string } };
      if (res.exceptionDetails) {
        throw new Error(`品牌标识第 ${f} 帧渲染异常：${res.exceptionDetails.text ?? 'unknown error'}`);
      }
      const dataUrl = res.result?.value;
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix)) {
        throw new Error(`品牌标识第 ${f} 帧未返回有效 PNG 数据`);
      }
      await writePng(Buffer.from(dataUrl.slice(prefix.length), 'base64'));
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await transport.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * 确保指定规格（类型、分辨率、帧率、有声/无声）的方案 C 品牌片头/片尾已渲染并缓存在本地。
 * 优先命中内容寻址缓存；未命中时持锁渲染有声主缓存，必要时零重编码派生无声版本。
 */
export async function ensureBrandBumper(opts: EnsureBumperOptions): Promise<BumperCacheEntry> {
  const env = opts.env ?? envMap();
  const normalized: NormalizedBumperSpec = {
    kind: opts.spec.kind,
    widthPx: Math.round(opts.spec.widthPx),
    heightPx: Math.round(opts.spec.heightPx),
    fps: opts.spec.fps,
    audio: opts.spec.audio !== false,
    ...(opts.spec.customBrand ? { customBrand: opts.spec.customBrand } : {}),
  };
  if (normalized.widthPx < 2 || normalized.heightPx < 2) {
    throw new Error(`无效的品牌标识分辨率：${normalized.widthPx}x${normalized.heightPx}`);
  }
  if (!Number.isFinite(normalized.fps) || normalized.fps <= 0) {
    throw new Error(`无效的品牌标识帧率：${normalized.fps}`);
  }

  const cached = readBumperCache(env, normalized);
  if (cached) return cached;

  const cacheDir = bumperCacheDir(env);
  fs.mkdirSync(cacheDir, { recursive: true });
  const avSpec: NormalizedBumperSpec = { ...normalized, audio: true };
  const avKey = bumperCacheKey(avSpec);
  const avPath = bumperCachePath(env, avSpec);
  const targetPath = bumperCachePath(env, normalized);
  const toolchain = opts.toolchain ?? newToolchain(env);

  const unlock = await acquireBumperLock(path.join(cacheDir, `.${avKey.slice(0, 16)}.lock`), opts.signal);
  try {
    const hitAfterLock = readBumperCache(env, normalized);
    if (hitAfterLock) return hitAfterLock;

    const totalFrames = bumperFrameCount(normalized.kind, normalized.fps);
    const avHit = readBumperCache(env, avSpec);
    if (!avHit) {
      const wavDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-bumper-wav-'));
      const wavPath = path.join(wavDir, `${normalized.kind}-${crypto.randomBytes(4).toString('hex')}.wav`);
      try {
        const audio = synthesizeBumperAudio(normalized.kind, normalized.fps);
        atomicWrite(wavPath, audio.wav, 0o644);
        await encodeBumperVideoFromPngPipe(toolchain, {
          dest: avPath,
          fps: normalized.fps,
          totalFrames,
          wavPath,
          signal: opts.signal,
          writeFrames: (writePng, frameSignal) =>
            opts.renderFrames
              ? opts.renderFrames(avSpec, totalFrames, writePng, frameSignal)
              : captureFramesViaCDP(avSpec, totalFrames, env, opts.browserPath, frameSignal, writePng),
        });
      } finally {
        fs.rmSync(wavDir, { recursive: true, force: true });
      }
    }

    if (!normalized.audio) {
      await stripBumperAudio(toolchain, avPath, targetPath, opts.signal);
    }

    return {
      kind: normalized.kind,
      path: targetPath,
      key: bumperCacheKey(normalized),
      widthPx: normalized.widthPx,
      heightPx: normalized.heightPx,
      fps: normalized.fps,
      frames: totalFrames,
      durationSeconds: bumperDurationSeconds(normalized.kind, normalized.fps),
      audio: normalized.audio,
      cacheHit: false,
    };
  } finally {
    unlock();
  }
}
