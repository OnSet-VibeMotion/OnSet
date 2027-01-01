import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type BlenderDetection, BlenderSkipGpuEnv } from './detect';
import type { ExecFileFn } from './exec';
import { builtinPythonSource } from './py_tools';
import { parseBlenderJson, type RunBlenderOptions, runBlender } from './runner';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-blender-runner-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const detection: BlenderDetection = {
  installed: true,
  executable: '/mock/blender',
  version: { major: 5, minor: 3, patch: 0, raw: '5.3.0' },
  supported: true,
  installHint: '',
};

function options(overrides: Partial<RunBlenderOptions> = {}): RunBlenderOptions {
  return { tool: 'env_report', empty: true, detection, tempRoot: os.tmpdir(), ...overrides };
}

function json(record: unknown): string {
  return `log line\nONSET_BLENDER_JSON:${JSON.stringify(record)}\n`;
}

describe('secure built-in and user-script execution', () => {
  it('uses execFile argv, forwards timeout/environment, parses JSON, and removes generated scripts', async () => {
    let generated = '';
    let seenArgs: readonly string[] = [];
    const exec = vi.fn<ExecFileFn>(async (file, args, opts) => {
      expect(file).toBe('/mock/blender');
      seenArgs = args;
      generated = args[args.indexOf('--python') + 1]!;
      expect(fs.readFileSync(generated, 'utf8')).toContain('def env_report');
      expect(opts.timeoutMs).toBe(120_000);
      expect(opts.env?.BLENDER_EXE).toBe('/mock/blender');
      return { stdout: json({ ok: true, tool: 'env_report', cycles_devices: [] }), stderr: '' };
    });
    const result = await runBlender(options({ execFileFn: exec }));
    expect(result).toMatchObject({ ok: true, code: 0, data: { tool: 'env_report' } });
    expect(exec.mock.calls[0]?.[2].env?.[BlenderSkipGpuEnv]).toBeUndefined();

    const skipped = vi.fn<ExecFileFn>(async (_file, _args, opts) => {
      expect(opts.env?.[BlenderSkipGpuEnv]).toBe('1');
      return { stdout: json({ ok: true }), stderr: '' };
    });
    await runBlender(options({ execFileFn: skipped, skipGpu: true, env: { [BlenderSkipGpuEnv]: '0' } }));

    const passed = vi.fn<ExecFileFn>(async (_file, _args, opts) => {
      expect(opts.env?.[BlenderSkipGpuEnv]).toBe('0');
      return { stdout: json({ ok: true }), stderr: '' };
    });
    await runBlender(options({ execFileFn: passed, env: { KEEP: '1', [BlenderSkipGpuEnv]: '0' } }));
    expect(seenArgs.slice(0, 4)).toEqual(['--background', '--factory-startup', '--python-exit-code', '1']);
    expect(seenArgs.at(-1)).toBe('--empty');
    expect(generated).not.toBe('');
    expect(fs.existsSync(generated)).toBe(false);
    expect(fs.existsSync(path.dirname(generated))).toBe(false);
    expect(exec).toHaveBeenCalledOnce();
  });

  it('wraps a user script with empty/save handling and preserves tool arguments', async () => {
    const root = tempDir();
    const script = path.join(root, 'custom.py');
    const blend = path.join(root, 'input.blend');
    fs.writeFileSync(script, 'print("hello")');
    fs.writeFileSync(blend, 'blend');
    let generated = '';
    let seen: readonly string[] = [];
    const result = await runBlender(
      options({
        script,
        tool: undefined,
        empty: false,
        blend,
        save: path.join(root, 'saved.blend'),
        args: ['--flag', 'value with spaces'],
        execFileFn: async (_file, args) => {
          seen = args;
          generated = args[args.indexOf('--python') + 1]!;
          const source = fs.readFileSync(generated, 'utf8');
          expect(source).toContain(script);
          expect(source).toContain('save_as_mainfile');
          return { stdout: json({ ok: true, saved: path.join(root, 'saved.blend') }), stderr: '' };
        },
      }),
    );
    expect(result.ok).toBe(true);
    const blendIdx = seen.indexOf(blend);
    expect(blendIdx).toBeGreaterThan(0);
    expect(seen[blendIdx - 1]).toBe('--disable-autoexec');
    expect(seen.slice(-3)).toEqual(['--', '--flag', 'value with spaces']);
    expect(fs.existsSync(generated)).toBe(false);
  });

  it('allows explicit opt-out from --disable-autoexec when opening a .blend', async () => {
    const root = tempDir();
    const script = path.join(root, 'custom.py');
    const blend = path.join(root, 'input.blend');
    fs.writeFileSync(script, 'print("hello")');
    fs.writeFileSync(blend, 'blend');
    let seen: readonly string[] = [];
    const result = await runBlender(
      options({
        script,
        tool: undefined,
        empty: false,
        blend,
        disableAutoexec: false,
        execFileFn: async (_file, args) => {
          seen = args;
          return { stdout: json({ ok: true }), stderr: '' };
        },
      }),
    );
    expect(result.ok).toBe(true);
    expect(seen).toContain(blend);
    expect(seen).not.toContain('--disable-autoexec');
  });

  it('ships all three real built-in Python tools', () => {
    const source = builtinPythonSource();
    expect(source).toContain('def env_report');
    expect(source).toContain('def export_glb_qa');
    expect(source).toContain('def render_batch');
    expect(source).toContain('bpy.ops.import_scene.gltf');
    expect(source).toContain('sec_per_image');
    expect(source).toContain('BLENDER_WORKBENCH');
  });
});

