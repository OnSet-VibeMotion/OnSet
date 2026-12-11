import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BreezeTTS2, defaultTTSProvider, QwenForcedAligner } from '../config/providers';
import { marshalIndent } from '../gojson';
import { BreezeModelBytes, BreezeModelSHA256 } from '../windowsruntime/breeze';
import {
  BreezeLinuxVersion,
  linuxBreezePaths,
  linuxBreezeRequiredFiles,
  linuxBreezeRuntimeDir,
  writeLinuxBreezeAdapter,
} from '../windowsruntime/breeze-linux';
import { check, items, selection } from './index';

const largeFixtures = new Set<string>();
function resizeFixture(file: string, size: number): void {
  if (size >= 100 * 1024 * 1024) {
    largeFixtures.add(file);
    if (process.platform === 'win32') {
      // NTFS 不会像 Unix 一样自动把 truncate 出来的大文件变成稀疏文件。
      const result = spawnSync(
        path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'fsutil.exe'),
        ['sparse', 'setflag', file],
        { windowsHide: true },
      );
      if (result.status !== 0) throw new Error('不能建立 Windows 稀疏测试文件');
    }
  }
  fs.truncateSync(file, size);
}
afterEach(() => {
  for (const file of largeFixtures) {
    if (!path.resolve(file).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('测试文件不在临时目录内');
    fs.rmSync(file, { force: true });
  }
  largeFixtures.clear();
});

describe('prereqs', () => {
  it('lists skills, the CLI, the beat environment and every film-style source, in preparation order', () => {
    const ids = items().map((item) => item.id);
    expect(ids.slice(0, 5)).toEqual(['skills', 'cli', 'browser', 'ffmpeg', 'beat']);
    expect(ids).toContain('styles:lemo-opuscar');
  });

  it('reports nothing ready in an empty home, without touching the network', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-prereqs-'));
    // PATH 只留系统目录：开发机上 Homebrew 的 ffmpeg 会让 ffmpeg 一项直接就绪。
    const status = check({ HOME: home, PATH: '/usr/bin:/bin' });
    expect(status.every((s) => !s.ready)).toBe(true);
    expect(status.filter((s) => s.required).map((s) => s.id)).toEqual(['skills', 'cli', 'browser', 'ffmpeg']);
    for (const s of status) expect(s.location.startsWith(home), `${s.id}: ${s.location}`).toBe(true);
  });

  it('treats the browser bundled with the desktop client as ready', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-prereqs-'));
    const browser = path.join(home, 'onset-browser');
    fs.writeFileSync(browser, '#!/bin/sh\n', { mode: 0o755 });
    const status = check({ HOME: home, PATH: process.env.PATH ?? '', ONSET_BROWSER: browser });
    expect(status.find((s) => s.id === 'browser')).toMatchObject({ ready: true, location: browser });
  });

  it('finds a headless shell downloaded by HyperFrames', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-prereqs-'));
    const platformDir = { arm64: 'chrome-headless-shell-mac-arm64', x64: 'chrome-headless-shell-mac-x64' }[
      process.arch as 'arm64' | 'x64'
    ];
    if (process.platform !== 'darwin' || !platformDir) return;
    const binary = path.join(
      home,
      '.cache',
      'hyperframes',
      'chrome',
      'chrome-headless-shell',
      'mac_arm-152.0.7977.30',
      platformDir,
      'chrome-headless-shell',
    );
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, 'x');
    const status = check({ HOME: home, PATH: process.env.PATH ?? '' });
    expect(status.find((s) => s.id === 'browser')).toMatchObject({ ready: true, location: binary });
  });

  it('lists the voice and alignment tools the project uses', () => {
    const ids = items({ tts: 'edge', align: 'funasr' }).map((item) => item.id);
    expect(ids).toContain('tts:edge');
    expect(ids).toContain('align:funasr');
    expect(ids.filter((id) => id.startsWith('tts:'))).toHaveLength(1);
  });

  it('picks tools from the project config, then the environment, then the defaults', () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-prereqs-project-'));
    fs.writeFileSync(
      path.join(project, 'onset.conf'),
      'ORCHESTRATOR=claude\nRENDERER=claude\nTTS_PROVIDER=tencent\nALIGN_PROVIDER=funasr\n',
    );
    expect(selection({ HOME: project }, project)).toEqual({ tts: 'tencent', align: 'funasr' });
    expect(selection({ TTS_PROVIDER: 'edge', ALIGN_PROVIDER: 'mlx' })).toEqual({ tts: 'edge', align: 'mlx' });
    expect(selection({ TTS_PROVIDER: 'nope' }).tts).toBe(defaultTTSProvider());
  });

  it('counts a voice tool installed by onset in its own bin directory', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-prereqs-'));
    const bin = path.join(home, '.local', 'share', 'onset', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    const mmx = process.platform === 'win32' ? 'mmx.cmd' : 'mmx';
    fs.writeFileSync(path.join(bin, mmx), '#!/bin/sh\n', { mode: 0o755 });
    const status = check({ HOME: home, PATH: '/usr/bin:/bin' }, { tts: 'minimax', align: 'funasr' });
    expect(status.find((s) => s.id === 'tts:minimax')).toMatchObject({ ready: true, location: path.join(bin, mmx) });
    expect(status.find((s) => s.id === 'align:funasr')).toMatchObject({ ready: false, location: bin });
  });

  it('counts the MLX aligner as ready only once its model is downloaded too', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-prereqs-'));
    const data = path.join(home, '.local', 'share', 'onset');
    fs.mkdirSync(path.join(data, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(data, 'bin', 'mlx_audio.stt.generate'), '#!/bin/sh\n', { mode: 0o755 });
    const pick = { tts: 'minimax', align: 'mlx' };
    const env = { HOME: home, PATH: '/usr/bin:/bin' };
    expect(check(env, pick).find((s) => s.id === 'align:mlx')?.ready).toBe(false);
    const model = path.join(data, 'models', 'mlx-community__Qwen3-ForcedAligner-0.6B-8bit');
    fs.mkdirSync(model, { recursive: true });
    for (const f of QwenForcedAligner.files)
      fs.writeFileSync(path.join(model, f.path), Buffer.alloc(f.path === 'model.safetensors' ? 0 : f.size));
    // 大文件还没下完（大小不对）：仍然不算就绪。
    expect(check(env, pick).find((s) => s.id === 'align:mlx')?.ready).toBe(false);
    resizeFixture(
      path.join(model, 'model.safetensors'),
      QwenForcedAligner.files.find((f) => f.path === 'model.safetensors')!.size,
    );
    expect(check(env, pick).find((s) => s.id === 'align:mlx')?.ready).toBe(true);
  });

  it.skipIf(process.platform !== 'darwin')(
    'counts Breeze TTS 2 as ready only once its model is downloaded too, subdirectories included',
    () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-prereqs-'));
      const data = path.join(home, '.local', 'share', 'onset');
      fs.mkdirSync(path.join(data, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(data, 'bin', 'mlx_audio.tts.generate'), '#!/bin/sh\n', { mode: 0o755 });
      const pick = { tts: 'breeze', align: 'funasr' };
      const env = { HOME: home, PATH: '/usr/bin:/bin' };
      const model = path.join(data, 'models', 'mlx-community__Breeze-TTS-2-mlx-8bit');
      expect(check(env, pick).find((s) => s.id === 'tts:breeze')).toMatchObject({ ready: false, location: model });
      // 只铺好顶层文件、缺 audio_tokenizer/ 下的编解码器：仍然不算就绪。
      for (const f of BreezeTTS2.files.filter((f) => !f.path.includes('/'))) {
        fs.mkdirSync(path.dirname(path.join(model, f.path)), { recursive: true });
        fs.writeFileSync(path.join(model, f.path), '');
        resizeFixture(path.join(model, f.path), f.size);
      }
      expect(check(env, pick).find((s) => s.id === 'tts:breeze')?.ready).toBe(false);
      for (const f of BreezeTTS2.files.filter((f) => f.path.includes('/'))) {
        fs.mkdirSync(path.dirname(path.join(model, f.path)), { recursive: true });
        fs.writeFileSync(path.join(model, f.path), '');
        resizeFixture(path.join(model, f.path), f.size);
      }
      expect(check(env, pick).find((s) => s.id === 'tts:breeze')?.ready).toBe(true);
    },
  );

  it.skipIf(process.platform !== 'linux')(
    'counts Linux native Breeze TTS 2 as ready only once verified install.json and runtime exist',
    () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-prereqs-linux-breeze-'));
      const env = { HOME: home, PATH: '/usr/bin:/bin' };
      const pick = { tts: 'breeze', align: 'funasr' };
      expect(check(env, pick).find((s) => s.id === 'tts:breeze')?.ready).toBe(false);

      const p = linuxBreezePaths(env);
      writeLinuxBreezeAdapter(env);
      const runtimeDir = linuxBreezeRuntimeDir(p.home, 'cpu');
      fs.mkdirSync(runtimeDir, { recursive: true });
      fs.mkdirSync(path.dirname(p.marker), { recursive: true });
      fs.mkdirSync(path.dirname(p.model), { recursive: true });
      fs.writeFileSync(p.model, 'stub');
      const runtimeFiles = Object.fromEntries(
        linuxBreezeRequiredFiles('cpu').map((name, idx) => {
          const file = path.join(runtimeDir, name);
          fs.writeFileSync(file, 'fixture', { mode: idx === 0 ? 0o755 : 0o644 });
          fs.chmodSync(file, idx === 0 ? 0o755 : 0o644);
          const stat = fs.statSync(file);
          return [name, { size: stat.size, mtime_ms: stat.mtimeMs }];
        }),
      );
      fs.writeFileSync(
        p.marker,
        marshalIndent({
          runtime_version: BreezeLinuxVersion,
          model_sha256: BreezeModelSHA256,
          model_mtime_ms: 999,
          synthesis_verified: true,
          backend: 'cpu',
          runtime_files: runtimeFiles,
        }) + '\n',
      );
      const realStat = fs.statSync;
      const spy = vi
        .spyOn(fs, 'statSync')
        .mockImplementation(((file: fs.PathLike) =>
          file === p.model
            ? { isFile: () => true, size: BreezeModelBytes, mtimeMs: 999 }
            : realStat(file)) as typeof fs.statSync);
      try {
        expect(check(env, pick).find((s) => s.id === 'tts:breeze')).toMatchObject({ ready: true, location: p.bin });
      } finally {
        spy.mockRestore();
        fs.rmSync(home, { recursive: true, force: true });
      }
    },
  );
});
