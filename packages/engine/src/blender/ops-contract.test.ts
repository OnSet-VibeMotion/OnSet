import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type BlenderOpBatch,
  buildDryRunPlan,
  compileOpBatchScript,
  opFamilyOf,
  parseOpBatchFile,
  runBlenderOps,
  validateOpBatch,
} from './index';

const dirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-blender-ops-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function fullBatch(): BlenderOpBatch {
  return {
    version: 1,
    name: 'product-stage',
    ops: [
      { op: 'scene.reset', clear_default: true },
      {
        op: 'scene.configure',
        engine: 'BLENDER_EEVEE',
        resolution: [1280, 720],
        fps: 24,
        frame_start: 1,
        frame_end: 48,
        samples: 32,
      },
      { op: 'mesh.primitive', name: 'HeroCube', primitive: 'cube', size: 2, location: [0, 0, 1] },
      { op: 'mesh.primitive', name: 'Ring', primitive: 'torus', radius: 1.5, segments: 24, rings: 12 },
      { op: 'mesh.shade', target: 'Ring', smooth: true },
      { op: 'transform.set', target: 'HeroCube', rotation_deg: [0, 45, 0], scale: [1, 1.2, 1] },
      { op: 'transform.parent', child: 'Ring', parent: 'HeroCube', keep_transform: true },
      {
        op: 'material.create_pbr',
        name: 'BrushedSteel',
        base_color: [0.8, 0.82, 0.85, 1],
        metallic: 0.9,
        roughness: 0.25,
        ior: 1.5,
      },
      { op: 'material.assign', target: 'HeroCube', material: 'BrushedSteel', slot: 0 },
      {
        op: 'light.create',
        name: 'KeyLight',
        light_type: 'AREA',
        energy: 400,
        color: [1, 0.96, 0.9],
        size: 2,
        location: [4, -4, 5],
      },
      {
        op: 'camera.create',
        name: 'MainCam',
        lens_mm: 50,
        location: [5, -6, 3],
        target_point: [0, 0, 1],
        set_active: true,
      },
      { op: 'modifier.add', target: 'HeroCube', name: 'BevelEdges', modifier_type: 'BEVEL', width: 0.04, segments: 3 },
      {
        op: 'rig.create_armature',
        name: 'SimpleRig',
        bones: [
          { name: 'Root', head: [0, 0, 0], tail: [0, 0, 1] },
          { name: 'Tip', head: [0, 0, 1], tail: [0, 0, 2], parent: 'Root', connected: true },
        ],
      },
      { op: 'rig.bind_mesh', mesh: 'HeroCube', armature: 'SimpleRig', mode: 'AUTOMATIC' },
      {
        op: 'animation.keyframe',
        target: 'HeroCube',
        frame: 1,
        property: 'location',
        value: [0, 0, 1],
        interpolation: 'BEZIER',
      },
      { op: 'export.glb', path: 'out/hero.glb', objects: ['HeroCube'], apply_modifiers: true },
      { op: 'export.blend', path: 'out/hero.blend' },
      { op: 'mesh.delete', target: 'Ring' },
    ],
  };
}

