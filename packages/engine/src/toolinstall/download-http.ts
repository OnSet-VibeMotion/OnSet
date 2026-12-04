import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { abortReason } from '../procgroup';
import type { InstallOptions } from './download';

const retryableStatus = new Set([408, 425, 429, 500, 502, 503, 504]);
export type DownloadFailure =
  | 'dns'
  | 'timeout'
  | 'connection'
  | 'proxy'
  | 'tls'
  | 'http'
  | 'disk'
  | 'integrity'
  | 'range';

export class DownloadError extends Error {
  constructor(
    readonly kind: DownloadFailure,
    message: string,
    readonly retryable = false,
    readonly switchSource = false,
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'DownloadError';
  }
}

interface DownloadHeaders {
  status: number;
  etag?: string;
  range?: string;
  retryAfter?: string;
  length?: string;
}

export function downloadHeaders(file: string): DownloadHeaders {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 0 };
    throw error;
  }
  const blocks = raw.split(/\r?\n\r?\n/).slice(0, -1);
  const last = blocks.reverse().find((block) => /^HTTP\/[\d.]+ \d{3}(?:\s|$)/.test(block));
  if (!last) return { status: 0 };
  const [statusLine, ...lines] = last.split(/\r?\n/);
  const headers = new Map(
    lines
      .filter((line) => line.includes(':'))
      .map((line) => {
        const colon = line.indexOf(':');
        return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
      }),
  );
  const etag = headers.get('etag');
  return {
    status: Number(statusLine.split(' ')[1]),
    etag: etag && /^"[\x21\x23-\x7e]*"$/.test(etag) ? etag : undefined,
    range: headers.get('content-range'),
    retryAfter: headers.get('retry-after'),
    length: headers.get('content-length'),
  };
}

export function classifyTransfer(exit: number, headers: DownloadHeaders): DownloadError {
  const { status } = headers;
  if (exit === 63) return new DownloadError('integrity', '源文件大于固定版本的大小', false, true);
  if (exit === 23 || exit === 26)
    return new DownloadError('disk', '无法写入下载文件，请检查磁盘空间、目录权限或文件占用');
  if (exit === 35) return new DownloadError('connection', 'TLS 握手中断，请检查网络或代理连接', true, true);
  if ([51, 58, 59, 60, 77, 82, 83, 90, 91].includes(exit))
    return new DownloadError('tls', 'TLS 或证书校验失败，请检查系统证书和网络代理');
  if (exit === 5 || exit === 97 || status === 407)
    return new DownloadError('proxy', '代理不可用或需要认证，请检查工具准备页的代理设置');
  if (status === 416 || exit === 33) return new DownloadError('range', '下载源无法从现有位置续传');
  if (status >= 400) {
    const value = headers.retryAfter;
    const delay = value && /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value ?? '') - Date.now();
    return new DownloadError(
      'http',
      status === 429 ? '下载源限流（HTTP 429）' : '下载源返回 HTTP ' + status,
      retryableStatus.has(status),
      retryableStatus.has(status) || [403, 404, 410].includes(status),
      Number.isFinite(delay) ? Math.max(0, delay) : undefined,
    );
  }
  if (exit === 6) return new DownloadError('dns', '无法解析下载源域名', true, true);
  if (exit === 28) return new DownloadError('timeout', '连接或传输超时', true, true);
  if ([7, 16, 18, 52, 55, 56, 92, 95, 96].includes(exit))
    return new DownloadError('connection', '连接失败或下载中断', true, true);
  return new DownloadError('http', '下载失败（curl 退出码 ' + exit + '）');
}

/** 不载入 ~/.curlrc，不携带用户认证，重定向也沿用 HTTPS。允许固定的本机服务用于集成测试。 */
export function downloadURL(value: string, local = false): URL {
  const url = new URL(value);
  const loopback = local && url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname);
  if ((!loopback && url.protocol !== 'https:') || url.username || url.password)
    throw new DownloadError('http', '下载地址必须是 HTTPS，且不能包含用户名或密码');
  return url;
}

export function transfer(
  curl: string,
  url: URL,
  file: string,
  maxBytes: number,
  headers: string,
  range: { start: number; etag: string } | null,
  opts: InstallOptions,
): Promise<number> {
  if (opts.signal?.aborted) return Promise.reject(abortReason(opts.signal));
  return new Promise((resolve, reject) => {
    const child = spawn(
      curl,
      [
        '-q',
        '--silent',
        '--fail',
        '--location',
        '--max-redirs',
        '10',
        '--proto',
        url.protocol === 'http:' ? '=http' : '=https',
        '--proto-redir',
        '=https',
        '--connect-timeout',
        '15',
        '--speed-limit',
        '1024',
        '--speed-time',
        '30',
        ...(opts.env.CURL_CA_BUNDLE ? ['--cacert', opts.env.CURL_CA_BUNDLE] : []),
        '--max-filesize',
        String(maxBytes),
        ...(url.hostname === 'api.github.com' && /^\/repos\/[^/]+\/[^/]+\/releases\/assets\/\d+$/.test(url.pathname)
          ? ['--header', 'Accept: application/octet-stream']
          : []),
        '--dump-header',
        headers,
        '--output',
        file,
        ...(range ? ['--range', range.start + '-', '--header', 'If-Range: ' + range.etag] : []),
        '--',
        url.href,
      ],
      { env: opts.env, stdio: 'ignore', windowsHide: true },
    );
    const cancel = () => child.kill();
    opts.signal?.addEventListener('abort', cancel, { once: true });
    child.once('error', reject);
    child.once('close', (code) => {
      opts.signal?.removeEventListener('abort', cancel);
      resolve(code ?? 56);
    });
  });
}
