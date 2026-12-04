import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { abortReason } from '../procgroup';
import type { Asset, DownloadProgress, InstallOptions } from './download';
import { classifyTransfer, DownloadError, downloadHeaders, transfer } from './download-http';

export function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

export async function renameDownload(from: string, to: string): Promise<void> {
  for (let retry = 0; ; retry++) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (retry >= 4 || process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error;
      await delay(25 * 2 ** retry);
    }
  }
}

function remove(file: string): void {
  fs.rmSync(file, { force: true });
}

/** 每个来源的分片分开。续传响应先落到 chunk，核对后才合入，进程重启后也按同一规则处理。 */
class Partial {
  readonly body: string;
  readonly headers: string;
  readonly chunk: string;
  readonly chunkHeaders: string;

  constructor(
    target: string,
    url: URL,
    readonly asset: Asset,
  ) {
    const key = createHash('sha256').update(url.href).update(asset.sha256).digest('hex').slice(0, 16);
    this.body = target + '.partial-' + key;
    this.headers = this.body + '.headers';
    this.chunk = this.body + '.chunk';
    this.chunkHeaders = this.chunk + '.headers';
  }

  clear(): void {
    for (const file of [this.body, this.headers, this.chunk, this.chunkHeaders]) remove(file);
  }

  async mergeChunk(): Promise<void> {
    const count = fileSize(this.chunk);
    const http = downloadHeaders(this.chunkHeaders);
    if (count > 0 && http.status === 200 && count <= this.asset.size) {
      // 服务端拒绝 Range 或对象已变：这是完整响应的开头，可独立接替旧分片。
      // 先更新头之前移除旧分片身份；两次重命名之间断电会重新下载，不会拼错。
      remove(this.headers);
      await renameDownload(this.chunk, this.body);
      await renameDownload(this.chunkHeaders, this.headers);
      return;
    }
    const original = downloadHeaders(this.headers);
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(http.range ?? '');
    if (http.status === 206 && original.etag && http.etag === original.etag && match) {
      const start = Number(match[1]);
      const end = Number(match[2]);
      const size = fileSize(this.body);
      if (
        Number(match[3]) === this.asset.size &&
        end < this.asset.size &&
        start > 0 &&
        count <= end - start + 1 &&
        size >= start &&
        size < start + count
      ) {
        await pipeline(
          fs.createReadStream(this.chunk, { start: size - start }),
          fs.createWriteStream(this.body, { flags: 'a' }),
        );
      }
    }
    remove(this.chunk);
    remove(this.chunkHeaders);
  }
}

export async function downloadSource(
  curl: string,
  url: URL,
  asset: Asset,
  target: string,
  opts: InstallOptions,
  publish: (progress: DownloadProgress) => void,
  verify: (file: string) => Promise<boolean>,
): Promise<void> {
  const partial = new Partial(target, url, asset);
  let error = new DownloadError('connection', '下载未完成');
  let resetRange = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (opts.signal?.aborted) throw abortReason(opts.signal);
    await partial.mergeChunk();
    if (await verify(partial.body)) {
      await renameDownload(partial.body, target);
      partial.clear();
      return;
    }
    const initial = downloadHeaders(partial.headers);
    const size = fileSize(partial.body);
    const etag =
      initial.status === 200 && (initial.length === undefined || Number(initial.length) === asset.size)
        ? initial.etag
        : undefined;
    const range = etag && size > 0 && size < asset.size ? { start: size, etag } : null;
    if (!range) partial.clear();
    const body = range ? partial.chunk : partial.body;
    const headers = range ? partial.chunkHeaders : partial.headers;
    const started = performance.now();
    const report = () => {
      const received = fileSize(body);
      const offset = range && downloadHeaders(headers).status !== 200 ? range.start : 0;
      publish({
        source: url.host,
        bytes: Math.min(asset.size, offset + received),
        totalBytes: asset.size,
        speed: Math.round((received * 1000) / Math.max(1, performance.now() - started)),
        attempt,
      });
    };
    report();
    const timer = setInterval(() => {
      try {
        report();
      } catch {
        /* 文件暂时被占用，等下一次状态。 */
      }
    }, 500);
    let exit: number;
    try {
      exit = await transfer(curl, url, body, asset.size, headers, range, opts);
      report();
    } finally {
      clearInterval(timer);
    }
    const http = downloadHeaders(headers);
    if (range) await partial.mergeChunk();
    if (opts.signal?.aborted) throw abortReason(opts.signal);
    if (await verify(partial.body)) {
      await renameDownload(partial.body, target);
      partial.clear();
      return;
    }
    if (fileSize(partial.body) >= asset.size) {
      partial.clear();
      error = new DownloadError('integrity', '文件大小或 SHA-256 校验失败', true, true);
    } else if (
      range &&
      (http.status === 416 || (exit === 0 && http.status === 206 && fileSize(partial.body) === size))
    ) {
      partial.clear();
      error = new DownloadError('range', '下载源无法验证现有分片，需重新下载此资源', !resetRange, true);
      resetRange = true;
    } else {
      error =
        exit === 0 && http.status >= 200 && http.status < 300
          ? new DownloadError('integrity', '响应已结束，文件大小与固定版本不符', true, true)
          : classifyTransfer(exit, http);
    }
    if (!error.retryable || attempt === 3 || (error.retryAfter ?? 0) > 15_000) break;
    const wait = Math.min(15_000, Math.max(error.retryAfter ?? 0, 500 * 2 ** (attempt - 1)));
    publish({
      source: url.host,
      bytes: fileSize(partial.body),
      totalBytes: asset.size,
      speed: 0,
      attempt,
      retryInMs: wait,
      error: error.message,
    });
    opts.output?.write(url.host + '：' + error.message + '，稍后重试\n');
    await delay(wait, undefined, { signal: opts.signal });
  }
  throw error;
}
