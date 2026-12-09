/**
 * 独立二进制前置工具安装：ffmpeg / ffprobe 与 uv。
 */
import fs from 'node:fs';
import path from 'node:path';
import { redactText } from '../diagnostics/redact';
import { lookPath } from '../envutil';
import { binDir, bundled, findOptional } from '../toolpath';
import { binaryFileName, extractBinariesFromZip, extractGzipBinary } from './archive';
import {
  type Asset,
  download,
  formatInstallError,
  type InstallOptions,
  platformKey,
  requireBinDir,
  run,
} from './download';

/** ffmpeg-static（eugeneware/ffmpeg-static）的不可变固定 release：含 libx264、aac、libmp3lame、libopus、libvpx。 */
export const FFmpegRelease = 'b6.1.1';

export interface FFmpegPlatformAssets {
  ffmpeg: Asset;
  ffprobe: Asset;
}

const ffmpegAssets: Record<string, FFmpegPlatformAssets> = {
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
  // Gyan.dev 6.1.1-essentials_build（GPL v3，含 libx264 / aac / libmp3lame / libopus / libvpx），同源不可变 release。
  'win32/x64': {
    ffmpeg: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffmpeg-win32-x64.gz`,
      sha256: '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77',
      size: 29581307,
    },
    ffprobe: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffprobe-win32-x64.gz`,
      sha256: 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d',
      size: 29521644,
    },
  },
  'linux/x64': {
    ffmpeg: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffmpeg-linux-x64.gz`,
      sha256: 'bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa',
      size: 29354986,
    },
    ffprobe: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffprobe-linux-x64.gz`,
      sha256: '25d9b6ccb05e3d9de9e04e31e2506d8dd7f9f0418981965ac6df12e8d3afd067',
      size: 29276839,
    },
  },
  'linux/arm64': {
    ffmpeg: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffmpeg-linux-arm64.gz`,
      sha256: '754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0',
      size: 25568691,
    },
    ffprobe: {
      url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffprobe-linux-arm64.gz`,
      sha256: '2ab6aba60ee84412dff9188720703376cb4e7aaf7e0b5e43aa8249f2acae5bf8',
      size: 25493573,
    },
  },
};

/** uv（astral-sh/uv）：给 Python 类工具建环境，它自己下载独立的 Python，不依赖系统 Python。 */
export const UVVersion = '0.13.1';

export type UVPlatformAsset = (Asset & { format: 'tar.gz'; dir: string }) | (Asset & { format: 'zip' });

const uvAssets: Record<string, UVPlatformAsset> = {
  'darwin/arm64': {
    format: 'tar.gz',
    url: `https://github.com/astral-sh/uv/releases/download/${UVVersion}/uv-aarch64-apple-darwin.tar.gz`,
    sha256: 'cfe454573412ff7380d15fc7dae5997ab53ffce72fce0a78e91ddbc84001acd2',
    size: 14280170,
    dir: 'uv-aarch64-apple-darwin',
  },
  'darwin/x64': {
    format: 'tar.gz',
    url: `https://github.com/astral-sh/uv/releases/download/${UVVersion}/uv-x86_64-apple-darwin.tar.gz`,
    sha256: 'bb7b805bdcf3d0bc8c74ceb94569e6b3e8aa35bd492acdbb9d46bf46d9d4ff6b',
    size: 17491796,
    dir: 'uv-x86_64-apple-darwin',
  },
  'win32/x64': {
    format: 'zip',
    url: `https://github.com/astral-sh/uv/releases/download/${UVVersion}/uv-x86_64-pc-windows-msvc.zip`,
    sha256: '3b2661a463a5baea7f5076ea2b25ab71d77f36a6c0d809e5350651792f80a672',
    size: 15308685,
  },
  'win32/arm64': {
    format: 'zip',
    url: `https://github.com/astral-sh/uv/releases/download/${UVVersion}/uv-aarch64-pc-windows-msvc.zip`,
    sha256: 'ec7846a5939b4654afee24f2d82bf6fde71bd7a6952d7748f1135ab301dd0a49',
    size: 15802989,
  },
  'linux/x64': {
    format: 'tar.gz',
    url: `https://github.com/astral-sh/uv/releases/download/${UVVersion}/uv-x86_64-unknown-linux-gnu.tar.gz`,
    sha256: 'eadd9d27c134ab5ac1ffd4473b97a741407f3ea238288f03121fc4deddf90220',
    size: 16738706,
    dir: 'uv-x86_64-unknown-linux-gnu',
  },
  'linux/arm64': {
    format: 'tar.gz',
    url: `https://github.com/astral-sh/uv/releases/download/${UVVersion}/uv-aarch64-unknown-linux-gnu.tar.gz`,
    sha256: '9041c73c99fdc5892cf128140beb354eca9231d502068cc36e6cb53a8e59ad14',
    size: 15838367,
    dir: 'uv-aarch64-unknown-linux-gnu',
  },
};

