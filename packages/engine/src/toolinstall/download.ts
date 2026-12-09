/**
 * 下载、哈希校验与子进程执行公共工具。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactArgs, redactText } from '../diagnostics/redact';
import { lookPath } from '../envutil';
import type { Progress, Writer } from '../hyperframes';
import { abortReason } from '../procgroup';
import { binDir } from '../toolpath';

/** GitHub release 下载地址的镜像前缀，例如 https://ghfast.top/https://github.com/ 。文件都有 sha256，走镜像也安全。 */
export const GitHubMirrorEnv = 'ONSET_GITHUB_MIRROR';

/** 一个钉死的下载文件。 */
export interface Asset {
  url: string;
  sha256: string;
  /** 字节数：用来按已下载的大小算进度。 */
  size: number;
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

/** 镜像改写：只改 GitHub 的地址。 */
export function mirrored(url: string, env: Record<string, string | undefined>): string {
  const mirror = env[GitHubMirrorEnv];
  if (!mirror || !url.startsWith('https://github.com/')) return url;
  return mirror.replace(/\/?$/, '/') + url.slice('https://github.com/'.length);
}

/** 格式化下载/子进程错误根因（含 errno code 与 cause 链），输出前统一脱敏。 */
export function formatInstallError(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let depth = 0; depth < 4 && cur !== undefined && cur !== null; depth++) {
    if (cur instanceof Error) {
      const code = (cur as NodeJS.ErrnoException).code;
      parts.push(`${depth > 0 ? 'cause: ' : ''}${code ? `[${code}] ` : ''}${cur.message}`);
      cur = cur.cause;
    } else {
      parts.push(String(cur));
      break;
    }
  }
  return redactText(parts.join(' | '));
}

function fileSizeOrZero(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/** 解析可用的 curl 路径：macOS 优先系统 /usr/bin/curl；Windows 在 PATH 找不到时兜底 System32\curl.exe。 */
export function findCurl(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'darwin' && fs.existsSync('/usr/bin/curl')) return '/usr/bin/curl';
  try {
    return lookPath('curl', env.PATH ?? '', platform);
  } catch (err) {
    if (platform === 'win32') {
      const systemRoot = env.SystemRoot || env.windir || process.env.SystemRoot || 'C:\\Windows';
      const systemCurl = path.win32.join(systemRoot, 'System32', 'curl.exe');
      if (fs.existsSync(systemCurl)) return systemCurl;
    } else if (fs.existsSync('/usr/bin/curl')) {
      return '/usr/bin/curl';
    }
    throw err;
  }
}

/**
 * 下载 asset 到 dir/name，核对 sha256 后返回路径。断点续传：中途失败留下 .partial，下次接着下；
 * 核对不过就删掉重下（每次运行最多重试 3 次）。全程记录脱敏后的 URL、代理、HTTP 状态与校验根因。
 */
