/**
 * 纯 Node HTTP/HTTPS 网络请求层：
 * - 零第三方依赖，支持可注入 fetch（100% 离线单测）；
 * - 超时与取消信号贯穿整个请求 + 响应正文读取生命周期（正文读完/失败/丢弃后才清理计时器与监听）；
 * - 支持代理环境变量（HTTPS_PROXY / HTTP_PROXY / ALL_PROXY / NO_PROXY）与硬字节流式上限；
 * - 离线、超时、限流时输出清晰的中文提示并引导回退到片场内置离线程序化拟音（sfx_render_events）。
 */
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { DefaultSfxMaxBytes, type FetchLike, SfxNetworkError } from './types';

const MaxRedirects = 5;
const ProxyMaxResponseBytes = DefaultSfxMaxBytes + 1024 * 1024;

function hostMatchesNoProxy(hostname: string, noProxyRaw: string): boolean {
  const host = hostname.toLowerCase();
  for (const token of noProxyRaw.split(',')) {
    const rule = token.trim().toLowerCase();
    if (!rule) continue;
    if (rule === '*') return true;
    const clean = rule.startsWith('.') ? rule.slice(1) : rule;
    if (host === clean || host.endsWith(`.${clean}`)) return true;
  }
  return false;
}

/** 按目标 URL 与 OnSet/系统代理环境变量解析代理地址；命中 NO_PROXY 或未配置时返回空串。 */
export function resolveProxyUrl(targetUrl: string, env: Record<string, string | undefined> = process.env): string {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return '';
  }
  const noProxy = env.NO_PROXY ?? env.no_proxy ?? '';
  if (noProxy && hostMatchesNoProxy(parsed.hostname, noProxy)) return '';
  if (parsed.protocol === 'https:') {
    return (env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy ?? '').trim();
  }
  if (parsed.protocol === 'http:') {
    return (env.HTTP_PROXY ?? env.http_proxy ?? env.ALL_PROXY ?? env.all_proxy ?? '').trim();
  }
  return '';
}

function normalizeHeaders(input?: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  const h = new Headers(input);
  h.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function assertAllowedUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SfxNetworkError(`不支持的协议「${parsed.protocol}」，仅允许 HTTP/HTTPS 访问音效服务`, 'http');
  }
  return parsed;
}

function requestViaHttpProxy(
  target: URL,
  proxyUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  let proxy: URL;
  try {
    proxy = new URL(proxyUrl);
  } catch (err) {
    throw new SfxNetworkError(`代理地址无效（${proxyUrl}）`, 'offline', { cause: err });
  }
  if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') {
    throw new SfxNetworkError(
      `暂仅支持 HTTP/HTTPS 代理协议，收到：${proxy.protocol}（请改用 http://127.0.0.1:7890 格式或使用离线程序化拟音）`,
      'offline',
    );
  }
  const proxyAuth =
    proxy.username || proxy.password
      ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
      : '';
  const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);

  return new Promise<Response>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    const done = (fn: () => void) => {
      signal.removeEventListener('abort', onAbort);
      fn();
    };

    const handleIncoming = (res: http.IncomingMessage) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let overflowed = false;
      res.on('data', (chunk: Buffer | string) => {
        if (overflowed) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > ProxyMaxResponseBytes) {
          overflowed = true;
          res.destroy();
          done(() => reject(new SfxNetworkError(`代理响应体积超过安全上限（>${ProxyMaxResponseBytes} 字节）`, 'http')));
          return;
        }
        chunks.push(buf);
      });
      res.on('end', () => {
        if (overflowed) return;
        const respHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) {
            for (const item of v) respHeaders.append(k, item);
          } else if (v !== undefined) {
            respHeaders.set(k, v);
          }
        }
        const status = res.statusCode ?? 502;
        const body = status === 204 || status === 304 ? null : new Uint8Array(Buffer.concat(chunks));
        done(() => resolve(new Response(body, { status, statusText: res.statusMessage ?? '', headers: respHeaders })));
      });
      res.on('error', (err) => {
        if (!overflowed) done(() => reject(err));
      });
    };

    if (target.protocol === 'http:') {
      const reqHeaders: Record<string, string> = { ...headers, host: target.host };
      if (proxyAuth) reqHeaders['proxy-authorization'] = proxyAuth;
      const req = (proxy.protocol === 'https:' ? https : http).request(
        { host: proxy.hostname, port: proxyPort, method: 'GET', path: target.toString(), headers: reqHeaders },
        handleIncoming,
      );
      req.on('error', (err) => done(() => reject(err)));
      signal.addEventListener('abort', () => req.destroy(), { once: true });
      req.end();
      return;
    }

    const targetPort = Number(target.port) || 443;
    const connectHeaders: Record<string, string> = { host: `${target.hostname}:${targetPort}` };
    if (proxyAuth) connectHeaders['proxy-authorization'] = proxyAuth;
    const connectReq = (proxy.protocol === 'https:' ? https : http).request({
      host: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
      headers: connectHeaders,
    });
    connectReq.on('connect', (connectRes, socket) => {
      if ((connectRes.statusCode ?? 0) !== 200) {
        socket.destroy();
        done(() => reject(new SfxNetworkError(`代理隧道建立失败（HTTP ${connectRes.statusCode ?? 0}）`, 'offline')));
        return;
      }
      const tlsSocket = tls.connect({ socket, servername: target.hostname });
      tlsSocket.on('error', (err) => {
        socket.destroy();
        done(() => reject(err));
      });
      const innerReq = https.request(
        {
          host: target.hostname,
          port: targetPort,
          method: 'GET',
          path: `${target.pathname}${target.search}`,
          headers: { ...headers, host: target.host },
          createConnection: () => tlsSocket,
        },
        handleIncoming,
      );
      innerReq.on('error', (err) => done(() => reject(err)));
      signal.addEventListener('abort', () => innerReq.destroy(), { once: true });
      innerReq.end();
    });
    connectReq.on('error', (err) => done(() => reject(err)));
    signal.addEventListener('abort', () => connectReq.destroy(), { once: true });
    connectReq.end();
  });
}

