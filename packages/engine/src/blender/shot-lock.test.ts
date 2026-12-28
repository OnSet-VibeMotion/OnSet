import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodePngRgb } from '../mediaprobe/png_codec';
import {
  calibrateLinearTiming,
  computeShotLockCropBoxes,
  fstopFloorForSize,
  lockBlenderShot,
  parseShotLockContract,
  ShotLockCropFiles,
  ShotLockRuleNames,
  verifyShotLockReceipt,
} from './shot-lock';
import { shotLockPythonSource } from './shot-lock-script';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-shot-lock-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function writeSolidPng(file: string, width: number, height: number): void {
  const rgb = new Uint8Array(width * height * 3);
  rgb.fill(128);
  fs.writeFileSync(file, encodePngRgb({ width, height, rgb }));
}

describe('shot-lock contract and math helpers', () => {
  it('validates shot-lock contracts and rejects unknown or invalid fields', () => {
    const valid = parseShotLockContract({
      shot_id: 'S01',
      frames: 120,
      fps: 24,
      resolution: [1920, 1080],
      size: 'wide',
      camera_zone: [
        [-2, -5, 1],
        [2, 5, 4],
      ],
      subject: [0, 0, 1.2],
      lens_mm: 35,
      must_see: ['HERO'],
      dark_ok: false,
    });
    expect(valid.size).toBe('wide');
    expect(fstopFloorForSize('wide')).toBe(2.8);
    expect(fstopFloorForSize('medium')).toBe(2.0);
    expect(fstopFloorForSize('close')).toBe(1.8);
    expect(() => parseShotLockContract({ shot_id: 'S01', frames: 0, fps: 24, resolution: [100, 100] })).toThrow();
    expect(() =>
      parseShotLockContract({ shot_id: 'S01', frames: 10, fps: 24, resolution: [100, 100], extra: 1 }),
    ).toThrow(/未知字段/);
  });

  it('calibrates 4/16/48 linear timing against sample budget and reach >= 64', () => {
    const fast = calibrateLinearTiming(5.2, 11.6, 60, 4.0);
    expect(fast.per_sample_s).toBeCloseTo(0.2, 5);
    expect(fast.fixed_s).toBeCloseTo(2.0, 5);
    expect(fast.reach_samples).toBe(280);
    expect(fast.time_ok).toBe(true);

    const slow = calibrateLinearTiming(20, 52, 60);
    expect(slow.per_sample_s).toBeCloseTo(1.0, 5);
    expect(slow.fixed_s).toBeCloseTo(4.0, 5);
    expect(slow.reach_samples).toBe(54);
    expect(slow.time_ok).toBe(false);

    const clamped = calibrateLinearTiming(1, 0.5, 10);
    expect(clamped.per_sample_s).toBe(0.001);
    expect(clamped.fixed_s).toBeGreaterThanOrEqual(0);
  });

  it('computes 5 <=960px 1:1 crop boxes and offsets subject crop away from center', () => {
    const boxes4k = computeShotLockCropBoxes(3840, 2160, [0.5, 0.5]);
    for (const box of Object.values(boxes4k)) {
      expect(box[2] - box[0]).toBe(960);
      expect(box[3] - box[1]).toBe(960);
      expect(box[0]).toBeGreaterThanOrEqual(0);
      expect(box[2]).toBeLessThanOrEqual(3840);
      expect(box[1]).toBeGreaterThanOrEqual(0);
      expect(box[3]).toBeLessThanOrEqual(2160);
    }
    expect(boxes4k.s[0]).not.toBe(boxes4k.c[0]);

    const boxes720 = computeShotLockCropBoxes(1280, 720, [0.1, 0.2]);
    for (const box of Object.values(boxes720)) {
      expect(box[2] - box[0]).toBe(720);
      expect(box[3] - box[1]).toBe(720);
    }
  });

  it('generates clean-room Python source reopening with use_scripts=False and 4/16/48 timing', () => {
    const py = shotLockPythonSource();
    expect(py).toContain('use_scripts=False');
    expect(py).toContain('assert_not_symlink');
    expect(py).toContain('O_NOFOLLOW');
    expect(py).toContain('"cameras"');
    expect(py).toContain('"shape_keys"');
    expect(py).toContain('"scenes"');
    expect(py).toContain('node_tree');
    expect(py).toContain('as_delivered["resolution"] == [rx, ry, 100]');
    expect(py).toContain('r.engine == "CYCLES"');
    expect(py).toContain('time_samples(4)');
    expect(py).toContain('time_samples(16)');
    expect(py).toContain('time_samples(48)');
    expect(py).toContain('ONSET_BLENDER_JSON:');
    expect(py).toContain('must_see_ok');
    expect(py).toContain('no_python_drivers_ok');
    expect(py).not.toContain('save_mainfile');
    // DOF check must sit inside the frame_set loop after sc.frame_set(f)
    const loopIdx = py.indexOf('for f in sample_frames:');
    const frameSetIdx = py.indexOf('sc.frame_set(f)', loopIdx);
    const dofIdx = py.indexOf('aperture_fstop', frameSetIdx);
    expect(frameSetIdx).toBeGreaterThan(loopIdx);
    expect(dofIdx).toBeGreaterThan(frameSetIdx);
  });
});