export async function download(
  asset: Asset,
  dir: string,
  name: string,
  opts: InstallOptions,
  onBytes: (bytes: number) => void,
): Promise<string> {
  const target = path.join(dir, name);
  const partial = target + '.partial';
  let curl: string;
  try {
    curl = findCurl(opts.env);
  } catch (err) {
    opts.output?.write(
      `[download] curl_missing name=${name} platform=${platformKey()} error=${formatInstallError(err)}\n`,
    );
    throw err;
  }
  const resolvedUrl = mirrored(asset.url, opts.env);
  const mirror = opts.env[GitHubMirrorEnv] || '';
  const proxy = opts.env.HTTPS_PROXY || opts.env.https_proxy || opts.env.ALL_PROXY || opts.env.all_proxy || '';
  const curlRetries = opts.env.ONSET_DOWNLOAD_RETRIES === '0' ? [] : ['--retry', '5', '--retry-all-errors'];
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const resumeFrom = fileSizeOrZero(partial);
    opts.output?.write(
      `[download] start name=${name} attempt=${attempt}/3 platform=${platformKey()} url=${redactText(resolvedUrl)} mirror=${mirror ? redactText(mirror) : 'none'} proxy=${proxy ? redactText(proxy) : 'none'} resume_from=${resumeFrom} expected_bytes=${asset.size}\n`,
    );
    const timer = setInterval(() => {
      try {
        onBytes(fs.statSync(partial).size);
      } catch {
        // 还没开始写
      }
    }, 500);
    try {
      await run(
        curl,
        [
          '--fail',
          '--silent',
          '--show-error',
          '--location',
          ...curlRetries,
          '--connect-timeout',
          '20',
          '--speed-limit',
          '1024',
          '--speed-time',
          '60',
          '--write-out',
          '\n[curl] http_code=%{http_code} size_download=%{size_download} time_total=%{time_total}s\n',
          // 只在有上次没下完的文件时续传：全新下载不带 Range，少一种出错的可能。
          ...(fs.existsSync(partial) ? ['--continue-at', '-'] : []),
          '--output',
          partial,
          resolvedUrl,
        ],
        opts,
      );
    } catch (err) {
      lastErr = err;
      if (opts.signal?.aborted) throw abortReason(opts.signal);
      const downloaded = fileSizeOrZero(partial);
      opts.output?.write(
        `[download] failed name=${name} attempt=${attempt}/3 downloaded_bytes=${downloaded} error=${formatInstallError(err)}\n`,
      );
      opts.output?.write(`下载 ${name} 失败（${attempt}/3）：${redactText((err as Error).message)}\n`);
      // 416：本地 .partial 已经比远端大或已完整，丢掉重下。
      if (/416/.test(String((err as Error).message))) fs.rmSync(partial, { force: true });
      continue;
    } finally {
      clearInterval(timer);
    }
    const actualBytes = fileSizeOrZero(partial);
    const digest = await sha256File(partial);
    if (digest === asset.sha256) {
      fs.renameSync(partial, target);
      opts.output?.write(`[download] verified name=${name} bytes=${actualBytes} sha256=${digest}\n`);
      return target;
    }
    fs.rmSync(partial, { force: true });
    lastErr = new Error(`${name} 的 sha256 是 ${digest}，期望 ${asset.sha256}`);
    opts.output?.write(
      `[download] sha256_mismatch name=${name} attempt=${attempt}/3 bytes=${actualBytes} expected=${asset.sha256} actual=${digest}\n`,
    );
    opts.output?.write(`${(lastErr as Error).message}，删掉重下\n`);
  }
  throw new Error(
    `下载 ${name} 失败（可以加 --proxy 走代理，或设 ${GitHubMirrorEnv} 用镜像；断了重跑会接着下）：${(lastErr as Error)?.message ?? ''}`,
    {
      cause: lastErr,
    },
  );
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
    const child = spawn(file, args, {
      env: opts.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: opts.signal,
      windowsHide: true,
    });
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => opts.output?.write(chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      opts.output?.write(chunk.toString('utf8'));
    });
    child.on('error', (err) => {
      opts.output?.write(
        `[exec] spawn_error cmd=${path.basename(file)} args=${redactArgs(args).join(' ')} error=${formatInstallError(err)}\n`,
      );
      reject(err);
    });
    child.on('close', (code, signal) => {
      if (code === 0) resolve();
      else {
        const tail = redactText(stderr.trim().split('\n').slice(-2).join(' '));
        opts.output?.write(
          `[exec] exit_error cmd=${path.basename(file)} code=${code ?? 'null'} signal=${signal ?? 'none'} stderr=${tail}\n`,
        );
        reject(new Error(`${path.basename(file)} 退出码 ${code}：${stderr.trim().split('\n').slice(-2).join(' ')}`));
      }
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
    const child = spawn(file, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], signal, windowsHide: true });
    let tail = '';
    const take = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      tail = (tail + text).slice(-2000);
      output.write(text);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (err) => {
      output.write(
        `[exec] spawn_error cmd=${path.basename(file)} args=${redactArgs(args).join(' ')} error=${formatInstallError(err)}\n`,
      );
      reject(err);
    });
    child.on('close', (code, sig) => {
      if (code === 0) resolve();
      else {
        const summary = redactText(tail.trim().split('\n').slice(-3).join(' '));
        output.write(
          `[exec] exit_error cmd=${path.basename(file)} code=${code ?? 'null'} signal=${sig ?? 'none'} output=${summary}\n`,
        );
        reject(
          new Error(
            `${path.basename(file)} ${args.slice(0, 2).join(' ')} 退出码 ${code}：${tail.trim().split('\n').slice(-3).join(' ')}`,
          ),
        );
      }
    });
  });
}
