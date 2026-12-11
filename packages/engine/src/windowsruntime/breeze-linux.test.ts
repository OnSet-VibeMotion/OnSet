import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { breezeTTSProvider, childEnvironment, defaultTTSProvider, newConfig } from '../config';
import { toolStatus, toolSupported } from '../toolinstall';
import { designStatus } from '../voice';
import { BreezeModelBytes, BreezeModelSHA256 } from './breeze';
import { BreezeBackendEnv, detectLinuxCuda, parseBreezeBackend, selectLinuxBreezeBackend } from './breeze-cuda';
import {
  BreezeLinuxVersion,
  breezeModelUrl,
  ensureLinuxBreeze,
  LinuxCpuRuntimeFiles,
  LinuxCudaRuntimeFiles,
  linuxBreezePaths,
  linuxBreezeRequiredFiles,
  linuxBreezeRuntimeDir,
  linuxBreezeStatus,
  nativeBreezeStatus,
  writeLinuxBreezeAdapter,
} from './breeze-linux';

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-breeze-linux-'));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function seedVerifiedLinuxBreeze(home: string, backend: 'cuda' | 'cpu') {
  const env = { ONSET_BREEZE_HOME: home };
  const p = linuxBreezePaths(env);
  writeLinuxBreezeAdapter(env);
  const runtimeDir = linuxBreezeRuntimeDir(p.home, backend);
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(path.dirname(p.marker), { recursive: true });
  fs.mkdirSync(path.dirname(p.model), { recursive: true });
  fs.writeFileSync(p.model, 'stub');
  const required = linuxBreezeRequiredFiles(backend);
  const runtimeFiles = Object.fromEntries(
    required.map((name, idx) => {
      const file = path.join(runtimeDir, name);
      fs.writeFileSync(file, 'fixture', { mode: idx === 0 ? 0o755 : 0o644 });
      if (process.platform !== 'win32') fs.chmodSync(file, idx === 0 ? 0o755 : 0o644);
      const stat = fs.statSync(file);
      return [name, { size: stat.size, mtime_ms: stat.mtimeMs }];
    }),
  );
  fs.writeFileSync(
    p.marker,
    JSON.stringify({
      runtime_version: BreezeLinuxVersion,
      model_sha256: BreezeModelSHA256,
      model_mtime_ms: 456,
      synthesis_verified: true,
      backend,
      runtime_files: runtimeFiles,
    }),
  );
  return { env, p, runtimeDir };
}

describe('providers platform resolution for Breeze TTS 2', () => {
  it('resolves darwin/arm64 -> mlx-audio, win32/x64 & linux/x64 -> native-breeze, and rejects unsupported arches', () => {
    const mac = breezeTTSProvider('darwin');
    expect(mac.command).toBe('mlx_audio.tts.generate');
    expect(mac.install.kind).toBe('uv-tool');
    expect(mac.model?.repo).toBe('mlx-community/Breeze-TTS-2-mlx-8bit');
    expect(toolSupported(mac.install, 'darwin', 'arm64')).toBe(true);
    expect(toolSupported(mac.install, 'darwin', 'x64')).toBe(false);

    const win = breezeTTSProvider('win32');
    expect(win.command).toBe('breeze-tts');
    expect(win.install.kind).toBe('native-breeze');
    expect(win.model).toBeUndefined();
    expect(toolSupported(win.install, 'win32', 'x64')).toBe(true);

    const linux = breezeTTSProvider('linux');
    expect(linux.command).toBe('breeze-tts');
    expect(linux.install.kind).toBe('native-breeze');
    expect(linux.model).toBeUndefined();
    expect(linux.name).toContain('Linux');
    expect(toolSupported(linux.install, 'linux', 'x64')).toBe(true);
    expect(toolSupported(linux.install, 'linux', 'arm64')).toBe(false);
    expect(toolSupported(linux.install, 'darwin', 'x64')).toBe(false);

    // 默认 TTS 保持既有平台约定。
    expect(defaultTTSProvider('darwin', 'arm64')).toBe('breeze');
    expect(defaultTTSProvider('linux', 'x64')).toBe('minimax');
    expect(defaultTTSProvider('win32', 'x64')).toBe('minimax');
  });

  it('forwards ONSET_BREEZE_BACKEND and derives ONSET_BREEZE_HOME from XDG_DATA_HOME in safe mode', () => {
    const cfg = newConfig({ orchestrator: 'claude', renderer: 'claude', ttsProvider: 'breeze' });
    const env = childEnvironment(
      cfg,
      { HOME: '/tmp/h', XDG_DATA_HOME: '/tmp/xdg', PATH: '/usr/bin', [BreezeBackendEnv]: 'cpu' },
      false,
    );
    expect(env[BreezeBackendEnv]).toBe('cpu');
    expect(env.ONSET_BREEZE_HOME).toBe(path.join('/tmp/xdg', 'onset'));
    // 显式 ONSET_BREEZE_HOME 优先保留。
    const explicit = childEnvironment(
      cfg,
      { HOME: '/tmp/h', XDG_DATA_HOME: '/tmp/xdg', ONSET_BREEZE_HOME: '/custom/breeze', PATH: '/usr/bin' },
      false,
    );
    expect(explicit.ONSET_BREEZE_HOME).toBe('/custom/breeze');
  });
});

