import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as hyperframes from '@onset/engine/hyperframes';
import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { runHyperFramesRender } from './hyperframes_render';
import { Buffer, setenv, tempDir } from './testutil';
import { describeToolCatalog } from './toolsmcp';

function writeScene(dir: string, html?: string): string {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    html ??
      `<!doctype html><html><head><style>#root { position: relative; width: 1280px; height: 720px; }</style></head>
<body><div id="root" data-composition-id="main" data-duration="3" data-width="1280" data-height="720" data-no-timeline>
<canvas id="c"></canvas></div><script>window.addEventListener('hf-seek', () => {});</script></body></html>`,
  );
  return dir;
}

/** Create a fake HyperFrames Node CLI entry recording env, args, and optionally failing first GPU attempt. */
function makeFakeRenderCLI(
  opts: {
    failGpuOnce?: boolean;
    failNonGpu?: boolean;
    helpExitCode?: number;
    killSelfSignal?: NodeJS.Signals;
    delayShutdownMs?: number;
  } = {},
) {
  const dir = tempDir();
  const logFile = path.join(dir, 'invocations.jsonl');
  const pkg = path.join(dir, 'node_modules', 'hyperframes');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(
    path.join(pkg, 'package.json'),
    JSON.stringify({ name: 'hyperframes', version: hyperframes.PinnedVersion, bin: { hyperframes: 'cli.cjs' } }),
  );
  fs.writeFileSync(
    path.join(pkg, 'cli.cjs'),
    `const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('${hyperframes.PinnedVersion}'); process.exit(0); }
const logPath = ${JSON.stringify(logFile)};
const count = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split('\\n').filter(Boolean).length : 0;
fs.appendFileSync(logPath, JSON.stringify({
  args,
  gpuBackend: process.env.ONSET_HYPERFRAMES_GPU_BACKEND || '',
  producerMode: process.env.PRODUCER_BROWSER_GPU_MODE || '',
  producerDisable: process.env.PRODUCER_DISABLE_GPU || '',
  sharedMounts: process.env.ONSET_HYPERFRAMES_SHARED_MOUNTS || '',
}) + '\\n');
if (args.includes('--help') || args.includes('-h')) {
  console.log('UPSTREAM RENDER HELP');
  process.exit(${opts.helpExitCode ?? 0});
}
if (${opts.delayShutdownMs ?? 0} > 0) {
  process.on('SIGTERM', () => {
    setTimeout(() => process.exit(0), ${opts.delayShutdownMs ?? 0});
  });
  console.log('READY');
  setTimeout(() => process.exit(0), 5000);
  return;
}
if (${JSON.stringify(opts.killSelfSignal ?? '')} !== '') {
  process.kill(process.pid, ${JSON.stringify(opts.killSelfSignal ?? 'SIGTERM')});
  setTimeout(() => {}, 1000);
  return;
}
if (${Boolean(opts.failGpuOnce)} && count === 0) {
  console.error('Failed to launch the browser process: Vulkan vkCreateInstance error');
  process.exit(1);
}
if (${Boolean(opts.failNonGpu)}) {
  console.error('SyntaxError: bad scene script');
  process.exit(2);
}
console.log('RENDER_OK');
`,
  );
  fs.mkdirSync(path.dirname(hyperframes.cliBinary(dir)), { recursive: true });
  fs.writeFileSync(hyperframes.cliBinary(dir), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, '.onset-cli'), hyperframes.PinnedVersion + '\n');
  const readLog = () =>
    fs.existsSync(logFile)
      ? fs
          .readFileSync(logFile, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, string | string[]>)
      : [];
  return { dir, readLog };
}

async function runSplit(args: string[], cwd?: string) {
  const prev = process.cwd();
  const out = new Buffer();
  const err = new Buffer();
  try {
    if (cwd) process.chdir(cwd);
    const code = await execute(args, out, err);
    return { code, stdout: out.text, stderr: err.text };
  } finally {
    process.chdir(prev);
  }
}

