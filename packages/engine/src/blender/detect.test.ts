import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BlenderSkipGpuEnv,
  blenderVersionSupported,
  detectBlender,
  parseBlenderVersion,
  RecommendedBlenderSkillsVersion,
} from './detect';
import type { ExecFileFn } from './exec';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-blender-detect-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function versionExec(output = 'Blender 5.3.0\nbuild hash: abc'): ExecFileFn {
  return vi.fn(async () => ({ stdout: output, stderr: '', code: 0 }));
}

describe('Blender version parsing and support policy', () => {
  it('parses semver and supports 4.2 LTS, 5.2 LTS, 5.3.x, and newer major versions', () => {
    for (const raw of ['4.2.0', '4.2.13', '5.2.0', '5.3.0', '5.3.1', '5.3.2', '6.0.0']) {
      const parsed = parseBlenderVersion(`Blender ${raw}`)!;
      expect(parsed.raw).toBe(raw);
      expect(blenderVersionSupported(parsed)).toBe(true);
    }
    expect(parseBlenderVersion('Blender 4.2')?.raw).toBe('4.2.0');
    expect(parseBlenderVersion('Blender 5.3.1\nbuild date: 2026-12-16')?.patch).toBe(1);
    for (const raw of ['3.6.0', '4.0.0', '4.1.9']) {
      expect(blenderVersionSupported(parseBlenderVersion(`Blender ${raw}`)!)).toBe(false);
    }
    expect(parseBlenderVersion('not blender')).toBeNull();
    expect(RecommendedBlenderSkillsVersion).toBe('2.1.4');
  });
});

