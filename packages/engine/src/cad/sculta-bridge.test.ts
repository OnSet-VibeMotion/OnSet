import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildScultaAsset,
  confineCadPath,
  defaultScultaExecFile,
  parseScultaVersion,
  probeSculta,
  SCULTA_ENV_VAR,
  ScultaBuildError,
  ScultaDeterminismError,
  ScultaPathError,
} from './sculta-bridge';
import type { ScultaExecFn } from './types';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-cad-'));
  tempDirs.push(dir);
  return dir;
}

function sha256Of(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('parseScultaVersion', () => {
  it('extracts semver from labeled or bare version output', () => {
    expect(parseScultaVersion('sculta 0.6.0')).toBe('0.6.0');
    expect(parseScultaVersion('sculta v0.6.1-rc.1')).toBe('0.6.1-rc.1');
    expect(parseScultaVersion('0.7.0\n')).toBe('0.7.0');
    expect(parseScultaVersion('not a version')).toBeNull();
  });
});

describe('probeSculta', () => {
  it('gracefully reports installed=false with MIT installHint when binary is absent', async () => {
    const result = await probeSculta({
      env: { PATH: '' },
      platform: 'darwin',
    });
    expect(result.ok).toBe(true);
    expect(result.installed).toBe(false);
    expect(result.version).toBeNull();
    expect(result.binaryPath).toBeNull();
    expect(result.installHint).toContain('wrong-nebula/sculta');
    expect(result.installHint).toContain('MIT');
    expect(result.installHint).toContain(SCULTA_ENV_VAR);
  });

  it('prefers ONSET_SCULTA_BIN override and parses --version output', async () => {
    const calls: { exe: string; args: readonly string[] }[] = [];
    const execFileFn: ScultaExecFn = async (exe, args) => {
      calls.push({ exe, args });
      return { stdout: 'sculta 0.6.0\n', stderr: '', code: 0 };
    };
    const result = await probeSculta({
      env: { [SCULTA_ENV_VAR]: '/custom/bin/sculta', PATH: '/usr/bin' },
      existsSyncFn: (file) => file === '/custom/bin/sculta',
      execFileFn,
    });
    expect(result).toEqual({
      ok: true,
      installed: true,
      version: '0.6.0',
      binaryPath: '/custom/bin/sculta',
      installHint: '',
      source: 'env',
    });
    expect(calls).toEqual([{ exe: '/custom/bin/sculta', args: ['--version'] }]);
  });

  it('discovers sculta on PATH when ONSET_SCULTA_BIN is unset', async () => {
    const binDir = makeTempDir();
    const fakeBin = path.join(binDir, 'sculta');
    fs.writeFileSync(fakeBin, '#!/bin/sh\n', { mode: 0o755 });

    const execFileFn: ScultaExecFn = async (exe, args) => {
      expect(exe).toBe(fakeBin);
      expect(args).toEqual(['--version']);
      return { stdout: 'sculta 0.6.2\n', stderr: '', code: 0 };
    };
    const result = await probeSculta({
      env: { PATH: binDir },
      platform: 'linux',
      execFileFn,
    });
    expect(result.ok).toBe(true);
    expect(result.installed).toBe(true);
    expect(result.version).toBe('0.6.2');
    expect(result.binaryPath).toBe(fakeBin);
    expect(result.source).toBe('path');
  });

  it('handles timed-out or failing version probes without throwing', async () => {
    const execFileFn: ScultaExecFn = async () => ({ stdout: '', stderr: 'boom', code: 1, timedOut: true });
    const result = await probeSculta({
      env: { [SCULTA_ENV_VAR]: '/custom/sculta', PATH: '' },
      existsSyncFn: () => true,
      execFileFn,
    });
    expect(result.ok).toBe(true);
    expect(result.installed).toBe(false);
    expect(result.binaryPath).toBeNull();
  });

  it('runs a real bounded subprocess probe and terminates hanging binaries on timeout', async () => {
    const dir = makeTempDir();
    const script = path.join(dir, 'slow.cjs');
    fs.writeFileSync(script, `#!${process.execPath}\nsetTimeout(() => console.log('sculta 9.9.9'), 5000);\n`, {
      mode: 0o755,
    });
    const res = await defaultScultaExecFile(process.execPath, [script], { timeoutMs: 120 });
    expect(res.timedOut).toBe(true);
    expect(res.code).not.toBe(0);
  });
});

describe('confineCadPath', () => {
  it('rejects empty, NUL, traversal, outside-root, symlink escape, and wrong extension paths', () => {
    const workDir = makeTempDir();
    const outsideDir = makeTempDir();
    const linkPath = path.join(workDir, 'escape');
    fs.symlinkSync(outsideDir, linkPath);

    expect(() => confineCadPath('', workDir, 'GLB')).toThrow(ScultaPathError);
    expect(() => confineCadPath('a\0b.glb', workDir, 'GLB')).toThrow(ScultaPathError);
    expect(() => confineCadPath('../outside.glb', workDir, 'GLB', ['.glb'])).toThrow(ScultaPathError);
    expect(() => confineCadPath(path.join(outsideDir, 'model.glb'), workDir, 'GLB', ['.glb'])).toThrow(ScultaPathError);
    expect(() => confineCadPath('escape/model.glb', workDir, 'GLB', ['.glb'])).toThrow(ScultaPathError);
    expect(() => confineCadPath('model.obj', workDir, 'GLB', ['.glb'])).toThrow(ScultaPathError);

    const valid = confineCadPath('out/gear.glb', workDir, 'GLB', ['.glb']);
    expect(valid).toBe(path.join(fs.realpathSync(workDir), 'out', 'gear.glb'));
  });
});

describe('buildScultaAsset', () => {
  it('passes non-shell args and verifies byte-level SHA-256 determinism across two runs', async () => {
    const workDir = makeTempDir();
    const scriptPath = path.join(workDir, 'gear.sculta');
    fs.writeFileSync(scriptPath, 'cylinder(10, 20)\n');
    const payload = Buffer.from('glTF-deterministic-bytes-v1');
    const calls: (readonly string[])[] = [];

    const execFileFn: ScultaExecFn = async (_exe, args) => {
      calls.push(args);
      if (args[0] === '--version') return { stdout: 'sculta 0.6.0', stderr: '', code: 0 };
      const outIdx = args.indexOf('--out');
      const stepIdx = args.indexOf('--step');
      const previewIdx = args.indexOf('--preview');
      if (outIdx >= 0) fs.writeFileSync(args[outIdx + 1]!, payload);
      if (stepIdx >= 0) fs.writeFileSync(args[stepIdx + 1]!, 'ISO-10303-21;');
      if (previewIdx >= 0) fs.writeFileSync(args[previewIdx + 1]!, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      return { stdout: 'ok', stderr: '', code: 0 };
    };

    const result = await buildScultaAsset({
      workDir,
      scriptPath: 'gear.sculta',
      outGlbPath: 'dist/gear.glb',
      outStepPath: 'dist/gear.step',
      previewPath: 'dist/gear-preview.png',
      verifyDeterminism: true,
      env: { [SCULTA_ENV_VAR]: '/mock/sculta', PATH: '' },
      existsSyncFn: (file) => file === '/mock/sculta' || fs.existsSync(file),
      execFileFn,
    });

    expect(result.ok).toBe(true);
    expect(result.version).toBe('0.6.0');
    expect(result.byteSize).toBe(payload.length);
    expect(result.sha256).toBe(sha256Of(payload));
    expect(result.secondRunSha256).toBe(result.sha256);
    expect(result.deterministicVerified).toBe(true);
    expect(result.previewPath).toBe(path.join(fs.realpathSync(workDir), 'dist', 'gear-preview.png'));
    expect(result.stepPath).toBe(path.join(fs.realpathSync(workDir), 'dist', 'gear.step'));
    expect(result.warnings).toEqual([]);
    expect(calls.length).toBe(3);
    expect(calls[1]![0]).toBe('build');
    expect(calls[2]![0]).toBe('build');
    // Temporary verify dir is cleaned up.
    const distEntries = fs.readdirSync(path.join(workDir, 'dist'));
    expect(distEntries.some((entry) => entry.startsWith('.sculta-verify-'))).toBe(false);
  });

  it('rejects non-deterministic outputs with ScultaDeterminismError', async () => {
    const workDir = makeTempDir();
    fs.writeFileSync(path.join(workDir, 'valve.sculta'), 'box(5,5,5)\n');
    let buildCount = 0;

    const execFileFn: ScultaExecFn = async (_exe, args) => {
      if (args[0] === '--version') return { stdout: 'sculta 0.6.0', stderr: '', code: 0 };
      buildCount += 1;
      const outIdx = args.indexOf('--out');
      fs.writeFileSync(args[outIdx + 1]!, `glb-run-${buildCount}`);
      return { stdout: '', stderr: '', code: 0 };
    };

    await expect(
      buildScultaAsset({
        workDir,
        scriptPath: 'valve.sculta',
        outGlbPath: 'valve.glb',
        verifyDeterminism: true,
        binaryPath: '/mock/sculta',
        execFileFn,
      }),
    ).rejects.toThrow(ScultaDeterminismError);
    expect(buildCount).toBe(2);
  });

  it('fails with exit-code-127 ScultaBuildError when sculta is missing', async () => {
    const workDir = makeTempDir();
    fs.writeFileSync(path.join(workDir, 'part.sculta'), 'sphere(1)\n');
    await expect(
      buildScultaAsset({
        workDir,
        scriptPath: 'part.sculta',
        outGlbPath: 'part.glb',
        env: { PATH: '' },
      }),
    ).rejects.toMatchObject({ name: 'ScultaBuildError', code: 127 });
  });

  it('throws ScultaBuildError when GLB is missing after exit 0', async () => {
    const workDir = makeTempDir();
    fs.writeFileSync(path.join(workDir, 'part.sculta'), 'sphere(1)\n');
    const execFileFn: ScultaExecFn = async () => ({ stdout: 'done', stderr: '', code: 0 });
    await expect(
      buildScultaAsset({
        workDir,
        scriptPath: 'part.sculta',
        outGlbPath: 'part.glb',
        binaryPath: '/mock/sculta',
        execFileFn,
      }),
    ).rejects.toThrow(ScultaBuildError);
  });
});
