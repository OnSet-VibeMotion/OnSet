/**
 * 独立二进制前置工具安装：ffmpeg / ffprobe 与 uv。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { lookPath } from '../envutil';
import { binDir, findOptional } from '../toolpath';
import { type Asset, download, type InstallOptions, mirrored, platformKey, requireBinDir, run } from './download';
import { DownloadError } from './download-http';
import { renameDownload } from './download-resume';

/** ffmpeg-static（eugeneware/ffmpeg-static）的静态构建，含 libx264、aac、libmp3lame、libopus、libvpx。 */
export const FFmpegRelease = 'b6.1.1';
const ffmpegTools = ['ffmpeg', 'ffprobe'] as const;
// FFmpeg.org 下载页列出的 Windows 构建提供方。固定版本，避免 latest 更新后校验值失效。
const windowsFallbackBuild = 'ffmpeg-9.0.2-essentials_build';
const windowsFallback: Asset = {
  url: `https://www.gyan.dev/ffmpeg/builds/packages/${windowsFallbackBuild}.7z`,
  sha256: '4705843ccaaf54257c16ad90f3e952ece33c17df964ecf7bfdbb0f49c7171077',
  size: 35_430_500,
};

const ffmpegAssets: Record<string, { ffmpeg: Asset; ffprobe: Asset }> = {
  'win32/x64': {
    ffmpeg: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffmpeg-win32-x64.gz`,
      sha256: '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77',
      size: 29581307,
      officialFallback: 'https://api.github.com/repos/eugeneware/ffmpeg-static/releases/assets/316528798?download=1',
    },
    ffprobe: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffprobe-win32-x64.gz`,
      sha256: 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d',
      size: 29521644,
      officialFallback: 'https://api.github.com/repos/eugeneware/ffmpeg-static/releases/assets/316529830?download=1',
    },
  },
  'darwin/arm64': {
    ffmpeg: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffmpeg-darwin-arm64.gz`,
      sha256: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa',
      size: 19246198,
    },
    ffprobe: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffprobe-darwin-arm64.gz`,
      sha256: 'd986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be',
      size: 19207077,
    },
  },
  'darwin/x64': {
    ffmpeg: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffmpeg-darwin-x64.gz`,
      sha256: '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106',
      size: 25296431,
    },
    ffprobe: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffprobe-darwin-x64.gz`,
      sha256: 'd4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186',
      size: 25239438,
    },
  },
};

/** uv（astral-sh/uv）：给 Python 类工具建环境，它自己下载独立的 Python，不依赖系统 Python。 */
export const UVVersion = '0.13.1';
export const RipgrepVersion = '15.1.0';

const uvAssets: Record<string, Asset & { dir: string }> = {
  'win32/x64': {
    url: `https://releases.astral.sh/github/uv/releases/download/${UVVersion}/uv-x86_64-pc-windows-msvc.zip`,
    sha256: '3b2661a463a5baea7f5076ea2b25ab71d77f36a6c0d809e5350651792f80a672',
    size: 15308685,
    officialFallback: 'https://api.github.com/repos/astral-sh/uv/releases/assets/639313211?download=1',
    dir: '',
  },
  'darwin/arm64': {
    url: `https://github.com/astral-sh/uv/releases/download/${UVVersion}/uv-aarch64-apple-darwin.tar.gz`,
    sha256: 'cfe454573412ff7380d15fc7dae5997ab53ffce72fce0a78e91ddbc84001acd2',
    size: 14280170,
    dir: 'uv-aarch64-apple-darwin',
  },
  'darwin/x64': {
    url: `https://github.com/astral-sh/uv/releases/download/${UVVersion}/uv-x86_64-apple-darwin.tar.gz`,
    sha256: 'bb7b805bdcf3d0bc8c74ceb94569e6b3e8aa35bd492acdbb9d46bf46d9d4ff6b',
    size: 17491796,
    dir: 'uv-x86_64-apple-darwin',
  },
};

function executableName(name: string): string {
  return process.platform === 'win32' ? name + '.exe' : name;
}

