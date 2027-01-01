import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildQuick3dAsset,
  defaultQuick3dExecFile,
  normalizeFaceSelectors,
  parseQuick3dVersion,
  probeQuick3d,
  QUICK3D_ENV_VAR,
  QUICK3D_FACE_SELECTORS,
  Quick3dBuildError,
  Quick3dPathError,
  runQuick3dCheck,
} from './quick3d-bridge';
import type { Quick3dExecFn } from './quick3d-types';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-quick3d-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('quick3d selectors and version', () => {
  it('keeps the 13 semantic face selectors in canonical order', () => {
    expect(QUICK3D_FACE_SELECTORS).toEqual([
      'top',
      'bottom',
      'front',
      'back',
      'left',
      'right',
      'outer_rim',
      'inner_rim',
      'sharp_edges',
      'flat_faces',
      'curved_faces',
      'interior',
      'exterior',
    ]);
    expect(normalizeFaceSelectors(['exterior, top', 'front'])).toEqual(['top', 'front', 'exterior']);
    expect(normalizeFaceSelectors()).toEqual([...QUICK3D_FACE_SELECTORS]);
    expect(() => normalizeFaceSelectors(['roof'])).toThrow(Quick3dBuildError);
  });

  it('parses labeled and bare quick3d versions', () => {
    expect(parseQuick3dVersion('quick3d 0.4.0')).toBe('0.4.0');
    expect(parseQuick3dVersion('quick3d v0.4.1-rc.2')).toBe('0.4.1-rc.2');
    expect(parseQuick3dVersion('0.5.0\n')).toBe('0.5.0');
    expect(parseQuick3dVersion('nope')).toBeNull();
  });
});

describe('probeQuick3d', () => {
  it('returns structured Apache-2.0 setup guidance when the binary is absent', async () => {
    const result = await probeQuick3d({ env: { PATH: '' }, platform: 'linux' });
    expect(result.ok).toBe(true);
    expect(result.installed).toBe(false);
    expect(result.binaryCheck).toBeNull();
    expect(result.setup?.present).toBe(false);
    expect(result.setup?.license).toBe('Apache-2.0');
    expect(result.setup?.repository).toContain('quickagent-lab/quick3d');
    expect(result.setup?.commands).toEqual(['check', 'build']);
    expect(result.setup?.outputs).toEqual(['.glb', '.obj', '.exr']);
    expect(result.setup?.selectors).toHaveLength(13);
    expect(result.installHint).toContain(QUICK3D_ENV_VAR);
    expect(result.installHint).toContain('bvh-lint');
  });

  it('prefers ONSET_QUICK3D_BIN and invokes check after --version', async () => {
    const calls: string[][] = [];
    const execFileFn: Quick3dExecFn = async (_exe, args) => {
      calls.push([...args]);
      if (args[0] === '--version') return { stdout: 'quick3d 0.4.0\n', stderr: '', code: 0 };
      return { stdout: 'selectors ok\n', stderr: '', code: 0 };
    };
    const result = await runQuick3dCheck({
      env: { [QUICK3D_ENV_VAR]: '/opt/quick3d', PATH: '' },
      existsSyncFn: (file) => file === '/opt/quick3d',
      execFileFn,
    });
    expect(result.installed).toBe(true);
    expect(result.version).toBe('0.4.0');
    expect(result.source).toBe('env');
    expect(result.setup).toBeNull();
    expect(result.binaryCheck).toEqual({ ok: true, code: 0, stdout: 'selectors ok\n', stderr: '' });
    expect(calls).toEqual([['--version'], ['check']]);
  });

  it('terminates a hanging quick3d probe', async () => {
    const dir = makeTempDir();
    const script = path.join(dir, 'hang.cjs');
    fs.writeFileSync(script, `#!${process.execPath}\nsetTimeout(() => console.log('quick3d 9.9.9'), 5000);\n`, {
      mode: 0o755,
    });
    const res = await defaultQuick3dExecFile(process.execPath, [script], { timeoutMs: 150 });
    expect(res.timedOut).toBe(true);
    expect(res.code).not.toBe(0);
  });
});

describe('buildQuick3dAsset', () => {
  it('forwards canonical selectors and writes glb, obj, and exr', async () => {
    const root = makeTempDir();
    const input = path.join(root, 'mesh.obj');
    fs.writeFileSync(input, 'o mesh\nv 0 0 0\n');
    const calls: string[][] = [];
    const execFileFn: Quick3dExecFn = async (_exe, args) => {
      calls.push([...args]);
      if (args[0] === '--version') return { stdout: 'quick3d 0.4.0\n', stderr: '', code: 0 };
      const write = (flag: string, bytes: string) => {
        const index = args.indexOf(flag);
        if (index >= 0) fs.writeFileSync(args[index + 1]!, bytes);
      };
      const drift = args.some((arg) => arg.includes('.quick3d-verify-'));
      write('--out-glb', drift ? 'glb-drift' : 'glb-stable');
      write('--out-obj', 'obj-stable');
      write('--out-exr', 'exr-stable');
      return { stdout: '', stderr: '', code: 0 };
    };
    const ok = await buildQuick3dAsset({
      inputPath: 'mesh.obj',
      outGlbPath: 'out/mesh.glb',
      outObjPath: 'out/mesh.obj',
      outExrPath: 'out/mesh.exr',
      selectors: ['exterior', 'top'],
      seed: 7,
      workDir: root,
      env: { [QUICK3D_ENV_VAR]: '/opt/quick3d', PATH: '' },
      existsSyncFn: () => true,
      execFileFn,
    });
    expect(ok.selectors).toEqual(['top', 'exterior']);
    expect(ok.seed).toBe(7);
    expect(ok.sha256).toBe(crypto.createHash('sha256').update('glb-stable').digest('hex'));
    expect(fs.readFileSync(ok.objPath!, 'utf8')).toBe('obj-stable');
    expect(fs.readFileSync(ok.exrPath!, 'utf8')).toBe('exr-stable');
    const build = calls.find((args) => args[0] === 'build')!;
    expect(build).toContain('--selector');
    expect(build.filter((arg) => arg === '--selector')).toHaveLength(2);
    expect(build[build.indexOf('--selector') + 1]).toBe('top');

    await expect(
      buildQuick3dAsset({
        inputPath: 'mesh.obj',
        outGlbPath: 'out/mesh.glb',
        verifyDeterminism: true,
        workDir: root,
        env: { [QUICK3D_ENV_VAR]: '/opt/quick3d', PATH: '' },
        existsSyncFn: () => true,
        execFileFn,
      }),
    ).rejects.toThrow(/确定性校验失败/);
  });

  it('refuses to build when quick3d is absent and rejects path escapes', async () => {
    const root = makeTempDir();
    fs.writeFileSync(path.join(root, 'mesh.obj'), 'v 0 0 0\n');
    await expect(
      buildQuick3dAsset({
        inputPath: 'mesh.obj',
        outGlbPath: 'a.glb',
        workDir: root,
        env: { PATH: '' },
        platform: 'darwin',
      }),
    ).rejects.toThrow(Quick3dBuildError);
    await expect(buildQuick3dAsset({ inputPath: '../mesh.obj', outGlbPath: 'a.glb', workDir: root })).rejects.toThrow(
      Quick3dPathError,
    );
    await expect(buildQuick3dAsset({ inputPath: 'mesh.obj', workDir: root, env: { PATH: '' } })).rejects.toThrow(
      /至少指定一个输出/,
    );
  });
});
