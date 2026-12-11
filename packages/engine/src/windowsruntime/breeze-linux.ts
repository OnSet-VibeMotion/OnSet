/**
 * Linux (linux/x64) 本机 Breeze TTS 2 安装器（纯 Node.js，零 Python 依赖）与跨平台调度入口。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, removeTree } from '../fsutil';
import { marshal, marshalIndent } from '../gojson';
import { lockFile } from '../hyperframes/cli';
import { abortReason, start } from '../procgroup';
import { type Asset, download, type InstallOptions, sha256File } from '../toolinstall/download';
import { extractTarGzSafe } from '../toolinstall/tar';
import { nodeCommand } from '../toolpath';
import { BreezeModelBytes, BreezeModelSHA256, ensureWindowsBreeze, windowsBreezeStatus } from './breeze';
import { type BreezeBackend, BreezeBackendEnv, type LinuxCudaProbe, selectLinuxBreezeBackend } from './breeze-cuda';
import {
  BreezeLinuxVersion,
  breezeModelUrl,
  LinuxBreezeCpuBinAsset,
  LinuxBreezeCudaBinAsset,
  LinuxBreezeCudaRtAsset,
  linuxBreezePaths,
  linuxBreezeRequiredFiles,
  linuxBreezeRuntimeDir,
  linuxBreezeStatus,
  writeLinuxBreezeAdapter,
} from './breeze-linux-spec';

export * from './breeze-linux-spec';

export interface LinuxBreezeInstallHooks {
  platform?: NodeJS.Platform;
  arch?: string;
  cudaProbe?: LinuxCudaProbe;
  prepareModel?: (paths: ReturnType<typeof linuxBreezePaths>, opts: InstallOptions) => Promise<void>;
  prepareRuntime?: (
    backend: BreezeBackend,
    paths: ReturnType<typeof linuxBreezePaths>,
    opts: InstallOptions,
  ) => Promise<{ runtimeDir: string; bytes: number }>;
  runSelfCheck?: (
    backend: BreezeBackend,
    paths: ReturnType<typeof linuxBreezePaths>,
    opts: InstallOptions,
  ) => Promise<string>;
}

async function ensureVerifiedFile(
  asset: Asset,
  target: string,
  opts: InstallOptions,
  onBytes: (bytes: number) => void,
): Promise<string> {
  if (fs.existsSync(target) && fs.statSync(target).size === asset.size) {
    if ((await sha256File(target)) === asset.sha256) {
      onBytes(asset.size);
      opts.output?.write(`[breeze] reused verified ${path.basename(target)} (${asset.size} bytes)\n`);
      return target;
    }
  }
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const got = await download(asset, dir, path.basename(target) + '.download', opts, onBytes);
  fs.renameSync(got, target);
  return target;
}

async function prepareLinuxBackendRuntime(
  backend: BreezeBackend,
  paths: ReturnType<typeof linuxBreezePaths>,
  opts: InstallOptions,
  progressBase: number,
  progressTotal: number,
  stageLabel: string,
): Promise<{ runtimeDir: string; bytes: number }> {
  const archives: Array<{ name: string; asset: Asset }> =
    backend === 'cuda'
      ? [
          { name: path.basename(LinuxBreezeCudaBinAsset.url), asset: LinuxBreezeCudaBinAsset },
          { name: path.basename(LinuxBreezeCudaRtAsset.url), asset: LinuxBreezeCudaRtAsset },
        ]
      : [{ name: path.basename(LinuxBreezeCpuBinAsset.url), asset: LinuxBreezeCpuBinAsset }];

  let doneBytes = 0;
  const archivePaths: string[] = [];
  for (const item of archives) {
    const offset = progressBase + doneBytes;
    const file = await ensureVerifiedFile(item.asset, path.join(paths.downloads, item.name), opts, (bytes) =>
      opts.progress?.({
        stage: stageLabel,
        percent: Math.min(92, Math.trunc(((offset + bytes) / progressTotal) * 92)),
        bytes: offset + bytes,
      }),
    );
    archivePaths.push(file);
    doneBytes += item.asset.size;
  }

  const runtimeDir = linuxBreezeRuntimeDir(paths.home, backend);
  const parentDir = path.dirname(runtimeDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parentDir, `.breeze-${backend}-`));
  try {
    opts.progress?.({ stage: `解压 Linux Breeze ${backend.toUpperCase()} 运行时`, percent: 93 });
    for (const archive of archivePaths) {
      await extractTarGzSafe(archive, staging, {
        filter: (rel) => !rel.startsWith('tools/'),
        signal: opts.signal,
      });
    }
    const required = linuxBreezeRequiredFiles(backend);
    for (const [index, name] of required.entries()) {
      const file = path.join(staging, name);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile() || fs.statSync(file).size === 0) {
        throw new Error(`Linux Breeze ${backend} 运行时缺少必需文件 ${name}：包结构可能已变`);
      }
      if (index === 0 && process.platform !== 'win32') fs.chmodSync(file, 0o755);
    }
    removeTree(runtimeDir);
    fs.renameSync(staging, runtimeDir);
  } finally {
    removeTree(staging);
  }
  return { runtimeDir, bytes: doneBytes };
}

async function runLinuxSelfCheck(
  backend: BreezeBackend,
  paths: ReturnType<typeof linuxBreezePaths>,
  opts: InstallOptions,
): Promise<string> {
  const testOutput = path.join(
    paths.home,
    'tools',
    'breeze',
    `setup-audition-${backend}-${process.pid}-${Date.now()}.wav`,
  );
  fs.mkdirSync(path.dirname(testOutput), { recursive: true });
  const command = nodeCommand(paths.adapter, [
    '--backend',
    backend,
    '--text',
    '你好，这是本机语音合成测试。',
    '--instruct',
    '清晰自然的中文旁白。',
    '--cfg_scale',
    '4',
    '--max_tokens',
    '180',
    '--output',
    testOutput,
  ]);
  const proc = await start(command.file, command.args, {
    env: { ...opts.env, ...command.env, ONSET_BREEZE_HOME: paths.home, [BreezeBackendEnv]: backend },
    signal: opts.signal,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderrTail = '';
  proc.child.stdout!.on('data', (data) => opts.output?.write(data.toString('utf8')));
  proc.child.stderr!.on('data', (data) => {
    const text = data.toString('utf8');
    stderrTail = (stderrTail + text).slice(-4000);
    opts.output?.write(text);
  });
  try {
    await proc.wait();
  } catch (err) {
    fs.rmSync(testOutput, { force: true });
    throw new Error(
      `Linux Breeze ${backend.toUpperCase()} 合成自检失败：${stderrTail.trim() || (err as Error).message}`,
      {
        cause: err,
      },
    );
  }
  const wav = fs.readFileSync(testOutput);
  if (
    wav.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    wav.subarray(8, 12).toString('ascii') !== 'WAVE' ||
    wav.length < 4800
  ) {
    fs.rmSync(testOutput, { force: true });
    throw new Error(`Linux Breeze ${backend.toUpperCase()} 合成自检没有生成有效 WAV`);
  }
  return testOutput;
}

/** 在 Linux x64 上安装并验证 Breeze TTS 2（自动探测 CUDA 并在 auto 模式下优雅回退 CPU）。 */
export async function ensureLinuxBreeze(opts: InstallOptions, hooks: LinuxBreezeInstallHooks = {}): Promise<string> {
  const platform = hooks.platform ?? process.platform;
  const arch = hooks.arch ?? process.arch;
  if (platform !== 'linux' || arch !== 'x64') {
    throw new Error(`Linux Breeze 安装器仅支持 linux/x64（当前 ${platform}/${arch}）`);
  }
  const paths = linuxBreezePaths(opts.env);
  if (!paths.home) throw new Error('无法确定 Linux Breeze 的安装目录：环境里没有 HOME');
  if (linuxBreezeStatus(opts.env, platform, arch).ok) return paths.bin;
  fs.mkdirSync(path.dirname(paths.marker), { recursive: true });
  const unlock = await lockFile(paths.marker + '.lock', opts.signal);
  try {
    if (linuxBreezeStatus(opts.env, platform, arch).ok) return paths.bin;
    const plan = selectLinuxBreezeBackend(opts.env, hooks.cudaProbe);
    opts.output?.write(
      `[breeze] linux_plan requested=${plan.requested} selected=${plan.selected} cuda=${plan.cuda ? marshal(plan.cuda) : 'forced'}\n`,
    );

    const initialRuntimeBytes =
      plan.selected === 'cuda'
        ? LinuxBreezeCudaBinAsset.size + LinuxBreezeCudaRtAsset.size
        : LinuxBreezeCpuBinAsset.size;
    const totalBytes = BreezeModelBytes + initialRuntimeBytes;
    const stagePrefix =
      plan.selected === 'cuda'
        ? '下载并校验 Linux Breeze CUDA 12.8 与 Q8 模型（约 6.1 GB）'
        : '下载并校验 Linux Breeze CPU 与 Q8 模型（约 5.1 GB）';
    opts.progress?.({ stage: stagePrefix, percent: 0, indeterminate: true });

    if (hooks.prepareModel) {
      await hooks.prepareModel(paths, opts);
    } else {
      const modelAsset: Asset = { url: breezeModelUrl(opts.env), sha256: BreezeModelSHA256, size: BreezeModelBytes };
      await ensureVerifiedFile(modelAsset, paths.model, opts, (bytes) =>
        opts.progress?.({ stage: stagePrefix, percent: Math.min(92, Math.trunc((bytes / totalBytes) * 92)), bytes }),
      );
    }

    const prepareRt = (backend: BreezeBackend, base: number, total: number, label: string) =>
      hooks.prepareRuntime
        ? hooks.prepareRuntime(backend, paths, opts)
        : prepareLinuxBackendRuntime(backend, paths, opts, base, total, label);
    const selfCheck = (backend: BreezeBackend) =>
      hooks.runSelfCheck ? hooks.runSelfCheck(backend, paths, opts) : runLinuxSelfCheck(backend, paths, opts);

    let activeBackend: BreezeBackend = plan.selected;
    let runtime: { runtimeDir: string; bytes: number };
    let testOutput: string;
    try {
      runtime = await prepareRt(activeBackend, BreezeModelBytes, totalBytes, stagePrefix);
      writeLinuxBreezeAdapter(opts.env);
      opts.progress?.({ stage: `实测 Linux Breeze ${activeBackend.toUpperCase()} 合成`, percent: 95 });
      testOutput = await selfCheck(activeBackend);
    } catch (err) {
      if (opts.signal?.aborted) throw abortReason(opts.signal);
      if (plan.requested === 'auto' && activeBackend === 'cuda') {
        opts.output?.write(`[breeze] cuda_fallback reason=${(err as Error).message}\n`);
        opts.progress?.({
          stage: 'CUDA 准备或自检失败，自动回退到 Linux CPU（cpu-portable）',
          percent: 95,
          indeterminate: true,
        });
        activeBackend = 'cpu';
        runtime = await prepareRt(
          'cpu',
          BreezeModelBytes,
          BreezeModelBytes + LinuxBreezeCpuBinAsset.size,
          '下载并校验 Linux Breeze CPU 运行时（回退）',
        );
        writeLinuxBreezeAdapter(opts.env);
        opts.progress?.({ stage: '实测 Linux Breeze CPU 合成', percent: 97 });
        testOutput = await selfCheck('cpu');
      } else if (plan.requested === 'cuda') {
        throw new Error(
          `${(err as Error).message}。请检查 NVIDIA 驱动与 CUDA 12.8 兼容性，或设置 ${BreezeBackendEnv}=cpu 改用 CPU 推理`,
          { cause: err },
        );
      } else {
        throw err;
      }
    }

    const required = linuxBreezeRequiredFiles(activeBackend);
    const files = Object.fromEntries(
      required.map((name) => {
        const stat = fs.statSync(path.join(runtime.runtimeDir, name));
        return [name, { size: stat.size, mtime_ms: stat.mtimeMs }];
      }),
    );
    atomicWrite(
      paths.marker,
      marshalIndent({
        runtime_version: BreezeLinuxVersion,
        model_sha256: BreezeModelSHA256,
        model_mtime_ms: fs.statSync(paths.model).mtimeMs,
        runtime_files: files,
        backend: activeBackend,
        synthesis_verified: true,
        verified_at: new Date().toISOString(),
        audition: testOutput,
      }) + '\n',
    );
    opts.progress?.({ stage: `Linux Breeze ${activeBackend.toUpperCase()} 已就绪`, percent: 100 });
    return paths.bin;
  } finally {
    unlock();
  }
}

/** 跨平台原生 Breeze 状态检查（win32/x64 与 linux/x64）。 */
export function nativeBreezeStatus(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): { ok: boolean; where: string; backend?: BreezeBackend } {
  if (platform === 'win32') return windowsBreezeStatus(env, platform);
  if (platform === 'linux') return linuxBreezeStatus(env, platform, arch);
  return { ok: false, where: '' };
}

/** 跨平台原生 Breeze 安装入口（win32/x64 与 linux/x64）。 */
export async function ensureNativeBreeze(opts: InstallOptions): Promise<string> {
  if (process.platform === 'win32') return ensureWindowsBreeze(opts);
  if (process.platform === 'linux') return ensureLinuxBreeze(opts);
  throw new Error(`Native Breeze 安装器不支持 ${process.platform}/${process.arch}`);
}
