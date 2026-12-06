/**
 * 下载、哈希校验与子进程执行公共工具。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { lookPath } from '../envutil';
import type { Progress, Writer } from '../hyperframes';
import { abortReason } from '../procgroup';
import { binDir } from '../toolpath';
import { DownloadError, downloadURL } from './download-http';
import { downloadSource, fileSize, renameDownload } from './download-resume';

/** GitHub release 下载地址的镜像前缀，例如 https://ghfast.top/https://github.com/ 。文件都有 sha256，走镜像也安全。 */
export const GitHubMirrorEnv = 'ONSET_GITHUB_MIRROR';

/** 一个钉死的下载文件。 */
export interface Asset {
  url: string;
  officialFallback?: string;
  sha256: string;
  /** 字节数：用来按已下载的大小算进度。 */
  size: number;
}

export interface DownloadProgress {
  resource?: string;
  source: string;
  bytes: number;
  totalBytes: number;
  speed: number;
  attempt: number;
  retryInMs?: number;
  error?: string;
}

/** 一次安装。 */
export interface InstallOptions {
  /** 当前环境：HOME 决定装到哪，https_proxy 给 curl。 */
  env: Record<string, string>;
  /** 覆盖模型安装目标目录（例如 ONSET_ACESTEP_MODELS_DIR）。 */
  targetDir?: string;
  output?: Writer;
  progress?: (p: Progress) => void;
  signal?: AbortSignal;
  downloadProgress?: (p: DownloadProgress) => void;
  /** 桌面端为固定下载读取系统或客户端代理，显式代理环境优先。 */
  resolveProxy?: (url: string) => Promise<string>;
}

export function platformKey(): string {
  return `${process.platform}/${process.arch}`;
}

export function requireBinDir(env: Record<string, string | undefined>): string {
  const dir = binDir(env);
  if (dir === '') throw new Error('无法确定工具的安装目录：环境里没有 HOME');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function transferOptions(url: URL, opts: InstallOptions): Promise<InstallOptions> {
  if (
    !opts.resolveProxy ||
    Object.entries(opts.env).some(([name, value]) => value && /^(https?|all)_proxy$/i.test(name))
  )
    return opts;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const proxy = await Promise.race([
      opts.resolveProxy(url.href),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve(''), 4000);
      }),
    ]);
    if (!proxy) return opts;
    const name = url.protocol === 'http:' ? 'http_proxy' : 'https_proxy';
    return { ...opts, env: { ...opts.env, [name]: proxy } };
  } catch {
    opts.output?.write('无法读取客户端代理，使用当前下载环境\n');
    return opts;
  } finally {
    clearTimeout(timer);
  }
}

/** 镜像改写：只改 GitHub 的地址。 */
export function mirrored(url: string, env: Record<string, string | undefined>): string {
  const mirror = env[GitHubMirrorEnv];
  if (!mirror || !url.startsWith('https://github.com/')) return url;
  return mirror.replace(/\/?$/, '/') + url.slice('https://github.com/'.length);
}

/** 同一个资源同一时间只由一个安装进程写入，进程退出后可以沿用分片。 */
async function withDownloadLease(target: string, runDownload: () => Promise<string>): Promise<string> {
  const prefix = path.basename(target) + '.installing-';
  const dir = path.dirname(target);
  const own = prefix + process.pid + '-' + crypto.randomUUID();
  fs.closeSync(fs.openSync(path.join(dir, own), 'wx'));
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(prefix) || name === own) continue;
      const match = /^(\d+)-[a-f0-9-]{36}$/.exec(name.slice(prefix.length));
      if (!match) continue;
      try {
        process.kill(Number(match[1]), 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') continue;
      }
      throw new DownloadError('disk', '此资源正在被另一安装任务写入，请等它完成后重试');
    }
    return await runDownload();
  } finally {
    fs.rmSync(path.join(dir, own), { force: true });
  }
}

/** 使用固定大小与 SHA-256 验证，通过后才将文件原子移到正式位置。 */
export async function download(
  asset: Asset,
  dir: string,
  name: string,
  opts: InstallOptions,
  onBytes: (bytes: number) => void,
  alternatives: string[] = [],
): Promise<string> {
  const target = path.join(dir, name);
  const verify = async (file: string) => fileSize(file) === asset.size && (await sha256File(file)) === asset.sha256;
  return withDownloadLease(target, async () => {
    if (opts.signal?.aborted) throw abortReason(opts.signal);
    if (await verify(target)) {
      onBytes(asset.size);
      return target;
    }
    for (const old of [target + '.partial', target + '.download', target + '.download.partial']) {
      if (!(await verify(old))) continue;
      await renameDownload(old, target);
      onBytes(asset.size);
      return target;
    }
    const windows = opts.env.SystemRoot || opts.env.windir;
    const systemCurl =
      process.platform === 'win32' && windows
        ? path.join(windows, 'System32', 'curl.exe')
        : process.platform === 'darwin'
          ? '/usr/bin/curl'
          : '';
    const curl = systemCurl && fs.existsSync(systemCurl) ? systemCurl : lookPath('curl', opts.env.PATH ?? '');
    const urls = new Set(
      [asset.url, asset.officialFallback, mirrored(asset.url, opts.env), ...alternatives].filter(
        (value): value is string => Boolean(value),
      ),
    );
    for (const value of urls) {
      const url = downloadURL(value, new URL(asset.url).protocol === 'http:');
      try {
        await downloadSource(
          curl,
          url,
          asset,
          target,
          await transferOptions(url, opts),
          (progress) => {
            onBytes(progress.bytes);
            opts.downloadProgress?.({ ...progress, resource: name });
          },
          verify,
        );
        onBytes(asset.size);
        return target;
      } catch (error) {
        if (opts.signal?.aborted) throw abortReason(opts.signal);
        if (!(error instanceof DownloadError)) throw error;
        opts.output?.write(url.host + '：' + error.message + '\n');
        urls.delete(value);
        if (error.switchSource && urls.size > 0) continue;
        const hint = error.switchSource && urls.size === 0 ? '；没有可继续尝试的可信下载源' : '';
        throw new Error('下载 ' + name + ' 失败（' + url.host + '）：' + error.message + hint, { cause: error });
      }
    }
    throw new Error('没有可用的下载源');
  });
}

/**
 * 按流算文件的 sha256。不能 readFileSync 整个读进来：Node 单个 Buffer 上限 2 GiB，
 * Breeze TTS 2 的权重 3.9 GB，读的时候直接抛「File size … is greater than 2 GiB」（实测）。
 */
export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

export function run(file: string, args: string[], opts: InstallOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(abortReason(opts.signal));
      return;
    }
    const child = spawn(file, args, { env: opts.env, stdio: ['ignore', 'pipe', 'pipe'], signal: opts.signal });
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => opts.output?.write(chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      opts.output?.write(chunk.toString('utf8'));
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(file)} 退出码 ${code}：${stderr.trim().split('\n').slice(-2).join(' ')}`));
    });
  });
}

export function runCommandIn(
  file: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
  output: Writer,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const child = spawn(file, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let tail = '';
    const take = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      tail = (tail + text).slice(-2000);
      output.write(text);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(
            `${path.basename(file)} ${args.slice(0, 2).join(' ')} 退出码 ${code}：${tail.trim().split('\n').slice(-3).join(' ')}`,
          ),
        );
    });
  });
}
