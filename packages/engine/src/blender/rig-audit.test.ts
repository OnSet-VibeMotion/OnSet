import { spawnSync } from 'node:child_process';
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
const python = process.platform === 'win32' ? 'python' : 'python3';
const hasPython = spawnSync(python, ['--version'], { stdio: 'ignore' }).status === 0;

describe('read-only Blender rig audit', () => {
  it('generates bounded deterministic pose probes with unconditional restoration', () => {
    const source = rigAuditPythonSource();
    expect(source).toContain('pose_bone.rotation_euler.x += 0.01');
    expect(source).toContain('finally:');
    expect(source).toContain('restore_pose_channels(pose_bone, saved[pose_bone.name])');
    expect(source).not.toContain('pose_bone.matrix_basis =');
    expect(source).toContain('original_subframe = bpy.context.scene.frame_subframe');
    expect(source.split('bpy.context.scene.frame_set(original_frame, subframe=original_subframe)')).toHaveLength(3);
    expect(source).not.toContain('save_as_mainfile');
    expect(source).not.toContain('bpy.ops.wm.save');
    expect(source).not.toContain('urllib');
    expect(source).not.toContain('requests');
  });

  it.skipIf(!hasPython)('probes nonzero ZYX channels in place and restores unnormalized quaternion channels', () => {
    const source = rigAuditPythonSource();
    expect(source).not.toContain('rotation_mode = "XYZ"');
    const helpers = source.slice(source.indexOf('def matrix_delta'), source.indexOf('armatures ='));
    const script = String.raw`
import math
${helpers}

class Vector(list):
    def copy(self):
        return Vector(self)
    @property
    def x(self):
        return self[0]
    @x.setter
    def x(self, value):
        self[0] = value

class Bone:
    def __init__(self, mode):
        self._rotation_mode = mode
        self.mode_writes = []
        self.location = Vector([0, 0, 0])
        self.rotation_euler = Vector([0.4, 0.5, 0.6])
        self.rotation_quaternion = Vector([2, 0, 0, 0])
        self.rotation_axis_angle = Vector([0, 0, 0, 1])
        self.scale = Vector([1, 1, 1])
        self.matrix_basis = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    @property
    def rotation_mode(self):
        return self._rotation_mode
    @rotation_mode.setter
    def rotation_mode(self, value):
        self.mode_writes.append(value)
        self._rotation_mode = value

bone = Bone("ZYX")
saved = save_pose_channels(bone)
probe_rotation(bone)
assert bone.rotation_mode == "ZYX"
assert bone.mode_writes == []
assert abs(bone.rotation_euler.x - 0.41) < 0.000001
assert list(bone.rotation_euler)[1:] == [0.5, 0.6]
restore_pose_channels(bone, saved)
assert bone.mode_writes == ["ZYX"]
assert pose_restored(bone, saved)

bone = Bone("QUATERNION")
saved = save_pose_channels(bone)
bone.rotation_mode = "XYZ"
bone.rotation_quaternion = Vector([1, 0, 0, 0])
bone.rotation_axis_angle = Vector([1, 1, 0, 0])
restore_pose_channels(bone, saved)
assert bone.rotation_mode == "QUATERNION"
assert list(bone.rotation_quaternion) == [2, 0, 0, 0]
assert list(bone.rotation_axis_angle) == [0, 0, 0, 1]
assert pose_restored(bone, saved)
bone.rotation_quaternion = Vector([1, 0, 0, 0])
assert not pose_restored(bone, saved)
`;
    const ran = spawnSync(python, ['-c', script], { encoding: 'utf8' });
    expect(ran.status, ran.stderr).toBe(0);
  });

  it('counts only enabled deform-bone weights for unweighted vertices', () => {
    const source = rigAuditPythonSource();
    expect(source).toContain('deform_bones = {bone.name for bone in obj.data.bones if bone.use_deform}');
    expect(source).toContain(
      'deform_groups = {group.index for group in mesh.vertex_groups if group.name in deform_bones}',
    );
    expect(source).toContain(
      'if sum(group.weight for group in vertex.groups if group.index in deform_groups) < 0.000001',
    );
  });

  it('encodes every non-finite float as null while preserving probe issues', () => {
    const source = rigAuditPythonSource();
    expect(source).toContain('return round(number, digits) if math.isfinite(number) else None');
    expect(source).toContain('return max(deltas) if all(math.isfinite(value) for value in deltas) else math.nan');
    expect(source).toContain('"matrix_delta": round_float(delta, 8)');
    expect(source).toContain('"influence": round_float(constraint.influence, 6)');
    expect(source).toContain('return [round_float(value, 6) for value in values]');
    expect(source).toContain('issues.append("non_finite_probe_matrix:" + pose_bone.name)');
    expect(source).toContain('allow_nan=False');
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
        installHint: 'install Blender',
      }),
    });
    expect(result).toMatchObject({ ok: true, available: false, reason: 'not installed' });
    expect(result.checklist).toContain('deterministic_pose_probes');
    expect(result.read_ledger).toMatchObject({ blend_writes: 0, blend_saves: 0 });
  });

  it('does not treat a launched process exit code 2 as Blender unavailability', async () => {
    await expect(
      auditBlenderRig(blend(), {
        runner: async () => ({
          ok: false,
          code: 2,
          data: null,
          stdout: '',
          stderr: '',
          executable: '/mock/blender',
          error: 'Blender 执行失败（退出码 2）',
        }),
      }),
    ).rejects.toMatchObject({ code: 2, message: 'Blender 执行失败（退出码 2）' });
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
