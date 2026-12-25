import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { auditBlenderRig, rigAuditPythonSource } from './rig-audit';
import type { RunBlenderOptions } from './runner';

const temps: string[] = [];
function blend(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-rig-audit-test-'));
  temps.push(dir);
  const file = path.join(dir, 'character.blend');
  fs.writeFileSync(file, 'fixture');
  return file;
}
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('read-only Blender rig audit', () => {
  it('generates bounded deterministic pose probes with unconditional restoration', () => {
    const source = rigAuditPythonSource();
    expect(source).toContain('pose_bone.rotation_euler.x += 0.01');
    expect(source).toContain('finally:');
    expect(source).toContain('matrix_basis = basis');
    expect(source).toContain('bpy.context.scene.frame_set(original_frame)');
    expect(source).not.toContain('save_as_mainfile');
    expect(source).not.toContain('bpy.ops.wm.save');
    expect(source).not.toContain('urllib');
    expect(source).not.toContain('requests');
  });

  it('returns a useful cold-read checklist when Blender is unavailable', async () => {
    const result = await auditBlenderRig(blend(), {
      runner: async () => ({
        ok: false,
        code: 2,
        data: null,
        stdout: '',
        stderr: '',
        executable: null,
        error: 'not installed',
      }),
    });
    expect(result).toMatchObject({ ok: true, available: false, reason: 'not installed' });
    expect(result.checklist).toContain('deterministic_pose_probes');
    expect(result.read_ledger).toMatchObject({ blend_writes: 0, blend_saves: 0 });
  });

  it('uses the secure script runner and never requests a save', async () => {
    let seen: RunBlenderOptions | undefined;
    const original = blend();
    const before = fs.statSync(original);
    const result = await auditBlenderRig(original, {
      runner: async (opts) => {
        seen = opts;
        expect(fs.readFileSync(opts.script!, 'utf8')).toContain('"kind": "rig_audit"');
        return {
          ok: true,
          code: 0,
          data: { kind: 'rig_audit', read_only: true, armatures: [] },
          stdout: '',
          stderr: '',
          executable: '/mock/blender',
        };
      },
    });
    expect(seen).toMatchObject({ blend: original });
    expect(seen).not.toHaveProperty('empty');
    expect(seen).not.toHaveProperty('save');
    expect(seen).not.toHaveProperty('tool');
    expect(result).toMatchObject({ ok: true, available: true, audit: { read_only: true } });
    expect(fs.readFileSync(original, 'utf8')).toBe('fixture');
    expect(fs.statSync(original).mtimeMs).toBe(before.mtimeMs);
  });

  it('rejects traversal and non-blend inputs before spawning', async () => {
    await expect(auditBlenderRig('../character.blend')).rejects.toThrow('目录遍历');
    const file = blend().replace(/\.blend$/, '.txt');
    fs.renameSync(blend(), file);
    await expect(auditBlenderRig(file)).rejects.toThrow('.blend');
  });
});