/** 按平台键（如 win32/x64）查询钉死的 ffmpeg / ffprobe 下载规格。 */
export function ffmpegAssetFor(key: string = platformKey()): FFmpegPlatformAssets | undefined {
  return ffmpegAssets[key];
}

/** 按平台键（如 win32/x64）查询钉死的 uv 下载规格。 */
export function uvAssetFor(key: string = platformKey()): UVPlatformAsset | undefined {
  return uvAssets[key];
}

/** ffmpeg 与 ffprobe 都能找到（自带、onset 下载的或 PATH 里的）。where 是 ffmpeg 的位置，缺时是将要装到的目录。 */
export function ffmpegStatus(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): { ok: boolean; where: string } {
  const ffmpeg = findOptional('ffmpeg', env, platform);
  const ffprobe = findOptional('ffprobe', env, platform);
  if (ffmpeg !== '' && ffprobe !== '') return { ok: true, where: ffmpeg };
  return { ok: false, where: binDir(env, platform) };
}

/** 装好 ffmpeg 与 ffprobe（已能找到就不动），返回 ffmpeg 的路径。 */
export async function ensureFFmpeg(opts: InstallOptions): Promise<string> {
  const report = opts.progress ?? (() => {});
  const foundFfmpeg = findOptional('ffmpeg', opts.env);
  const foundFfprobe = findOptional('ffprobe', opts.env);
  opts.output?.write(
    `[ffmpeg] check platform=${platformKey()} ffmpeg=${foundFfmpeg || 'missing'} ffprobe=${foundFfprobe || 'missing'} bin_dir=${binDir(opts.env) || 'none'}\n`,
  );
  const status = ffmpegStatus(opts.env);
  if (status.ok) {
    report({ stage: 'ffmpeg 已就绪', percent: 100 });
    return status.where;
  }
  const assets = ffmpegAssetFor();
  if (!assets) {
    opts.output?.write(
      `[ffmpeg] unsupported_platform platform=${platformKey()} PATH=${redactText(opts.env.PATH ?? '')}\n`,
    );
    throw new Error(`没有给 ${platformKey()} 准备 ffmpeg 的下载：请用系统的包管理器安装 ffmpeg（含 ffprobe）后重试`);
  }
  const dir = requireBinDir(opts.env);
  const total = assets.ffmpeg.size + assets.ffprobe.size;
  let base = 0;
  for (const name of ['ffmpeg', 'ffprobe'] as const) {
    const existing = bundled(name, opts.env);
    if (existing !== '') {
      opts.output?.write(`[ffmpeg] already_bundled name=${name} path=${existing}\n`);
      base += assets[name].size;
      continue;
    }
    const asset = assets[name];
    const offset = base;
    const archive = await download(asset, dir, name + '.gz', opts, (bytes) =>
      report({ stage: `下载 ${name}`, percent: Math.min(99, (100 * (offset + bytes)) / total) }),
    );
    const target = path.join(dir, binaryFileName(name));
    try {
      const { bytes } = extractGzipBinary(archive, target);
      fs.rmSync(archive, { force: true });
      opts.output?.write(`[ffmpeg] installed name=${name} target=${target} bytes=${bytes}\n`);
    } catch (err) {
      const phase = (err as { phase?: string })?.phase ?? 'extract';
      opts.output?.write(
        `[ffmpeg] install_error name=${name} phase=${phase} target=${target} error=${formatInstallError(err)}\n`,
      );
      if (err instanceof Error && err.stack) opts.output?.write(`${redactText(err.stack)}\n`);
      throw err;
    }
    base += asset.size;
  }
  fs.writeFileSync(path.join(dir, '.ffmpeg-release'), FFmpegRelease + '\n');
  report({ stage: 'ffmpeg 已就绪', percent: 100 });
  return path.join(dir, binaryFileName('ffmpeg'));
}

