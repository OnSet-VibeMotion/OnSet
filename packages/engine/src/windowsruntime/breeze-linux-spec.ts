/**
 * Linux (linux/x64) 本机 Breeze TTS 2 固定资源规格、路径与就绪校验。
 */
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../envutil';
import { atomicWrite } from '../fsutil';
import type { Asset } from '../toolinstall/download';
import { HFEndpointEnv } from '../toolinstall/models';
import { BreezeModelBytes, BreezeModelSHA256, BreezeWindowsVersion } from './breeze';
import adapter from './breeze-adapter.cjs.tmpl';
import { type BreezeBackend, parseBreezeBackend } from './breeze-cuda';

export const BreezeLinuxVersion = BreezeWindowsVersion;
export const BreezeModelRevision = '73ce4162f6cce370dd533c6782b772135c1b2a8e';

export const LinuxBreezeCudaBinAsset: Asset = {
  url: `https://github.com/0xShug0/audio.cpp/releases/download/v${BreezeLinuxVersion}/audio-v${BreezeLinuxVersion}-bin-ubuntu-x64-cuda12.8-colab.tar.gz`,
  sha256: '5b6708aa781a8a7b08d506abc6104ff9e642cb33c4271c768e81205c4c8df686',
  size: 229825141,
};

export const LinuxBreezeCudaRtAsset: Asset = {
  url: `https://github.com/0xShug0/audio.cpp/releases/download/v${BreezeLinuxVersion}/audio-v${BreezeLinuxVersion}-cudart-ubuntu-x64-cuda12.8.tar.gz`,
  sha256: '48ab6515a4a924c128309bdeebed10c8e6a647f0399e66d46c986c6ba4e7c50f',
  size: 787014404,
};

export const LinuxBreezeCpuBinAsset: Asset = {
  url: `https://github.com/0xShug0/audio.cpp/releases/download/v${BreezeLinuxVersion}/audio-v${BreezeLinuxVersion}-bin-ubuntu-x64-cpu-portable.tar.gz`,
  sha256: '02756c556d78ccca8040cab6fbc6c7bf57d4f6ed70fe534e8a9e846bab464687',
  size: 70154506,
};

export const LinuxCudaRuntimeFiles = [
  'audiocpp_server',
  'libcudart.so.12',
  'libcublas.so.12',
  'libcublasLt.so.12',
  'libcufft.so.11',
] as const;

export const LinuxCpuRuntimeFiles = [
  'audiocpp_cli',
  'libggml.so.0',
  'libggml-base.so.0',
  'libggml-cpu-x64.so',
] as const;

export function linuxResourceRoot(env: Record<string, string | undefined>): string {
  return env.ONSET_BREEZE_HOME || (env.ONSET_BIN_DIR ? path.dirname(env.ONSET_BIN_DIR) : dataDir(env, 'linux'));
}

export function linuxBreezeRuntimeDir(home: string, backend: BreezeBackend): string {
  return path.join(home, 'tools', 'audio-cpp', `v${BreezeLinuxVersion}-${backend}`);
}

export function linuxBreezeRequiredFiles(backend: BreezeBackend): readonly string[] {
  return backend === 'cuda' ? LinuxCudaRuntimeFiles : LinuxCpuRuntimeFiles;
}

export function linuxBreezePaths(env: Record<string, string | undefined>) {
  const home = linuxResourceRoot(env);
  const binDir = env.ONSET_BIN_DIR || path.join(home, 'bin');
  return {
    home,
    binDir,
    bin: path.join(binDir, 'breeze-tts'),
    adapter: path.join(binDir, 'breeze-tts.cjs'),
    model: path.join(home, 'models', 'Breeze-TTS-2-GGUF', 'breeze-tts-2-q8_0.gguf'),
    marker: path.join(home, 'tools', 'breeze', 'install.json'),
    downloads: path.join(home, 'downloads'),
  };
}

