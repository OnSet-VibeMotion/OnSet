/**
 * Linux Breeze TTS 2 后端选择与 NVIDIA CUDA 自动探测。
 */
import { type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { lookPath } from '../envutil';

/** 显式覆盖 Linux Breeze 后端：auto（默认，有可用 CUDA 用 cuda，否则回退 cpu）、cuda 或 cpu。 */
export const BreezeBackendEnv = 'ONSET_BREEZE_BACKEND';

export type BreezeBackend = 'cuda' | 'cpu';
export type BreezeBackendPreference = 'auto' | BreezeBackend;

/** CUDA 12 兼容的 Linux NVIDIA 驱动最低主版本号（CUDA 12.x Minor Version Compatibility 需要 >= 525.60.13）。 */
export const MinLinuxCudaDriverMajor = 525;

export interface LinuxCudaDetection {
  available: boolean;
  gpuName?: string;
  driverVersion?: string;
  reason?: string;
}

export interface LinuxCudaProbe {
  existsSync?: (file: string) => boolean;
  lookPath?: (name: string, envPath: string, platform?: NodeJS.Platform) => string;
  spawnSync?: (
    command: string,
    args: readonly string[],
    options: SpawnSyncOptionsWithStringEncoding,
  ) => Pick<SpawnSyncReturns<string>, 'status' | 'stdout' | 'stderr' | 'error'>;
}

/** 解析 ONSET_BREEZE_BACKEND：缺省或空串为 auto，非法取值抛出清晰错误。 */
export function parseBreezeBackend(env: Record<string, string | undefined>): BreezeBackendPreference {
  const raw = (env[BreezeBackendEnv] ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'auto') return 'auto';
  if (raw === 'cuda' || raw === 'cpu') return raw;
  throw new Error(`无效的 ${BreezeBackendEnv}: ${env[BreezeBackendEnv]}（可选：auto cuda cpu）`);
}

/**
 * 探测 Linux 本机 NVIDIA GPU 与驱动就绪度：
 * 1. 检查 /dev/nvidiactl 或 WSL2 /dev/dxg 设备节点（无 GPU 透传时快速返回不可用）；
 * 2. 运行 nvidia-smi 查询 GPU 名称与驱动版本，确认驱动主版本 >= 525（支持 CUDA 12）。
 */
export function detectLinuxCuda(
  env: Record<string, string | undefined>,
  probe: LinuxCudaProbe = {},
): LinuxCudaDetection {
  const exists = probe.existsSync ?? fs.existsSync;
  const findBin = probe.lookPath ?? lookPath;
  const exec = probe.spawnSync ?? spawnSync;

  if (!exists('/dev/nvidiactl') && !exists('/dev/dxg')) {
    return { available: false, reason: '未检测到 NVIDIA 设备节点（/dev/nvidiactl 或 /dev/dxg）' };
  }

  let nvidiaSmi = '';
  try {
    nvidiaSmi = findBin('nvidia-smi', env.PATH ?? '', 'linux');
  } catch {
    if (exists('/usr/bin/nvidia-smi')) nvidiaSmi = '/usr/bin/nvidia-smi';
  }
  if (!nvidiaSmi) {
    return { available: false, reason: '未找到 nvidia-smi，无法确认 NVIDIA CUDA 驱动状态' };
  }

  const ran = exec(nvidiaSmi, ['--query-gpu=name,driver_version', '--format=csv,noheader'], {
    encoding: 'utf8',
    timeout: 5000,
    env: env as NodeJS.ProcessEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (ran.error || ran.status !== 0) {
    const detail = (ran.stderr || ran.error?.message || '').trim().split('\n')[0] || '退出码 ' + String(ran.status);
    return { available: false, reason: `nvidia-smi 不可用（${detail}）` };
  }

  const firstLine = (ran.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) {
    return { available: false, reason: 'nvidia-smi 未返回可用 NVIDIA GPU' };
  }

  const parts = firstLine.split(',').map((part) => part.trim());
  const gpuName = parts[0] || 'NVIDIA GPU';
  const driverVersion = parts[1] || '';
  const majorMatch = /^(\d+)/.exec(driverVersion);
  const major = majorMatch ? Number.parseInt(majorMatch[1], 10) : Number.NaN;
  if (!Number.isFinite(major) || major < MinLinuxCudaDriverMajor) {
    return {
      available: false,
      gpuName,
      driverVersion: driverVersion || undefined,
      reason: `NVIDIA 驱动版本过低（${driverVersion || '未知'}，CUDA 12 需要 >= ${MinLinuxCudaDriverMajor}）`,
    };
  }

  return { available: true, gpuName, driverVersion };
}

/** 综合环境变量与硬件探测，决定 Linux Breeze 要准备的目标后端。 */
export function selectLinuxBreezeBackend(
  env: Record<string, string | undefined>,
  probe?: LinuxCudaProbe,
): { requested: BreezeBackendPreference; selected: BreezeBackend; cuda?: LinuxCudaDetection } {
  const requested = parseBreezeBackend(env);
  if (requested === 'cuda' || requested === 'cpu') {
    return { requested, selected: requested };
  }
  const cuda = detectLinuxCuda(env, probe);
  return { requested: 'auto', selected: cuda.available ? 'cuda' : 'cpu', cuda };
}