/** uv 能找到（onset 下载的或 PATH 里的）。 */
export function uvStatus(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): { ok: boolean; where: string } {
  const uv = findOptional('uv', env, platform);
  return uv !== '' ? { ok: true, where: uv } : { ok: false, where: binDir(env, platform) };
}

/** 装好 uv（已能找到就不动），返回它的路径。 */
export async function ensureUV(opts: InstallOptions): Promise<string> {
  const report = opts.progress ?? (() => {});
  opts.output?.write(
    `[uv] check platform=${platformKey()} uv=${findOptional('uv', opts.env) || 'missing'} bin_dir=${binDir(opts.env) || 'none'}\n`,
  );
  const status = uvStatus(opts.env);
  if (status.ok) {
    report({ stage: 'uv 已就绪', percent: 100 });
    return status.where;
  }
  const asset = uvAssetFor();
  if (!asset) {
    opts.output?.write(`[uv] unsupported_platform platform=${platformKey()}\n`);
    throw new Error(`没有给 ${platformKey()} 准备 uv 的下载：请按 https://docs.astral.sh/uv/ 安装 uv 后重试`);
  }
  const dir = requireBinDir(opts.env);
  const archiveName = asset.format === 'zip' ? 'uv.zip' : 'uv.tar.gz';
  const archive = await download(asset, dir, archiveName, opts, (bytes) =>
    report({ stage: '下载 uv', percent: Math.min(99, (100 * bytes) / asset.size) }),
  );
  if (asset.format === 'zip') {
    try {
      const written = extractBinariesFromZip(
        archive,
        [
          { name: binaryFileName('uv'), required: true },
          { name: binaryFileName('uvx'), required: false },
          { name: binaryFileName('uvw'), required: false },
        ],
        dir,
      );
      opts.output?.write(`[uv] installed dir=${dir} files=${Object.keys(written).join(',')}\n`);
    } catch (err) {
      opts.output?.write(`[uv] install_error phase=zip_extract dir=${dir} error=${formatInstallError(err)}\n`);
      if (err instanceof Error && err.stack) opts.output?.write(`${redactText(err.stack)}\n`);
      throw err;
    } finally {
      fs.rmSync(archive, { force: true });
    }
    report({ stage: 'uv 已就绪', percent: 100 });
    return path.join(dir, binaryFileName('uv'));
  }

  const unpack = fs.mkdtempSync(path.join(dir, '.uv-'));
  let phase = 'tar_extract';
  try {
    await run(lookPath('tar', opts.env.PATH || '/usr/bin:/bin'), ['-xzf', archive, '-C', unpack], opts);
    for (const name of ['uv', 'uvx']) {
      const from = path.join(unpack, asset.dir, name);
      if (!fs.existsSync(from)) {
        if (name === 'uv') throw new Error(`uv 的压缩包里没有 ${asset.dir}/uv：包结构已变`);
        continue;
      }
      phase = `chmod_${name}`;
      if (process.platform !== 'win32') fs.chmodSync(from, 0o755);
      phase = `rename_${name}`;
      fs.renameSync(from, path.join(dir, name));
    }
    opts.output?.write(`[uv] installed dir=${dir}\n`);
  } catch (err) {
    opts.output?.write(`[uv] install_error phase=${phase} dir=${dir} error=${formatInstallError(err)}\n`);
    if (err instanceof Error && err.stack) opts.output?.write(`${redactText(err.stack)}\n`);
    throw err;
  } finally {
    fs.rmSync(unpack, { recursive: true, force: true });
    fs.rmSync(archive, { force: true });
  }
  report({ stage: 'uv 已就绪', percent: 100 });
  return path.join(dir, binaryFileName('uv'));
}