describe('Linux CUDA auto-detection and backend selection', () => {
  it('detects NVIDIA GPU when /dev/nvidiactl or WSL2 /dev/dxg and nvidia-smi report driver >= 525', () => {
    const res = detectLinuxCuda(
      { PATH: '/usr/bin' },
      {
        existsSync: (f) => f === '/dev/nvidiactl',
        lookPath: () => '/usr/bin/nvidia-smi',
        spawnSync: () => ({ status: 0, stdout: 'NVIDIA GeForce RTX 4090, 570.86.16\n', stderr: '', error: undefined }),
      },
    );
    expect(res).toEqual({ available: true, gpuName: 'NVIDIA GeForce RTX 4090', driverVersion: '570.86.16' });

    const wsl = detectLinuxCuda(
      { PATH: '/usr/bin' },
      {
        existsSync: (f) => f === '/dev/dxg',
        lookPath: () => '/usr/bin/nvidia-smi',
        spawnSync: () => ({ status: 0, stdout: 'NVIDIA GeForce RTX 4070, 560.70\n', stderr: '', error: undefined }),
      },
    );
    expect(wsl).toEqual({ available: true, gpuName: 'NVIDIA GeForce RTX 4070', driverVersion: '560.70' });
  });

  it('falls back to unavailable when /dev/nvidiactl is absent, nvidia-smi fails, or driver is too old', () => {
    expect(detectLinuxCuda({}, { existsSync: () => false }).available).toBe(false);

    const noSmi = detectLinuxCuda(
      {},
      {
        existsSync: (f) => f === '/dev/nvidiactl',
        lookPath: () => {
          throw new Error('not found');
        },
      },
    );
    expect(noSmi.available).toBe(false);
    expect(noSmi.reason).toContain('nvidia-smi');

    const failedSmi = detectLinuxCuda(
      {},
      {
        existsSync: (f) => f === '/dev/nvidiactl',
        lookPath: () => '/usr/bin/nvidia-smi',
        spawnSync: () => ({ status: 9, stdout: '', stderr: 'Failed to initialize NVML', error: undefined }),
      },
    );
    expect(failedSmi.available).toBe(false);
    expect(failedSmi.reason).toContain('NVML');

    const oldDriver = detectLinuxCuda(
      {},
      {
        existsSync: (f) => f === '/dev/nvidiactl',
        lookPath: () => '/usr/bin/nvidia-smi',
        spawnSync: () => ({ status: 0, stdout: 'Tesla T4, 515.65.01\n', stderr: '', error: undefined }),
      },
    );
    expect(oldDriver.available).toBe(false);
    expect(oldDriver.reason).toContain('515.65.01');
  });

  it('honors ONSET_BREEZE_BACKEND=auto|cuda|cpu and rejects unknown values', () => {
    expect(parseBreezeBackend({})).toBe('auto');
    expect(parseBreezeBackend({ [BreezeBackendEnv]: 'AUTO' })).toBe('auto');
    expect(parseBreezeBackend({ [BreezeBackendEnv]: 'cuda' })).toBe('cuda');
    expect(parseBreezeBackend({ [BreezeBackendEnv]: 'CPU' })).toBe('cpu');
    expect(() => parseBreezeBackend({ [BreezeBackendEnv]: 'rocm' })).toThrow(BreezeBackendEnv);

    expect(selectLinuxBreezeBackend({ [BreezeBackendEnv]: 'cpu' })).toEqual({ requested: 'cpu', selected: 'cpu' });
    expect(selectLinuxBreezeBackend({ [BreezeBackendEnv]: 'cuda' })).toEqual({ requested: 'cuda', selected: 'cuda' });
    expect(selectLinuxBreezeBackend({}, { existsSync: () => false })).toMatchObject({
      requested: 'auto',
      selected: 'cpu',
    });
    expect(
      selectLinuxBreezeBackend(
        {},
        {
          existsSync: (f) => f === '/dev/nvidiactl',
          lookPath: () => '/usr/bin/nvidia-smi',
          spawnSync: () => ({ status: 0, stdout: 'RTX 4080, 560.35.03\n', stderr: '', error: undefined }),
        },
      ),
    ).toMatchObject({ requested: 'auto', selected: 'cuda' });
  });
});