function classifyNetworkError(err: unknown, context: string, timedOut: boolean): SfxNetworkError {
  if (err instanceof SfxNetworkError) return err;
  const fallbackHint = '（当前离线或网络受限时，可继续使用片场内置离线程序化拟音 sfx_render_events）';
  if (timedOut) {
    return new SfxNetworkError(`${context}超时${fallbackHint}`, 'timeout', { cause: err });
  }
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as NodeJS.ErrnoException)?.code ?? '';
  if (
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    /fetch failed|network|socket|dns/i.test(msg)
  ) {
    return new SfxNetworkError(`${context}失败，无法连接音效服务（${msg}）${fallbackHint}`, 'offline', { cause: err });
  }
  return new SfxNetworkError(`${context}失败：${msg}${fallbackHint}`, 'offline', { cause: err });
}

export interface PerformFetchOptions {
  fetch?: FetchLike;
  env?: Record<string, string | undefined>;
  headers?: RequestInit['headers'];
  timeoutMs: number;
  signal?: AbortSignal;
  context: string;
}

async function fetchWithRedirects(rawUrl: string, opts: PerformFetchOptions, signal: AbortSignal): Promise<Response> {
  let currentUrl = assertAllowedUrl(rawUrl).toString();
  const hdrs = normalizeHeaders(opts.headers);
  if (opts.fetch) {
    return await opts.fetch(currentUrl, { method: 'GET', headers: hdrs, signal });
  }
  for (let hop = 0; hop <= MaxRedirects; hop++) {
    const target = assertAllowedUrl(currentUrl);
    const proxyUrl = resolveProxyUrl(currentUrl, opts.env ?? process.env);
    const res = proxyUrl
      ? await requestViaHttpProxy(target, proxyUrl, hdrs, signal)
      : await globalThis.fetch(currentUrl, { method: 'GET', headers: hdrs, redirect: 'manual', signal });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || hop === MaxRedirects) return res;
      await res.body?.cancel().catch(() => {});
      const nextUrl = new URL(location, currentUrl);
      if (nextUrl.origin !== target.origin) {
        delete hdrs.authorization;
        delete hdrs.Authorization;
      }
      currentUrl = nextUrl.toString();
      continue;
    }
    return res;
  }
  throw new SfxNetworkError(`${opts.context}重定向次数过多`, 'http');
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * 在同一超时与取消作用域内发起 GET 请求并完成响应体读取：
 * 响应体未读取完成、失败或取消前，始终保留计时器与 abort 监听，防止慢速/卡死响应体逃逸超时控制。
 */
export async function withSfxResponse<T>(
  rawUrl: string,
  opts: PerformFetchOptions,
  consume: (res: Response, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(
    () => {
      timedOut = true;
      controller.abort(new DOMException('Timeout', 'TimeoutError'));
    },
    Math.max(100, opts.timeoutMs),
  );

  const forwardAbort = () => controller.abort(opts.signal?.reason);
  if (opts.signal) {
    if (opts.signal.aborted) forwardAbort();
    else opts.signal.addEventListener('abort', forwardAbort, { once: true });
  }

  let response: Response | undefined;
  try {
    response = await raceWithSignal(fetchWithRedirects(rawUrl, opts, controller.signal), controller.signal);
    return await raceWithSignal(consume(response, controller.signal), controller.signal);
  } catch (err) {
    await response?.body?.cancel().catch(() => {});
    if (opts.signal?.aborted) throw err;
    throw classifyNetworkError(err, opts.context, timedOut);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', forwardAbort);
  }
}

/** 按硬字节上限流式读取响应体，并在超时/取消时立即中止读取，防止超大或卡死响应撑爆内存。 */
export async function readResponseBytesWithLimit(
  res: Response,
  label: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const contentLenRaw = res.headers?.get?.('content-length');
  if (contentLenRaw) {
    const contentLen = Number(contentLenRaw);
    if (Number.isFinite(contentLen) && contentLen > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new SfxNetworkError(`${label} 体积超过上限（${contentLen} > ${maxBytes} 字节）`, 'http');
    }
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      for (;;) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
        const { done, value } = await (signal ? raceWithSignal(reader.read(), signal) : reader.read());
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new SfxNetworkError(`${label} 体积超过上限（>${maxBytes} 字节）`, 'http');
        }
        chunks.push(value);
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      reader.releaseLock();
    }
    const buf = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
    if (buf.length === 0) throw new SfxNetworkError(`${label} 返回内容为空`, 'http');
    return buf;
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length === 0) throw new SfxNetworkError(`${label} 返回内容为空`, 'http');
  if (bytes.length > maxBytes) {
    throw new SfxNetworkError(`${label} 体积超过上限（${bytes.length} > ${maxBytes} 字节）`, 'http');
  }
  return bytes;
}