describe('cross-platform Blender and external skills discovery', () => {
  it('returns a clean optional missing result without executing anything', async () => {
    const exec = vi.fn<ExecFileFn>();
    const result = await detectBlender({
      env: { PATH: '', HOME: '/missing' },
      platform: 'linux',
      projectDir: '/project',
      existsSyncFn: () => false,
      execFileFn: exec,
    });
    expect(result).toMatchObject({ installed: false, executable: null, version: null, supported: false });
    expect(result.installHint).toContain('BLENDER_EXE');
    expect(result.installHint).toContain('可选依赖');
    expect(result.installHint).toContain(RecommendedBlenderSkillsVersion);
    expect(result.installHint).toContain(BlenderSkipGpuEnv);
    expect(exec).not.toHaveBeenCalled();
  });

  it('prioritizes BLENDER_EXE and detects project .agents skills', async () => {
    const root = tempDir();
    const executable = path.join(root, 'custom-blender');
    const skill = path.join(root, '.agents/skills/blender-core/scripts/run_in_blender.py');
    fs.writeFileSync(executable, '');
    fs.mkdirSync(path.dirname(skill), { recursive: true });
    fs.writeFileSync(skill, '# runner');
    const exec = versionExec();
    const result = await detectBlender({
      env: { BLENDER_EXE: executable, PATH: '' },
      platform: 'linux',
      projectDir: root,
      execFileFn: exec,
    });
    expect(result).toMatchObject({ installed: true, executable, supported: true, externalSkillsPath: skill });
    expect(result.version).toMatchObject({ major: 5, minor: 3, patch: 0, raw: '5.3.0' });
    expect(exec).toHaveBeenCalledWith(
      executable,
      ['--version'],
      expect.objectContaining({ timeoutMs: 10_000, env: expect.objectContaining({ [BlenderSkipGpuEnv]: '1' }) }),
    );
  });

  it('passes BAS_SKIP_GPU through and can force the headless probe to enumerate GPUs', async () => {
    const root = tempDir();
    const executable = path.join(root, 'blender');
    fs.writeFileSync(executable, '');
    const passed = vi.fn<ExecFileFn>(async () => ({ stdout: 'Blender 5.3.1', stderr: '', code: 0 }));
    await detectBlender({
      env: { BLENDER_EXE: executable, PATH: '', [BlenderSkipGpuEnv]: '0' },
      platform: 'linux',
      skipGpu: false,
      execFileFn: passed,
    });
    expect(passed.mock.calls[0]?.[2].env?.[BlenderSkipGpuEnv]).toBeUndefined();

    const forced = vi.fn<ExecFileFn>(async () => ({ stdout: 'Blender 5.3.1', stderr: '', code: 0 }));
    await detectBlender({
      env: { BLENDER_EXE: executable, PATH: '', [BlenderSkipGpuEnv]: '0' },
      platform: 'linux',
      skipGpu: true,
      execFileFn: forced,
    });
    expect(forced.mock.calls[0]?.[2].env?.[BlenderSkipGpuEnv]).toBe('1');
  });

  it('falls back to PATH and macOS home Applications deterministically', async () => {
    const pathResult = await detectBlender({
      env: { PATH: '/opt/tools:/other', HOME: '/home/test' },
      platform: 'linux',
      existsSyncFn: (file) => file === '/opt/tools/blender',
      execFileFn: versionExec('Blender 4.2.1'),
    });
    expect(pathResult.executable).toBe('/opt/tools/blender');
    expect(pathResult.version?.raw).toBe('4.2.1');

    const homeBlender = '/home/test/Applications/Blender.app/Contents/MacOS/Blender';
    const homeSkill = '/home/test/.claude/skills/blender-core/scripts/run_in_blender.py';
    const result = await detectBlender({
      env: { PATH: '', HOME: '/home/test' },
      platform: 'darwin',
      existsSyncFn: (file) => file === homeBlender || file === homeSkill,
      execFileFn: versionExec(),
    });
    expect(result.executable).toBe(homeBlender);
    expect(result.externalSkillsPath).toBe(homeSkill);
  });

  it('selects the highest Windows installation semver, not lexical directory order', async () => {
    const root = 'C:\\Program Files\\Blender Foundation';
    const expected = `${root}\\Blender 5.10\\blender.exe`;
    const existing = new Set(['3.6', '4.2', '5.3', '5.10'].map((v) => `${root}\\Blender ${v}\\blender.exe`));
    const calls: string[] = [];
    const result = await detectBlender({
      env: { PATH: '', ProgramFiles: 'C:\\Program Files', USERPROFILE: 'C:\\Users\\test' },
      platform: 'win32',
      existsSyncFn: (file) => existing.has(file),
      readdirSyncFn: (dir) => (dir === root ? ['Blender 5.3', 'Blender 3.6', 'Blender 5.10', 'Blender 4.2'] : []),
      execFileFn: async (file) => {
        calls.push(file);
        return { stdout: 'Blender 5.10.0', stderr: '' };
      },
    });
    expect(result.executable).toBe(expected);
    expect(calls).toEqual([expected]);
    expect(result.supported).toBe(true);
  });

  it('continues after a broken candidate and reports unparseable versions without throwing', async () => {
    const calls: string[] = [];
    const result = await detectBlender({
      env: { BLENDER_EXE: '/broken', PATH: '/usr/bin' },
      platform: 'linux',
      existsSyncFn: (file) => file === '/usr/bin/blender',
      execFileFn: async (file) => {
        calls.push(file);
        if (file === '/broken') throw new Error('ENOENT');
        return { stdout: 'unrecognized version', stderr: '' };
      },
    });
    expect(calls).toEqual(['/broken', '/usr/bin/blender']);
    expect(result).toMatchObject({ installed: true, executable: '/usr/bin/blender', version: null, supported: false });
  });

  it('finds user-home skills even when Blender itself is unavailable', async () => {
    const skill = '/home/test/.agents/skills/blender-core/scripts/run_in_blender.py';
    const result = await detectBlender({
      env: { PATH: '', HOME: '/home/test' },
      platform: 'linux',
      existsSyncFn: (file) => file === skill,
      execFileFn: versionExec(),
    });
    expect(result.installed).toBe(false);
    expect(result.externalSkillsPath).toBe(skill);
  });
});