describe('lockBlenderShot integration with mocked runner', () => {
  it('returns structured unavailable payload when Blender is missing', async () => {
    const root = tempDir();
    const blend = path.join(root, 'shot.blend');
    const contract = path.join(root, 'shot.json');
    fs.writeFileSync(blend, 'blend bytes');
    fs.writeFileSync(contract, JSON.stringify({ shot_id: 'S01', frames: 24, fps: 24, resolution: [64, 64] }));
    const res = await lockBlenderShot(blend, {
      contractPath: contract,
      outDir: path.join(root, 'lock'),
      runner: async (opts) => {
        expect(opts.disableAutoexec).toBe(true);
        return {
          ok: false,
          code: 2,
          data: null,
          stdout: '',
          stderr: '',
          error: 'Blender 不可用',
          executable: null,
          installHint: 'install Blender',
        };
      },
    });
    expect(res).toMatchObject({
      ok: true,
      installed: false,
      available: false,
      planned_rules: [...ShotLockRuleNames],
      planned_crops: [...ShotLockCropFiles],
    });
  });

  it('writes and verifies SHA-256 lock receipt and detects tampered crops or .blend', async () => {
    const root = tempDir();
    const blend = path.join(root, 'shot.blend');
    const contract = path.join(root, 'shot.json');
    const outDir = path.join(root, 'lock');
    fs.writeFileSync(blend, 'immutable blend content');
    fs.writeFileSync(contract, JSON.stringify({ shot_id: 'S02', frames: 48, fps: 24, resolution: [64, 64] }));
    const res = await lockBlenderShot(blend, {
      contractPath: contract,
      outDir,
      budgetS: 60,
      runner: async (opts) => {
        expect(opts.disableAutoexec).toBe(true);
        const stageIdx = opts.args!.indexOf('--out');
        const stageDir = opts.args![stageIdx + 1]!;
        fs.mkdirSync(stageDir, { recursive: true });
        writeSolidPng(path.join(stageDir, 'proof_mid.png'), 64, 64);
        const crops: Record<string, { file: string; box: number[] }> = {};
        for (const tag of ['c', 'l', 'r', 's', 'b']) {
          const file = `crop_${tag}.png`;
          writeSolidPng(path.join(stageDir, file), 64, 64);
          crops[tag] = { file, box: [0, 0, 64, 64] };
        }
        const sha = (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(blend)).digest('hex');
        const rules = Object.fromEntries(ShotLockRuleNames.map((r) => [r, true]));
        return {
          ok: true,
          code: 0,
          executable: '/mock/blender',
          stdout: '',
          stderr: '',
          data: {
            ok: true,
            kind: 'shot_lock',
            pass: true,
            blend_sha256: sha,
            as_delivered: { frames: [1, 48], fps: 24, resolution: [64, 64, 100], camera: 'Cam', objects: 3 },
            timing: calibrateLinearTiming(4, 10.4, 60, 2),
            rules,
            rules_failed: [],
            unmeasured: [],
            must_see: {},
            python_drivers: 0,
            crops,
          },
        };
      },
    });
    expect(res.installed).toBe(true);
    if (!res.installed) return;
    expect(res.pass).toBe(true);
    expect(verifyShotLockReceipt(res.receipt_path, blend).ok).toBe(true);

    writeSolidPng(path.join(outDir, 'crop_c.png'), 32, 32);
    expect(verifyShotLockReceipt(res.receipt_path, blend).ok).toBe(false);

    // Full mode receipt must reject emptied proof_files/crops even when pass=true
    const tamperedPath = path.join(outDir, 'tampered-receipt.json');
    fs.writeFileSync(
      tamperedPath,
      JSON.stringify({ ...res.receipt, rules_only: false, pass: true, proof_files: {}, crops: {} }),
    );
    expect(verifyShotLockReceipt(tamperedPath, blend).ok).toBe(false);
    // rules_only mode permits omitting rendered proofs
    fs.writeFileSync(
      tamperedPath,
      JSON.stringify({ ...res.receipt, rules_only: true, pass: true, proof_files: {}, crops: {} }),
    );
    expect(verifyShotLockReceipt(tamperedPath, blend).ok).toBe(true);
  });

  it('passes normalized contract snapshot, rejects symlink targets, and retains failure receipt without camera', async () => {
    const root = tempDir();
    const blend = path.join(root, 'shot.blend');
    const contract = path.join(root, 'shot.json');
    const outDir = path.join(root, 'lock');
    fs.writeFileSync(blend, 'immutable');
    fs.writeFileSync(
      contract,
      JSON.stringify({ shot_id: ' S04 ', frames: 24, fps: 24, resolution: [64, 64], must_see: [' HERO '] }),
    );
    const failRes = await lockBlenderShot(blend, {
      contractPath: contract,
      outDir,
      runner: async (opts) => {
        const cPath = opts.args![opts.args!.indexOf('--contract') + 1]!;
        const snap = JSON.parse(fs.readFileSync(cPath, 'utf8'));
        expect(cPath).not.toBe(contract);
        expect(snap.shot_id).toBe('S04');
        expect(snap.must_see).toEqual(['HERO']);
        // Mutating original contract must not affect the snapshot already read
        fs.writeFileSync(contract, JSON.stringify({ shot_id: 'CHANGED', frames: 24, fps: 24, resolution: [64, 64] }));
        const sha = (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(blend)).digest('hex');
        return {
          ok: true,
          code: 0,
          executable: '/mock/blender',
          stdout: '',
          stderr: '',
          data: {
            ok: true,
            kind: 'shot_lock',
            pass: false,
            blend_sha256: sha,
            as_delivered: { frames: [1, 24], fps: 24, resolution: [64, 64, 100], camera: null, objects: 0 },
            timing: null,
            rules: { camera_ok: false },
            rules_failed: ['camera_ok'],
            unmeasured: [],
            must_see: {},
            python_drivers: 0,
            crops: {},
            errors: ['timing: missing camera or cycles engine'],
          },
        };
      },
    });
    expect(failRes.installed).toBe(true);
    if (!failRes.installed) return;
    expect(failRes.pass).toBe(false);
    expect(failRes.receipt.shot_id).toBe('S04');
    expect(failRes.receipt.rules_failed).toContain('camera_ok');
    expect(fs.existsSync(failRes.receipt_path)).toBe(true);

    // Pre-existing symlink crop_c.png pointing at source .blend must be rejected without touching .blend
    if (process.platform !== 'win32') {
      const symDir = path.join(root, 'sym-lock');
      fs.mkdirSync(symDir, { recursive: true });
      fs.symlinkSync(blend, path.join(symDir, 'crop_c.png'));
      await expect(lockBlenderShot(blend, { contractPath: contract, outDir: symDir })).rejects.toThrow(/符号链接/);
      expect(fs.readFileSync(blend, 'utf8')).toBe('immutable');
    }
  });

  it('rejects if runner mutates the source .blend', async () => {
    const root = tempDir();
    const blend = path.join(root, 'shot.blend');
    const contract = path.join(root, 'shot.json');
    fs.writeFileSync(blend, 'before');
    fs.writeFileSync(contract, JSON.stringify({ shot_id: 'S03', frames: 24, fps: 24, resolution: [64, 64] }));
    await expect(
      lockBlenderShot(blend, {
        contractPath: contract,
        outDir: path.join(root, 'lock'),
        runner: async () => {
          fs.writeFileSync(blend, 'mutated');
          return { ok: true, code: 0, data: {}, stdout: '', stderr: '', executable: '/mock/blender' };
        },
      }),
    ).rejects.toThrow(/意外改写/);
  });
});