/** ffmpeg 与 ffprobe 都能找到（自带、onset 下载的或 PATH 里的）。where 是 ffmpeg 的位置，缺时是将要装到的目录。 */
export function ffmpegStatus(env: Record<string, string | undefined>): { ok: boolean; where: string } {
  const ffmpeg = findOptional('ffmpeg', env);
  const ffprobe = findOptional('ffprobe', env);
  if (ffmpeg !== '' && ffprobe !== '') return { ok: true, where: ffmpeg };
  return { ok: false, where: binDir(env) };
}

/** 装好 ffmpeg 与 ffprobe（已能找到就不动），返回 ffmpeg 的路径。 */
export async function ensureFFmpeg(opts: InstallOptions): Promise<string> {
  const report = opts.progress ?? (() => {});
  const status = ffmpegStatus(opts.env);
  if (status.ok) {
    report({ stage: 'ffmpeg 已就绪', percent: 100 });
    return status.where;
  }
  const assets = ffmpegAssets[platformKey()];
  if (!assets) {
    throw new Error(`没有给 ${platformKey()} 准备 ffmpeg 的下载：请用系统的包管理器安装 ffmpeg（含 ffprobe）后重试`);
  }
  const dir = requireBinDir(opts.env);
  const total = assets.ffmpeg.size + assets.ffprobe.size;
  let base = 0;
  let release = FFmpegRelease;
  for (const name of ffmpegTools) {
    if (findOptional(name, opts.env) !== '') {
      base += assets[name].size;
      continue;
    }
    const asset = assets[name];
    const offset = base;
    let archive: string;
    try {
      archive = await download(asset, dir, name + '.gz', opts, (bytes) =>
        report({ stage: `下载 ${name}`, percent: Math.min(99, (100 * (offset + bytes)) / total) }),
      );
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      if (
        platformKey() !== 'win32/x64' ||
        !(cause instanceof DownloadError) ||
        !cause.switchSource ||
        !['connection', 'dns', 'http', 'timeout'].includes(cause.kind)
      )
        throw error;
      opts.output?.write('主下载渠道不可用，切换到备用剪辑工具下载\n');
      await installWindowsFFmpegFallback(dir, opts);
      release = windowsFallbackBuild;
      break;
    }
    const target = path.join(dir, executableName(name));
    const tmp = target + '.' + process.pid + '.tmp';
    try {
      await pipeline(fs.createReadStream(archive), zlib.createGunzip(), fs.createWriteStream(tmp, { mode: 0o755 }), {
        signal: opts.signal,
      });
      await renameDownload(tmp, target);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    await fs.promises.rm(archive, { force: true }).catch(() => {});
    base += asset.size;
  }
  const installed = ffmpegStatus(opts.env);
  if (!installed.ok) throw new Error('剪辑工具安装后缺少 FFmpeg 或 FFprobe，请检查安全软件和安装目录权限');
  fs.writeFileSync(path.join(dir, '.ffmpeg-release'), release + '\n');
  report({ stage: 'ffmpeg 已就绪', percent: 100 });
  return installed.where;
}

async function installWindowsFFmpegFallback(dir: string, opts: InstallOptions): Promise<void> {
  const missing = ffmpegTools.filter((name) => findOptional(name, opts.env) === '');
  if (missing.length === 0) return;
  const archive = await download(windowsFallback, dir, 'ffmpeg-windows-essentials.7z', opts, (bytes) =>
    opts.progress?.({ stage: '下载备用剪辑工具', percent: Math.min(99, (100 * bytes) / windowsFallback.size) }),
  );
  const unpack = await fs.promises.mkdtemp(path.join(dir, '.ffmpeg-'));
  const entries = missing.map((name) => `${windowsFallbackBuild}/bin/${executableName(name)}`);
  try {
    opts.progress?.({ stage: '解压并检查剪辑工具', percent: 99 });
    await run(archiveTar(opts.env), ['-xf', archive, '-C', unpack, ...entries], opts);
    for (const entry of entries) await run(path.join(unpack, entry), ['-version'], opts);
    for (const entry of entries) {
      if (!findOptional(path.basename(entry, '.exe'), opts.env))
        await renameDownload(path.join(unpack, entry), path.join(dir, path.basename(entry)));
    }
  } finally {
    await fs.promises.rm(unpack, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
  await fs.promises.rm(archive, { force: true }).catch(() => {});
}

/** uv 能找到（onset 下载的或 PATH 里的）。 */
export function uvStatus(env: Record<string, string | undefined>): { ok: boolean; where: string } {
  const uv = findOptional('uv', env);
  return uv !== '' ? { ok: true, where: uv } : { ok: false, where: binDir(env) };
}

/** 装好 uv（已能找到就不动），返回它的路径。 */
export async function ensureUV(opts: InstallOptions): Promise<string> {
  const report = opts.progress ?? (() => {});
  const status = uvStatus(opts.env);
  if (status.ok) {
    report({ stage: 'uv 已就绪', percent: 100 });
    return status.where;
  }
  const asset = uvAssets[platformKey()];
  if (!asset) {
    throw new Error(`没有给 ${platformKey()} 准备 uv 的下载：请按 https://docs.astral.sh/uv/ 安装 uv 后重试`);
  }
  const dir = requireBinDir(opts.env);
  const archiveName = process.platform === 'win32' ? 'uv.zip' : 'uv.tar.gz';
  const github =
    process.platform === 'win32'
      ? `https://github.com/astral-sh/uv/releases/download/${UVVersion}/uv-x86_64-pc-windows-msvc.zip`
      : '';
  const archive = await download(
    asset,
    dir,
    archiveName,
    opts,
    (bytes) => report({ stage: '下载 uv', percent: Math.min(99, (100 * bytes) / asset.size) }),
    github ? [github, mirrored(github, opts.env)] : [],
  );
  const unpack = fs.mkdtempSync(path.join(dir, '.uv-'));
  try {
    await run(archiveTar(opts.env), ['-xf', archive, '-C', unpack], opts);
    for (const name of ['uv', 'uvx']) {
      const from = path.join(unpack, asset.dir, executableName(name));
      if (!fs.existsSync(from)) {
        if (name === 'uv') throw new Error(`uv 的压缩包里没有 ${asset.dir}/uv：包结构已变`);
        continue;
      }
      fs.chmodSync(from, 0o755);
      await renameDownload(from, path.join(dir, executableName(name)));
    }
  } finally {
    fs.rmSync(unpack, { recursive: true, force: true });
  }
  fs.rmSync(archive, { force: true });
  report({ stage: 'uv 已就绪', percent: 100 });
  return path.join(dir, executableName('uv'));
}

export function archiveTar(env: Record<string, string>): string {
  const windows = env.SystemRoot || env.windir;
  if (process.platform === 'win32' && windows) {
    const native = path.join(windows, 'System32', 'tar.exe');
    if (fs.existsSync(native)) return native;
  }
  return lookPath('tar', env.PATH || '/usr/bin:/bin');
}

export function ripgrepStatus(env: Record<string, string | undefined>): { ok: boolean; where: string } {
  const executable = findOptional('rg', env);
  return executable ? { ok: true, where: executable } : { ok: false, where: binDir(env) };
}

export async function ensureRipgrep(opts: InstallOptions): Promise<string> {
  const status = ripgrepStatus(opts.env);
  if (status.ok) return status.where;
  if (platformKey() !== 'win32/x64') throw new Error('请通过系统包管理器安装 ripgrep');
  const release = `ripgrep-${RipgrepVersion}-x86_64-pc-windows-msvc`;
  const asset = {
    url: `https://github.com/BurntSushi/ripgrep/releases/download/${RipgrepVersion}/${release}.zip`,
    size: 1_810_687,
    sha256: '124510b94b6baa3380d051fdf4650eaa80a302c876d611e9dba0b2e18d87493a',
  };
  const directory = requireBinDir(opts.env);
  const archive = await download(asset, directory, 'ripgrep.zip', opts, (bytes) =>
    opts.progress?.({ stage: '下载 ripgrep', percent: Math.min(99, (100 * bytes) / asset.size) }),
  );
  const unpack = fs.mkdtempSync(path.join(directory, '.ripgrep-'));
  const destination = path.join(directory, 'rg.exe');
  try {
    await run(archiveTar(opts.env), ['-xf', archive, '-C', unpack], opts);
    const executable = path.join(unpack, release, 'rg.exe');
    await run(executable, ['--version'], opts);
    await renameDownload(executable, destination);
    fs.rmSync(archive, { force: true });
    opts.progress?.({ stage: 'ripgrep 已就绪', percent: 100 });
    return destination;
  } finally {
    fs.rmSync(unpack, { recursive: true, force: true });
  }
}