describe('external skills protocol', () => {
  it('runs external tools through Python with runner flags before the argument separator', async () => {
    const root = tempDir();
    const external = path.join(root, 'run_in_blender.py');
    const blend = path.join(root, 'asset.blend');
    fs.writeFileSync(external, '# external runner');
    fs.writeFileSync(blend, 'asset');
    let seen: readonly string[] = [];
    const result = await runBlender(
      options({
        tool: 'qa_check',
        blend,
        empty: false,
        externalSkillsPath: external,
        pythonExecutable: '/usr/bin/python3',
        requirePass: true,
        save: path.join(root, 'checked.blend'),
        args: ['--objects', 'Chair'],
        execFileFn: async (file, args, opts) => {
          expect(file).toBe('/usr/bin/python3');
          expect(opts.env?.BLENDER_EXE).toBe('/mock/blender');
          seen = args;
          return { stdout: json({ ok: true, pass: true }), stderr: '' };
        },
      }),
    );
    expect(result.code).toBe(0);
    expect(seen).toEqual([
      external,
      '--blend',
      blend,
      '--tool',
      'qa_check',
      '--save',
      path.join(root, 'checked.blend'),
      '--require-pass',
      '--',
      '--objects',
      'Chair',
    ]);
  });

  it('returns code 2 with an actionable message when external skills are absent', async () => {
    const result = await runBlender(options({ tool: 'qa_check', execFileFn: vi.fn() }));
    expect(result).toMatchObject({ ok: false, code: 2 });
    expect(result.error).toContain('@el4cteo/blender-skills');
  });
});

describe('protocol statuses, validation, and cancellation', () => {
  it('maps require-pass failures to exit code 3', async () => {
    for (const stdout of [json({ ok: true, pass: false }), json({ ok: true })]) {
      const result = await runBlender(options({ requirePass: true, execFileFn: async () => ({ stdout, stderr: '' }) }));
      expect(result).toMatchObject({ ok: false, code: 3 });
      expect(result.error).toContain('pass=true');
    }
  });

  it('normalizes process errors and ok=false to protocol codes', async () => {
    for (const [processCode, expected] of [
      [1, 1],
      [2, 2],
      [3, 3],
      [137, 1],
    ] as const) {
      const result = await runBlender(
        options({ execFileFn: async () => ({ stdout: '', stderr: 'failure', code: processCode }) }),
      );
      expect(result.code).toBe(expected);
      expect(result.ok).toBe(false);
    }
    const falseResult = await runBlender(
      options({ execFileFn: async () => ({ stdout: json({ ok: false, error: 'bad script' }), stderr: '' }) }),
    );
    expect(falseResult.code).toBe(1);
  });

  it('returns missing and unsupported Blender as graceful code 2 results', async () => {
    const missing = await runBlender(
      options({
        detection: {
          installed: false,
          executable: null,
          version: null,
          supported: false,
          installHint: 'install Blender',
        },
      }),
    );
    expect(missing).toMatchObject({ code: 2, error: 'install Blender', executable: null });
    const unsupported = await runBlender(
      options({ detection: { ...detection, supported: false, installHint: 'upgrade' } }),
    );
    expect(unsupported).toMatchObject({ code: 2, error: 'upgrade' });
  });

  it('rejects traversal, NUL bytes, conflicting modes, and invalid tool names before execution', async () => {
    const exec = vi.fn<ExecFileFn>();
    for (const opts of [
      options({ args: ['--out', '../escape'], execFileFn: exec }),
      options({ args: ['--out=..\\escape'], execFileFn: exec }),
      options({ args: ['--out', 'bad\0path'], execFileFn: exec }),
      options({ script: 'x.py', execFileFn: exec }),
      options({ tool: undefined, execFileFn: exec }),
      options({ blend: 'x.blend', empty: true, execFileFn: exec }),
      options({ tool: 'bad-name', execFileFn: exec }),
      options({ timeoutMs: 0, execFileFn: exec }),
    ]) {
      await expect(runBlender(opts)).rejects.toThrow();
    }
    expect(exec).not.toHaveBeenCalled();
  });

  it('propagates aborts and still cleans up the isolated script directory', async () => {
    const controller = new AbortController();
    controller.abort();
    let generated = '';
    await expect(
      runBlender(
        options({
          signal: controller.signal,
          execFileFn: async (_file, args) => {
            generated = args[args.indexOf('--python') + 1]!;
            throw Object.assign(new Error('aborted'), { name: 'AbortError' });
          },
        }),
      ),
    ).rejects.toThrow('aborted');
    expect(fs.existsSync(path.dirname(generated))).toBe(false);
  });

  it('parses sentinel records and the final standard JSON object while ignoring logs', () => {
    expect(parseBlenderJson('noise\n{"ok":true,"value":1}\n')).toEqual({ ok: true, value: 1 });
    expect(parseBlenderJson('{"ok":false}\nONSET_BLENDER_JSON:{"ok":true,"pass":true}\n')).toEqual({
      ok: true,
      pass: true,
    });
    expect(parseBlenderJson('not json\n[1,2]\n')).toBeNull();
  });
});