describe('declarative Blender JSON op contract', () => {
  it('validates all ten op families and produces deterministic dry-run plans', () => {
    const batch = validateOpBatch(fullBatch());
    expect(batch.ops).toHaveLength(18);
    expect(opFamilyOf(batch.ops[0]!)).toBe('scene');
    const plan = buildDryRunPlan(batch);
    expect(plan.valid).toBe(true);
    expect(plan.op_count).toBe(18);
    expect(plan.families).toEqual([
      'animation',
      'camera',
      'export',
      'light',
      'material',
      'mesh',
      'modifier',
      'rig',
      'scene',
      'transform',
    ]);
    expect(plan.outputs).toEqual(['out/hero.glb', 'out/hero.blend']);
    const dir = tmp();
    const file = path.join(dir, 'ops.json');
    fs.writeFileSync(file, JSON.stringify(fullBatch()));
    const parsed = parseOpBatchFile(file);
    expect(parsed.batch.ops).toHaveLength(18);
    expect(parsed.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects raw code injection, unsafe names, non-finite numbers, traversal, and invalid bone refs', () => {
    const cases: unknown[] = [
      { version: 2, ops: [{ op: 'scene.reset' }] },
      { version: 1, ops: [] },
      { version: 1, ops: [{ op: 'scene.reset', code: 'import os' }] },
      { version: 1, ops: [{ op: 'mesh.delete', target: 'Cube', python: 'os.system("id")' }] },
      { version: 1, ops: [{ op: 'mesh.delete', target: 'Cube', exec: '1+1' }] },
      { version: 1, ops: [{ op: 'mesh.delete', target: 'Cube', driver: 'evil' }] },
      { version: 1, ops: [{ op: 'mesh.delete', target: 'bad__name' }] },
      { version: 1, ops: [{ op: 'mesh.delete', target: 'bad";os.system(1)' }] },
      { version: 1, ops: [{ op: 'mesh.delete', target: 'a'.repeat(64) }] },
      { version: 1, ops: [{ op: 'mesh.primitive', name: 'Box', primitive: 'cube', size: Number.NaN }] },
      { version: 1, ops: [{ op: 'mesh.primitive', name: 'Box', primitive: 'cube', size: Number.POSITIVE_INFINITY }] },
      { version: 1, ops: [{ op: 'mesh.primitive', name: 'Box', primitive: 'cube', segments: 999 }] },
      { version: 1, ops: [{ op: 'transform.set', target: 'Box', scale: [0, 1, 1] }] },
      { version: 1, ops: [{ op: 'transform.set', target: 'Box' }] },
      { version: 1, ops: [{ op: 'transform.parent', child: 'A', parent: 'A' }] },
      { version: 1, ops: [{ op: 'modifier.add', target: 'Box', name: 'Sub', modifier_type: 'SUBSURF', levels: 9 }] },
      { version: 1, ops: [{ op: 'camera.create', name: 'Cam', clip_start: 10, clip_end: 5 }] },
      { version: 1, ops: [{ op: 'export.glb', path: '../escape.glb' }] },
      { version: 1, ops: [{ op: 'export.blend', path: 'out/wrong.glb' }] },
      {
        version: 1,
        ops: [
          {
            op: 'rig.create_armature',
            name: 'Rig',
            bones: [{ name: 'B1', head: [0, 0, 0], tail: [0, 1, 0], parent: 'Missing' }],
          },
        ],
      },
      { version: 1, ops: Array.from({ length: 513 }, () => ({ op: 'scene.reset' })) },
    ];
    for (const bad of cases) {
      expect(() => validateOpBatch(bad)).toThrow();
    }
  });

  it('compiles deterministic Blender 4.5/5.x Python with zero raw interpolation', () => {
    const batch = fullBatch();
    const s1 = compileOpBatchScript(batch, { mode: 'standalone', outBlendPath: '/tmp/out.blend' });
    const s2 = compileOpBatchScript(batch, { mode: 'standalone', outBlendPath: '/tmp/out.blend' });
    expect(s1).toBe(s2);
    expect(s1).toContain('BLENDER_EEVEE_NEXT');
    expect(s1).toContain('channelbags');
    expect(s1).toContain('Emission Color');
    expect(s1).toContain('bmesh.ops.create_cube');
    expect(s1).toContain('json.loads(');
    expect(s1).not.toContain('eval(');
    const daemonScript = compileOpBatchScript(batch, { mode: 'daemon', openBlendPath: '/tmp/in.blend' });
    expect(daemonScript).toContain('use_scripts=False');
    expect(daemonScript).toContain('result = _run_onset_ops(');
  });

  it('runs dry-run without Blender and reports unavailable cleanly when Blender is missing', async () => {
    const batch = fullBatch();
    const dry = await runBlenderOps(batch, { dryRun: true, out: path.join(tmp(), 'out.blend') });
    expect(dry.ok).toBe(true);
    expect(dry.dry_run).toBe(true);
    if (dry.dry_run) {
      expect(dry.script_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(dry.plan.op_count).toBe(18);
    }

    const root = tmp();
    const unavailable = await runBlenderOps(batch, {
      env: { BLENDER_EXE: path.join(root, 'missing-blender'), PATH: '', HOME: root },
      projectDir: root,
    });
    expect(unavailable).toMatchObject({ ok: true, dry_run: false, installed: false, available: false });
  });

  it('automatically rolls back modified .blend and removes partial outputs on failure', async () => {
    const root = tmp();
    const blend = path.join(root, 'scene.blend');
    const outBlend = path.join(root, 'out.blend');
    fs.writeFileSync(blend, 'ORIGINAL_BLEND_BYTES');

    const res = await runBlenderOps(
      { version: 1, ops: [{ op: 'mesh.primitive', name: 'Cube', primitive: 'cube' }] },
      {
        blend,
        out: outBlend,
        checkpoint: true,
        checkpointWorkDir: root,
        runner: async () => {
          fs.writeFileSync(blend, 'CORRUPTED_MID_RUN');
          fs.writeFileSync(outBlend, 'PARTIAL_OUT');
          return {
            ok: false,
            code: 1,
            data: { ok: false, error: 'boom', failed_index: 0, failed_op: 'mesh.primitive' },
            stdout: '',
            stderr: 'boom',
            error: 'boom',
            executable: '/mock/blender',
          };
        },
      },
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.rolled_back).toBe(true);
      expect(res.failed_index).toBe(0);
      expect(res.failed_op).toBe('mesh.primitive');
      expect(res.rollback_restored?.verified).toBe(true);
    }
    expect(fs.readFileSync(blend, 'utf8')).toBe('ORIGINAL_BLEND_BYTES');
    expect(fs.existsSync(outBlend)).toBe(false);
  });

  it('executes via warm daemon and rolls back when daemon returns error', async () => {
    const root = tmp();
    const blend = path.join(root, 'scene.blend');
    fs.writeFileSync(blend, 'DAEMON_ORIG');

    const okRes = await runBlenderOps(
      { version: 1, ops: [{ op: 'scene.reset' }] },
      {
        blend,
        daemon: {
          request: async () => ({
            ok: true,
            available: true,
            id: 'd-1',
            data: { result: { applied: 1, steps: [{ index: 0, op: 'scene.reset' }], outputs: [] } } as any,
          }),
        },
      },
    );
    expect(okRes).toMatchObject({ ok: true, installed: true, executable: 'daemon', applied: 1 });

    const failRes = await runBlenderOps(
      { version: 1, ops: [{ op: 'scene.reset' }] },
      {
        blend,
        checkpoint: true,
        checkpointWorkDir: root,
        daemon: {
          request: async () => {
            fs.writeFileSync(blend, 'DAEMON_CORRUPT');
            return { ok: false, available: true, id: 'd-2', error: { message: 'daemon crash' } };
          },
        },
      },
    );
    expect(failRes.ok).toBe(false);
    expect(failRes.rolled_back).toBe(true);
    expect(fs.readFileSync(blend, 'utf8')).toBe('DAEMON_ORIG');
  });
});