describe('Linux native-breeze status, marker validation, and model URL', () => {
  it('validates CUDA & CPU installs, rejects tampered/missing files, and enforces backend mismatch', () => {
    const home = makeTempHome();
    const { env, p, runtimeDir } = seedVerifiedLinuxBreeze(home, 'cuda');
    let modelSize = BreezeModelBytes;
    const realStat = fs.statSync;
    const spy = vi
      .spyOn(fs, 'statSync')
      .mockImplementation(((file: fs.PathLike) =>
        file === p.model
          ? { isFile: () => true, size: modelSize, mtimeMs: 456 }
          : realStat(file)) as typeof fs.statSync);
    onTestFinished(() => spy.mockRestore());

    expect(linuxBreezeStatus(env, 'linux', 'x64')).toEqual({ ok: true, where: p.bin, backend: 'cuda' });
    expect(nativeBreezeStatus(env, 'linux', 'x64').ok).toBe(true);
    expect(toolStatus(breezeTTSProvider('linux').install, env, 'linux', 'x64').ok).toBe(true);
    expect(designStatus(env, 'linux', 'x64')).toEqual({ ready: true, supported: true, problem: '' });

    // 显式要求 cpu 时，已装的 cuda 不算匹配；显式 cuda 或 auto 则通过。
    expect(linuxBreezeStatus({ ...env, [BreezeBackendEnv]: 'cpu' }, 'linux', 'x64').ok).toBe(false);
    expect(linuxBreezeStatus({ ...env, [BreezeBackendEnv]: 'cuda' }, 'linux', 'x64').ok).toBe(true);
    expect(linuxBreezeStatus({ ...env, [BreezeBackendEnv]: 'invalid' }, 'linux', 'x64').ok).toBe(false);
    expect(linuxBreezeStatus(env, 'linux', 'arm64').ok).toBe(false);

    // 篡改模型大小或删除动态库即失效。
    modelSize--;
    expect(linuxBreezeStatus(env, 'linux', 'x64').ok).toBe(false);
    modelSize++;
    fs.unlinkSync(path.join(runtimeDir, LinuxCudaRuntimeFiles[1]));
    expect(linuxBreezeStatus(env, 'linux', 'x64').ok).toBe(false);

    // CPU 后端同样校验完整文件集合。
    const cpuHome = makeTempHome();
    const cpu = seedVerifiedLinuxBreeze(cpuHome, 'cpu');
    const spy2 = vi
      .spyOn(fs, 'statSync')
      .mockImplementation(((file: fs.PathLike) =>
        file === cpu.p.model
          ? { isFile: () => true, size: BreezeModelBytes, mtimeMs: 456 }
          : realStat(file)) as typeof fs.statSync);
    onTestFinished(() => spy2.mockRestore());
    expect(linuxBreezeStatus(cpu.env, 'linux', 'x64')).toEqual({ ok: true, where: cpu.p.bin, backend: 'cpu' });
    fs.unlinkSync(path.join(cpu.runtimeDir, LinuxCpuRuntimeFiles[2]));
    expect(linuxBreezeStatus(cpu.env, 'linux', 'x64').ok).toBe(false);
  });

  it('honors ONSET_HF_ENDPOINT and HF_ENDPOINT when building the Breeze GGUF URL', () => {
    expect(breezeModelUrl({})).toContain('https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/');
    expect(breezeModelUrl({ HF_ENDPOINT: 'https://hf-mirror.example/' })).toMatch(
      /^https:\/\/hf-mirror\.example\/audio-cpp\//,
    );
    expect(breezeModelUrl({ ONSET_HF_ENDPOINT: 'https://custom.hf', HF_ENDPOINT: 'https://ignored.hf' })).toMatch(
      /^https:\/\/custom\.hf\/audio-cpp\//,
    );
  });

  it('falls back to CPU in auto mode when CUDA self-check fails, and surfaces actionable error when CUDA is forced', async () => {
    const cudaAvailableProbe = {
      existsSync: (f: string) => f === '/dev/nvidiactl',
      lookPath: () => '/usr/bin/nvidia-smi',
      spawnSync: () => ({ status: 0, stdout: 'NVIDIA RTX 4090, 570.86.16\n', stderr: '', error: undefined }),
    };
    const makeRuntimeStub = async (backend: 'cuda' | 'cpu', paths: ReturnType<typeof linuxBreezePaths>) => {
      const runtimeDir = linuxBreezeRuntimeDir(paths.home, backend);
      fs.mkdirSync(runtimeDir, { recursive: true });
      for (const [idx, name] of linuxBreezeRequiredFiles(backend).entries()) {
        const file = path.join(runtimeDir, name);
        fs.writeFileSync(file, 'fixture', { mode: idx === 0 ? 0o755 : 0o644 });
        if (process.platform !== 'win32') fs.chmodSync(file, idx === 0 ? 0o755 : 0o644);
      }
      return { runtimeDir, bytes: 1024 };
    };

    // 1. auto 模式下 CUDA 自检失败 -> 自动回退 CPU 并标记 backend='cpu' 就绪。
    const autoHome = makeTempHome();
    const tried: string[] = [];
    const bin = await ensureLinuxBreeze(
      { env: { ONSET_BREEZE_HOME: autoHome } },
      {
        platform: 'linux',
        arch: 'x64',
        cudaProbe: cudaAvailableProbe,
        prepareModel: async (p) => {
          fs.mkdirSync(path.dirname(p.model), { recursive: true });
          fs.writeFileSync(p.model, 'model');
        },
        prepareRuntime: (backend, p) => makeRuntimeStub(backend, p),
        runSelfCheck: async (backend) => {
          tried.push(backend);
          if (backend === 'cuda') throw new Error('CUDA driver version is insufficient for CUDA runtime version');
          return path.join(autoHome, 'audition-cpu.wav');
        },
      },
    );
    expect(tried).toEqual(['cuda', 'cpu']);
    expect(bin).toBe(linuxBreezePaths({ ONSET_BREEZE_HOME: autoHome }).bin);
    const marker = JSON.parse(fs.readFileSync(linuxBreezePaths({ ONSET_BREEZE_HOME: autoHome }).marker, 'utf8'));
    expect(marker).toMatchObject({ backend: 'cpu', synthesis_verified: true, runtime_version: BreezeLinuxVersion });

    // 2. 显式指定 ONSET_BREEZE_BACKEND=cuda 时不静默回退，报出带切换提示的可操作错误。
    const forcedHome = makeTempHome();
    const forcedTried: string[] = [];
    await expect(
      ensureLinuxBreeze(
        { env: { ONSET_BREEZE_HOME: forcedHome, [BreezeBackendEnv]: 'cuda' } },
        {
          platform: 'linux',
          arch: 'x64',
          cudaProbe: cudaAvailableProbe,
          prepareModel: async (p) => {
            fs.mkdirSync(path.dirname(p.model), { recursive: true });
            fs.writeFileSync(p.model, 'model');
          },
          prepareRuntime: (backend, p) => makeRuntimeStub(backend, p),
          runSelfCheck: async (backend) => {
            forcedTried.push(backend);
            throw new Error('CUDA init failed');
          },
        },
      ),
    ).rejects.toThrow(/ONSET_BREEZE_BACKEND=cpu/);
    expect(forcedTried).toEqual(['cuda']);

    // 3. auto 模式下 CUDA 运行时下载/校验/解压阶段失败时，同样自动回退到 CPU。
    const rtFailHome = makeTempHome();
    const rtBackends: string[] = [];
    await ensureLinuxBreeze(
      { env: { ONSET_BREEZE_HOME: rtFailHome } },
      {
        platform: 'linux',
        arch: 'x64',
        cudaProbe: cudaAvailableProbe,
        prepareModel: async (p) => {
          fs.mkdirSync(path.dirname(p.model), { recursive: true });
          fs.writeFileSync(p.model, 'model');
        },
        prepareRuntime: async (backend, p) => {
          rtBackends.push(backend);
          if (backend === 'cuda') throw new Error('cudart download failed');
          return makeRuntimeStub(backend, p);
        },
        runSelfCheck: async () => path.join(rtFailHome, 'audition-cpu-rtfallback.wav'),
      },
    );
    expect(rtBackends).toEqual(['cuda', 'cpu']);
    const rtMarker = JSON.parse(fs.readFileSync(linuxBreezePaths({ ONSET_BREEZE_HOME: rtFailHome }).marker, 'utf8'));
    expect(rtMarker).toMatchObject({ backend: 'cpu', synthesis_verified: true });
  });
});