describe('onset hyperframes render (Wave 22A)', () => {
  it('shows agent-readable Wave 22A flags in --help both with and without CLI installed', async () => {
    const fake = makeFakeRenderCLI();
    setenv(hyperframes.CLIDirEnv, fake.dir);
    const withCli = await runSplit(['hyperframes', 'render', '--help']);
    expect(withCli.code).toBe(0);
    expect(withCli.stdout).toContain('UPSTREAM RENDER HELP');
    for (const flag of ['--gpu', '--shared-dir', '--skip-preflight', '--no-render-lock', 'ONSET_RENDER_GPU']) {
      expect(withCli.stdout).toContain(flag);
    }

    setenv(hyperframes.CLIDirEnv, path.join(tempDir(), 'missing-cli'));
    const withoutCli = await runSplit(['hyperframes', 'render', '--help']);
    expect(withoutCli.code).toBe(0);
    expect(withoutCli.stdout).toContain('--gpu <mode>');
    expect(withoutCli.stdout).toContain('--skip-preflight');
  });

  it('blocks invalid scenes during preflight before invoking CLI, and allows --skip-preflight', async () => {
    const fake = makeFakeRenderCLI();
    setenv(hyperframes.CLIDirEnv, fake.dir);
    const scene = writeScene(path.join(tempDir(), 'bad'), '<div id="root" data-composition-id="main"></div>');

    const blocked = await runSplit(['hyperframes', 'render', scene, '--gpu', 'off']);
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('missing-data-duration');
    expect(blocked.stderr).toContain('missing-timeline-wiring');
    expect(fake.readLog()).toHaveLength(0);

    const skipped = await runSplit(['hyperframes', 'render', scene, '--gpu', 'off', '--skip-preflight']);
    expect(skipped.code, skipped.stderr).toBe(0);
    expect(fake.readLog()).toHaveLength(1);
    expect(fake.readLog()[0]!.args).not.toContain('--skip-preflight');
    expect(fake.readLog()[0]!.args).not.toContain('--gpu');
  });

  it('applies --gpu / ONSET_RENDER_GPU and auto-mounts project shared/vendor plus --shared-dir', async () => {
    const fake = makeFakeRenderCLI();
    setenv(hyperframes.CLIDirEnv, fake.dir);
    setenv(hyperframes.RenderGpuEnv, 'egl');
    const project = tempDir();
    fs.writeFileSync(path.join(project, 'onset.conf'), 'ORCHESTRATOR=codex\nRENDERER=claude\n');
    fs.mkdirSync(path.join(project, 'vendor'), { recursive: true });
    fs.mkdirSync(path.join(project, 'shared'), { recursive: true });
    const extra = path.join(tempDir(), 'fx-lib');
    fs.mkdirSync(extra, { recursive: true });
    const scene = writeScene(path.join(project, 'scenes', 'scene-001'));

    const res = await runSplit([
      'hyperframes',
      'render',
      scene,
      '--shared-dir',
      `fx=${extra}`,
      '--output',
      path.join(scene, 'out.mp4'),
    ]);
    expect(res.code, res.stderr).toBe(0);
    const [call] = fake.readLog();
    expect(call!.gpuBackend).toBe('egl');
    expect(call!.producerMode).toBe('hardware');
    expect(call!.producerDisable).toBe('false');
    expect(call!.args).not.toContain('--shared-dir');
    const mounts = JSON.parse(String(call!.sharedMounts)) as { mounts: Array<{ name: string }> };
    expect(mounts.mounts.map((m) => m.name)).toEqual(['fx', 'shared', 'vendor']);

    const badShared = await runSplit(['hyperframes', 'render', scene, '--shared-dir', path.join(tempDir(), 'nope')]);
    expect(badShared.code).toBe(1);
    expect(badShared.stderr).toContain('--shared-dir');
  });

  it('retries once with SwiftShader (--gpu off) on GPU startup failure, but not on non-GPU errors', async () => {
    const scene = writeScene(path.join(tempDir(), 'shot'));
    const gpuFail = makeFakeRenderCLI({ failGpuOnce: true });
    setenv(hyperframes.CLIDirEnv, gpuFail.dir);
    const retried = await runSplit(['hyperframes', 'render', scene, '--gpu', 'vulkan']);
    expect(retried.code, retried.stderr).toBe(0);
    expect(retried.stderr).toContain('retrying once with SwiftShader (--gpu off)');
    const calls = gpuFail.readLog();
    expect(calls).toHaveLength(2);
    expect(calls[0]!.gpuBackend).toBe('vulkan');
    expect(calls[1]!.gpuBackend).toBe('off');
    expect(calls[1]!.producerDisable).toBe('true');

    const nonGpu = makeFakeRenderCLI({ failNonGpu: true });
    setenv(hyperframes.CLIDirEnv, nonGpu.dir);
    const failed = await runSplit(['hyperframes', 'render', scene, '--gpu', 'vulkan']);
    expect(failed.code).toBe(2);
    expect(nonGpu.readLog()).toHaveLength(1);
  });

  it('reclaims stale render locks and preserves exact +0 B Compact MCP Core schema', async () => {
    const fake = makeFakeRenderCLI();
    const lockDir = tempDir();
    setenv(hyperframes.CLIDirEnv, fake.dir);
    setenv(hyperframes.RenderLockDirEnv, lockDir);
    const lockPath = path.join(lockDir, 'render.lock');
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: 999999,
        shot: 'dead-shot',
        scene: '/dead',
        startedAt: '2026-01-01T00:00:00.000Z',
        host: os.hostname(),
        token: 'old',
      }),
    );
    const scene = writeScene(path.join(tempDir(), 'live-shot'));
    const res = await runSplit(['hyperframes', 'render', scene, '--gpu', 'off']);
    expect(res.code, res.stderr).toBe(0);
    expect(res.stderr).toContain('reclaimed stale render lock');
    expect(fs.existsSync(lockPath)).toBe(false);

    const compact = describeToolCatalog('orchestrator');
    const hf = compact.exposed.find((t) => t.name === 'hyperframes')!;
    expect(Object.keys(hf.inputSchema.properties ?? {})).toEqual(['subcommand', 'args', 'wait_seconds']);
    expect(hf.description).toBe('检查镜头合成与预览帧；渲染请派发镜头任务');
  });

  it('propagates upstream --help exit code, guards --background with lock, and does not retry SIGTERM', async () => {
    const failingHelp = makeFakeRenderCLI({ helpExitCode: 2 });
    setenv(hyperframes.CLIDirEnv, failingHelp.dir);
    const helpRes = await runSplit(['hyperframes', 'render', '--help']);
    expect(helpRes.code).toBe(2);

    const fake = makeFakeRenderCLI();
    const lockDir = tempDir();
    setenv(hyperframes.CLIDirEnv, fake.dir);
    setenv(hyperframes.RenderLockDirEnv, lockDir);
    const scene = writeScene(path.join(tempDir(), 'bg-shot'));
    const blockedBg = await runSplit(['hyperframes', 'render', scene, '--background', '--gpu', 'off']);
    expect(blockedBg.code).toBe(1);
    expect(blockedBg.stderr).toContain('--no-render-lock');
    expect(fake.readLog()).toHaveLength(0);

    const allowedBg = await runSplit([
      'hyperframes',
      'render',
      scene,
      '--background',
      '--no-render-lock',
      '--gpu',
      'off',
    ]);
    expect(allowedBg.code, allowedBg.stderr).toBe(0);
    expect(fake.readLog()).toHaveLength(1);
    expect(fake.readLog()[0]!.args).toContain('--background');
    expect(allowedBg.stdout).not.toContain('渲染完成后');

    if (process.platform !== 'win32') {
      const sigTermCli = makeFakeRenderCLI({ killSelfSignal: 'SIGTERM' });
      setenv(hyperframes.CLIDirEnv, sigTermCli.dir);
      const termRes = await runSplit(['hyperframes', 'render', scene, '--gpu', 'vulkan']);
      expect(termRes.code).not.toBe(0);
      expect(termRes.stderr).not.toContain('retrying once with SwiftShader');
      expect(sigTermCli.readLog()).toHaveLength(1);
    }
  });

  it('holds the render lock until an aborted child finishes closing and uses sandbox-writable default lock', async () => {
    const scene = writeScene(path.join(tempDir(), 'abort-shot'));
    const fakeHome = tempDir();
    const lockDir = tempDir();
    const lockPath = path.join(lockDir, 'render.lock');

    // Default lock path uses ~/.cache/hyperframes (writable in sandbox) even when CLIDirEnv points elsewhere.
    const defaultLock = hyperframes.defaultRenderLockPath({
      HOME: fakeHome,
      [hyperframes.CLIDirEnv]: path.join(fakeHome, '.local', 'share', 'onset', 'hyperframes', 'cli-0.10.71'),
    });
    if (process.platform !== 'win32') {
      expect(defaultLock).toBe(path.join(fakeHome, '.cache', 'hyperframes', 'render.lock'));
    }

    if (process.platform !== 'win32') {
      const slow = makeFakeRenderCLI({ delayShutdownMs: 250 });
      const ac = new AbortController();
      let lockExistedAt100ms = false;
      const errBuf = new Buffer();
      const outBuf = {
        write: (chunk: string) => {
          if (chunk.includes('READY')) {
            ac.abort(new Error('user-cancel'));
            setTimeout(() => {
              lockExistedAt100ms = fs.existsSync(lockPath);
            }, 100);
          }
        },
      };
      const started = Date.now();
      await expect(
        runHyperFramesRender(
          ['render', scene, '--gpu', 'off'],
          {
            ...process.env,
            [hyperframes.CLIDirEnv]: slow.dir,
            [hyperframes.RenderLockDirEnv]: lockDir,
          } as Record<string, string>,
          { out: outBuf, err: errBuf, signal: ac.signal },
        ),
      ).rejects.toThrow();
      const elapsed = Date.now() - started;
      expect(lockExistedAt100ms).toBe(true);
      expect(elapsed).toBeGreaterThanOrEqual(200);
      expect(fs.existsSync(lockPath)).toBe(false);
    }
  });
});