/** 构造 Breeze Q8_0 GGUF 或随附许可文件的下载地址，优先遵循 ONSET_HF_ENDPOINT 与 HF_ENDPOINT。 */
export function breezeModelUrl(env: Record<string, string | undefined>, file = 'breeze-tts-2-q8_0.gguf'): string {
  const origin = (env[HFEndpointEnv] || env.HF_ENDPOINT || 'https://huggingface.co').trim().replace(/\/+$/, '');
  return `${origin}/audio-cpp/audio.cpp-gguf/resolve/${BreezeModelRevision}/Breeze-TTS-2-GGUF/${file}`;
}

function isExecutableFile(file: string): boolean {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size === 0) return false;
  if (process.platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
  return true;
}

/**
 * 校验 Linux x64 Breeze 就绪状态：必须核验 install.json、Q8_0 模型大小与 mtime、
 * 可执行 shim 与适配器、对应后端的全部必需二进制/动态库文件与 synthesis_verified。
 */
export function linuxBreezeStatus(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): { ok: boolean; where: string; backend?: BreezeBackend } {
  const paths = linuxBreezePaths(env);
  if (platform !== 'linux' || arch !== 'x64' || !paths.home) return { ok: false, where: paths.home };
  let requested: ReturnType<typeof parseBreezeBackend>;
  try {
    requested = parseBreezeBackend(env);
  } catch {
    return { ok: false, where: paths.marker };
  }
  try {
    const marker = JSON.parse(fs.readFileSync(paths.marker, 'utf8'));
    const backend: BreezeBackend | undefined =
      marker.backend === 'cuda' || marker.backend === 'cpu' ? marker.backend : undefined;
    if (!backend) return { ok: false, where: paths.marker };
    if (requested !== 'auto' && backend !== requested) return { ok: false, where: paths.marker };
    const model = fs.statSync(paths.model);
    if (
      marker.runtime_version !== BreezeLinuxVersion ||
      marker.model_sha256 !== BreezeModelSHA256 ||
      marker.synthesis_verified !== true ||
      model.size !== BreezeModelBytes ||
      model.mtimeMs !== marker.model_mtime_ms
    ) {
      return { ok: false, where: paths.model };
    }
    if (!isExecutableFile(paths.bin)) return { ok: false, where: paths.bin };
    const adapterStat = fs.statSync(paths.adapter);
    if (!adapterStat.isFile() || adapterStat.size === 0) return { ok: false, where: paths.adapter };

    const runtimeDir = linuxBreezeRuntimeDir(paths.home, backend);
    const required = linuxBreezeRequiredFiles(backend);
    for (const [index, name] of required.entries()) {
      const file = path.join(runtimeDir, name);
      const stat = fs.statSync(file);
      const recorded = marker.runtime_files?.[name];
      if (!stat.isFile() || !recorded || stat.size !== recorded.size || stat.mtimeMs !== recorded.mtime_ms) {
        return { ok: false, where: file };
      }
      if (index === 0 && process.platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    }
    return { ok: true, where: paths.bin, backend };
  } catch {
    return { ok: false, where: paths.model };
  }
}

const shQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** 写出 POSIX 可执行 shim（0o755）与跨平台 breeze-tts.cjs 适配器。 */
export function writeLinuxBreezeAdapter(
  env: Record<string, string | undefined>,
  execPath: string = process.execPath,
): string {
  const paths = linuxBreezePaths(env);
  atomicWrite(paths.adapter, adapter, 0o644);
  const shim = [
    '#!/usr/bin/env sh',
    '# 由 onset setup 写出：Linux 本机 Breeze TTS 2 适配器。',
    `if [ -z "\${ONSET_BREEZE_HOME:-}" ]; then export ONSET_BREEZE_HOME=${shQuote(paths.home)}; fi`,
    `r=${shQuote(execPath)}`,
    `if [ -x "$r" ]; then ELECTRON_RUN_AS_NODE=1 exec "$r" ${shQuote(paths.adapter)} "$@"; fi`,
    `exec node ${shQuote(paths.adapter)} "$@"`,
    '',
  ].join('\n');
  atomicWrite(paths.bin, shim, 0o755);
  return paths.bin;
}