describe.skipIf(process.platform === 'win32')('Unix shim and POSIX breeze-adapter.cjs', () => {
  it('writes an executable 0o755 POSIX shim and injects LD_LIBRARY_PATH for audiocpp_cli (cpu)', () => {
    const home = makeTempHome();
    const env = { ONSET_BREEZE_HOME: home };
    const bin = writeLinuxBreezeAdapter(env);
    expect(fs.statSync(bin).mode & 0o777).toBe(0o755);
    const shimBody = fs.readFileSync(bin, 'utf8');
    expect(shimBody.startsWith('#!/usr/bin/env sh\n')).toBe(true);
    expect(shimBody).toContain('breeze-tts.cjs');

    const p = linuxBreezePaths(env);
    const cpuDir = linuxBreezeRuntimeDir(home, 'cpu');
    fs.mkdirSync(cpuDir, { recursive: true });
    fs.mkdirSync(path.dirname(p.model), { recursive: true });
    fs.writeFileSync(p.model, 'gguf');

    const probeFile = path.join(home, 'probe.json');
    const mockCli = path.join(cpuDir, 'audiocpp_cli');
    fs.writeFileSync(
      mockCli,
      [
        `#!${process.execPath}`,
        "const fs = require('node:fs');",
        `fs.writeFileSync(${JSON.stringify(probeFile)}, JSON.stringify({ argv: process.argv.slice(2), ld: process.env.LD_LIBRARY_PATH || '' }));`,
        "const outIdx = process.argv.indexOf('--out');",
        "if (outIdx > 0) fs.writeFileSync(process.argv[outIdx + 1], Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4, 0), Buffer.from('WAVE'), Buffer.alloc(64, 0)]));",
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const outWav = path.join(home, 'out.wav');
    execFileSync(bin, ['--text', '你好', '--instruct', '沉稳', '--output', outWav], {
      env: { ...process.env, ONSET_BREEZE_HOME: home, [BreezeBackendEnv]: 'cpu', LD_LIBRARY_PATH: '/existing/lib' },
      stdio: 'pipe',
    });
    const probe = JSON.parse(fs.readFileSync(probeFile, 'utf8')) as { argv: string[]; ld: string };
    expect(probe.ld).toBe(`${cpuDir}:/existing/lib`);
    expect(probe.argv).toContain('--backend');
    expect(probe.argv[probe.argv.indexOf('--backend') + 1]).toBe('cpu');
    expect(fs.readFileSync(outWav).subarray(0, 4).toString('ascii')).toBe('RIFF');
  });

  it('runs via ephemeral local audiocpp_server with LD_LIBRARY_PATH when CUDA bundle has no audiocpp_cli', () => {
    const home = makeTempHome();
    const env = { ONSET_BREEZE_HOME: home };
    const bin = writeLinuxBreezeAdapter(env);
    const p = linuxBreezePaths(env);
    const cudaDir = linuxBreezeRuntimeDir(home, 'cuda');
    fs.mkdirSync(cudaDir, { recursive: true });
    fs.mkdirSync(path.dirname(p.model), { recursive: true });
    fs.writeFileSync(p.model, 'gguf');
    const refWav = path.join(home, 'ref.wav');
    fs.writeFileSync(refWav, 'ref-audio');

    const probeFile = path.join(home, 'srv-probe.json');
    const mockServer = path.join(cudaDir, 'audiocpp_server');
    fs.writeFileSync(
      mockServer,
      [
        `#!${process.execPath}`,
        "const fs = require('node:fs');",
        "const http = require('node:http');",
        "const port = Number(process.argv[process.argv.indexOf('--port') + 1]);",
        "const cfg = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--config') + 1], 'utf8'));",
        'const server = http.createServer((req, res) => {',
        "  if (req.url === '/health') { res.writeHead(200); res.end('ok'); return; }",
        "  if (req.url === '/v1/audio/speech' && req.method === 'POST') {",
        '    const chunks = [];',
        "    req.on('data', (c) => chunks.push(c));",
        "    req.on('end', () => {",
        "      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));",
        `      fs.writeFileSync(${JSON.stringify(probeFile)}, JSON.stringify({ ld: process.env.LD_LIBRARY_PATH || '', cfg, body }));`,
        "      const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4, 0), Buffer.from('WAVE'), Buffer.alloc(64, 0)]);",
        "      res.writeHead(200, { 'Content-Type': 'audio/wav' });",
        '      res.end(wav);',
        '    });',
        '    return;',
        '  }',
        '  res.writeHead(404); res.end();',
        '});',
        "server.listen(port, '127.0.0.1');",
        "process.on('SIGTERM', () => server.close(() => process.exit(0)));",
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const outWav = path.join(home, 'cuda-out.wav');
    execFileSync(
      bin,
      [
        '--text',
        '测试克隆',
        '--ref_audio',
        refWav,
        '--ref_text',
        '参考逐字稿',
        '--instruct',
        '平静',
        '--cfg_scale',
        '4',
        '--output',
        outWav,
      ],
      {
        env: { ...process.env, ONSET_BREEZE_HOME: home, [BreezeBackendEnv]: 'cuda', LD_LIBRARY_PATH: '' },
        stdio: 'pipe',
      },
    );
    const probe = JSON.parse(fs.readFileSync(probeFile, 'utf8')) as {
      ld: string;
      cfg: { backend: string; models: Array<{ family: string; task: string }> };
      body: {
        model: string;
        input: string;
        voice_ref: string;
        reference_text: string;
        options: Record<string, string>;
      };
    };
    expect(probe.ld).toBe(cudaDir);
    expect(probe.cfg.backend).toBe('cuda');
    expect(probe.cfg.models[0]).toMatchObject({ family: 'breeze_tts', task: 'clon' });
    expect(probe.body).toMatchObject({
      model: 'breeze',
      input: '测试克隆',
      voice_ref: path.resolve(refWav),
      reference_text: '参考逐字稿',
      options: { instruct: '平静', guidance_scale: '4' },
    });
    expect(fs.readFileSync(outWav).subarray(0, 4).toString('ascii')).toBe('RIFF');
  });
});
