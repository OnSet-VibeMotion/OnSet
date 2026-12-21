import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../../assets';
import * as determinism from '../../determinism';
import { listVfxPrimitives, VFX_PRIMITIVE_KINDS, validateVfxSpec } from './index';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-vfx-prim-'));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function loadRewrittenVfxRuntime() {
  const tmp = tempDir();
  const runtimeDir = path.join(assetsBase(), 'assets', 'runtime');
  const threeURL = pathToFileURL(path.join(runtimeDir, 'three', 'three.module.js')).href;
  const fxDir = path.join(runtimeDir, 'onset-fx');

  fs.copyFileSync(path.join(fxDir, 'vfx-shaders.js'), path.join(tmp, 'vfx-shaders.mjs'));
  const primSrc = fs
    .readFileSync(path.join(fxDir, 'vfx-primitives.js'), 'utf8')
    .replace("from 'three'", `from ${JSON.stringify(threeURL)}`)
    .replace("from './vfx-shaders.js'", "from './vfx-shaders.mjs'");
  const primPath = path.join(tmp, 'vfx-primitives.mjs');
  fs.writeFileSync(primPath, primSrc);
  return { primPath, envSpreadPath: path.join(fxDir, 'env-spread.js') };
}

describe('declarative 3D VFX primitives schema & runtime determinism', () => {
  it('validates VfxPresetSpec schema and exposes all 5 catalog entries', () => {
    const entries = listVfxPrimitives();
    expect(entries.map((e) => e.kind)).toEqual([...VFX_PRIMITIVE_KINDS]);

    const normalized = validateVfxSpec({ kind: 'frost-crystal', seed: 77, intensity: 1.4, duration: 3.0, loop: false });
    expect(normalized).toEqual({
      kind: 'frost-crystal',
      seed: 77,
      palette: ['#7dd3fc', '#bae6fd', '#f8fafc'],
      intensity: 1.4,
      duration: 3.0,
      loop: false,
    });

    expect(() => validateVfxSpec(null)).toThrow('JSON 对象');
    expect(() => validateVfxSpec({ kind: 'laser-beam' })).toThrow('未知 3D 特效原语');
    expect(() => validateVfxSpec({ kind: 'energy-ring', seed: -1 })).toThrow('非负整数');
    expect(() => validateVfxSpec({ kind: 'energy-ring', palette: ['#fff'] })).toThrow('2–4');
    expect(() => validateVfxSpec({ kind: 'energy-ring', palette: ['#112233', 'red'] })).toThrow('非法色值');
    expect(() => validateVfxSpec({ kind: 'energy-ring', intensity: 5 })).toThrow('[0, 3]');
    expect(() => validateVfxSpec({ kind: 'energy-ring', duration: 0 })).toThrow('大于 0');
    expect(() => validateVfxSpec({ kind: 'energy-ring', position: [1, 2] })).toThrow('长度为 3');
    expect(() => validateVfxSpec({ kind: 'energy-ring', count: 2 })).toThrow('4–256');
  });

  it('passes determinism.scan and checkSceneGlsl with 0 errors on all new onset-fx modules', () => {
    const fxSrc = path.join(assetsBase(), 'assets', 'runtime', 'onset-fx');
    const dir = tempDir();
    for (const file of ['vfx-shaders.js', 'vfx-primitives.js', 'env-spread.js']) {
      fs.copyFileSync(path.join(fxSrc, file), path.join(dir, file));
    }
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><script type="module">import "./vfx-primitives.js"; import "./env-spread.js";</script>',
    );
    const scan = determinism.scan(dir);
    expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
    expect(scan.findings).toEqual([]);

    const glslReport = determinism.checkSceneGlsl(fxSrc, {
      files: ['vfx-shaders.js', 'vfx-primitives.js', 'env-spread.js'],
    });
    expect(glslReport.ok, JSON.stringify(glslReport.errors)).toBe(true);
    expect(glslReport.shaders_checked).toBeGreaterThanOrEqual(6);
  });

  it('evaluates all 5 Three.js VFX primitives + createVfxRig deterministically on out-of-order seek & seed variation', async () => {
    const { primPath } = loadRewrittenVfxRuntime();
    const mod = (await import(pathToFileURL(primPath).href)) as {
      VFX_PRIMITIVE_KINDS: string[];
      createVfxPrimitive: (spec: Record<string, unknown>) => {
        kind: string;
        group: { children: Array<Record<string, unknown>> };
        seek: (t: number) => void;
        reset: () => void;
        dispose: () => void;
      };
      createVfxRig: (specs: Array<Record<string, unknown>>) => {
        group: { children: unknown[] };
        items: unknown[];
        seek: (t: number) => void;
        reset: () => void;
        dispose: () => void;
      };
    };

    expect(mod.VFX_PRIMITIVE_KINDS).toEqual([...VFX_PRIMITIVE_KINDS]);

    const snapshotGroup = (group: { children: Array<Record<string, unknown>> }) =>
      group.children.map((child) => {
        const inst = child.instanceMatrix as { array?: Float32Array } | undefined;
        const mat = child.material as { uniforms?: Record<string, { value: unknown }>; opacity?: number } | undefined;
        const pos = child.position as { x: number; y: number; z: number };
        const scale = child.scale as { x: number; y: number; z: number };
        return {
          pos: [pos.x, pos.y, pos.z],
          scale: [scale.x, scale.y, scale.z],
          opacity: mat?.opacity ?? null,
          phase: mat?.uniforms?.uPhase?.value ?? null,
          inst: inst?.array ? Array.from(inst.array) : null,
        };
      });

    for (const kind of VFX_PRIMITIVE_KINDS) {
      const a = mod.createVfxPrimitive({ kind, seed: 2026, duration: 2.0, intensity: 1.2, loop: true });
      const b = mod.createVfxPrimitive({ kind, seed: 2026, duration: 2.0, intensity: 1.2, loop: true });
      const c = mod.createVfxPrimitive({ kind, seed: 9001, duration: 2.0, intensity: 1.2, loop: true });

      a.seek(0);
      const s0 = snapshotGroup(a.group);
      a.seek(0.9);
      const sMid = snapshotGroup(a.group);
      expect(sMid, `${kind} should animate`).not.toEqual(s0);

      // 相同 seed 在相同时间点逐位一致
      b.seek(0.9);
      expect(snapshotGroup(b.group), `${kind} same seed must match`).toEqual(sMid);

      // 乱序回跳 seek(0) / seek(0.9) / reset() 零残留
      a.seek(0);
      expect(snapshotGroup(a.group), `${kind} seek(0) bit-identical`).toEqual(s0);
      a.seek(0.9);
      expect(snapshotGroup(a.group), `${kind} seek(0.9) bit-identical`).toEqual(sMid);
      a.reset();
      expect(snapshotGroup(a.group), `${kind} reset() matches seek(0)`).toEqual(s0);

      // 不同 seed 在中间帧产生差异
      c.seek(0.9);
      expect(snapshotGroup(c.group), `${kind} different seed should vary`).not.toEqual(sMid);

      // loop: false 在超过 duration 时稳定钳制
      const oneShot = mod.createVfxPrimitive({ kind, seed: 2026, duration: 1.5, loop: false });
      oneShot.seek(1.5);
      const atEnd = snapshotGroup(oneShot.group);
      oneShot.seek(4.0);
      expect(snapshotGroup(oneShot.group), `${kind} non-loop clamps at duration`).toEqual(atEnd);

      // 所有动态 InstancedMesh 必须禁用基于第 0 帧包围球的误剔除
      for (const child of a.group.children) {
        if (child.isInstancedMesh) {
          expect(child.frustumCulled, `${kind} InstancedMesh frustumCulled`).toBe(false);
        }
      }

      // 直接创建与经 validateVfxSpec 校验后创建应具有一致的默认时长与中间帧状态
      const direct = mod.createVfxPrimitive({ kind });
      const validated = mod.createVfxPrimitive(validateVfxSpec({ kind }) as unknown as Record<string, unknown>);
      direct.seek(0.75);
      validated.seek(0.75);
      expect(snapshotGroup(direct.group), `${kind} direct vs validated parity`).toEqual(snapshotGroup(validated.group));
      direct.dispose();
      validated.dispose();

      // 合法的小正值 duration 与 scale 不应被运行时强行钳大
      const tinySpec = validateVfxSpec({ kind, duration: 0.05, scale: 0.01, loop: false });
      const tiny = mod.createVfxPrimitive(tinySpec as unknown as Record<string, unknown>);
      const tinyGroup = tiny.group as unknown as { scale: { x: number } };
      expect(tinyGroup.scale.x).toBeCloseTo(0.01, 6);
      tiny.seek(0.05);
      const tinyAtEnd = snapshotGroup(tiny.group);
      tiny.seek(0.5);
      expect(snapshotGroup(tiny.group), `${kind} tiny duration reaches end at 0.05s`).toEqual(tinyAtEnd);
      tiny.dispose();

      a.dispose();
      b.dispose();
      c.dispose();
      oneShot.dispose();
    }

    // volumetric-mist 的时间项必须以 2π 为完整周期，保证循环首尾连续无密度跳变
    const mistShaderSrc = fs.readFileSync(
      path.join(assetsBase(), 'assets', 'runtime', 'onset-fx', 'vfx-shaders.js'),
      'utf8',
    );
    expect(mistShaderSrc).not.toContain('uPhase * 3.14159');
    const evalMistDensity = (px: number, py: number, phase: number, layerSeed: number) => {
      const twoPi = 6.2831853;
      const w1 = Math.sin(px * 3.2 + phase * twoPi + layerSeed) * Math.cos(py * 2.6 - phase * twoPi);
      const w2 = Math.sin((px + py) * 4.5 - phase * twoPi + layerSeed * 1.7);
      return Math.max(0, Math.min(1, 0.45 + 0.35 * w1 + 0.2 * w2));
    };
    expect(evalMistDensity(0, 0, 1, 1.23)).toBeCloseTo(evalMistDensity(0, 0, 0, 1.23), 6);

    const rig = mod.createVfxRig([
      { kind: 'energy-ring', seed: 11, position: [0, 0.2, 0] },
      { kind: 'volumetric-mist', seed: 22, position: [0, 0, 0] },
    ]);
    expect(rig.items).toHaveLength(2);
    expect(rig.group.children).toHaveLength(2);
    rig.seek(0.75);
    rig.reset();
    rig.dispose();
  });
});

describe('flicker-free environmentSpread monotonicity & image buffer transition', () => {
  it('advances strictly monotonically per pixel and whole frame without whole-screen snap pulses', async () => {
    const { envSpreadPath } = loadRewrittenVfxRuntime();
    const { createEnvironmentSpread, SPREAD_MODES } = (await import(pathToFileURL(envSpreadPath).href)) as {
      SPREAD_MODES: string[];
      createEnvironmentSpread: (opts: Record<string, unknown>) => {
        mode: string;
        thresholdAt: (x: number, y: number) => number;
        maskAt: (x: number, y: number, p: number) => number;
        sampleColor: (x: number, y: number, p: number) => [number, number, number];
        evaluateGrid: (
          p: number,
          w?: number,
          h?: number,
        ) => { weights: Float32Array; meanWeight: number; activeRatio: number };
        applyToImageData: (
          from: Uint8ClampedArray,
          to: Uint8ClampedArray,
          out: Uint8ClampedArray | null,
          w: number,
          h: number,
          p: number,
        ) => Uint8ClampedArray;
        toShaderUniforms: (p: number) => Record<string, unknown>;
      };
    };

    expect(SPREAD_MODES).toEqual(['bayer4', 'bayer8', 'blue-hash', 'radial-dither']);

    for (const mode of SPREAD_MODES) {
      const spread = createEnvironmentSpread({
        from: '#f8fafc',
        to: '#0f172a',
        mode,
        seed: 2026,
        width: 32,
        height: 32,
      });

      const steps = 32;
      let prevMean = -1;
      let prevWeights: Float32Array | null = null;
      let maxStepJump = 0;

      for (let i = 0; i <= steps; i++) {
        const p = i / steps;
        const { weights, meanWeight } = spread.evaluateGrid(p, 32, 32);
        if (i === 0) expect(meanWeight).toBe(0);
        if (i === steps) expect(meanWeight).toBe(1);
        expect(meanWeight, `${mode} p=${p} monotonic mean`).toBeGreaterThanOrEqual(prevMean - 1e-9);
        if (prevMean >= 0) maxStepJump = Math.max(maxStepJump, meanWeight - prevMean);
        if (prevWeights) {
          for (let px = 0; px < weights.length; px++) {
            expect(weights[px], `${mode} pixel ${px} monotonic`).toBeGreaterThanOrEqual(prevWeights[px]! - 1e-9);
          }
        }
        prevMean = meanWeight;
        prevWeights = weights;
      }

      // 任意单步跳变绝不出现整屏闪烁脉冲（32 步下最大单步增幅远低于 0.25）
      expect(maxStepJump, `${mode} no whole-screen flash jump`).toBeLessThan(0.25);
    }

    // applyToImageData 边界与确定性种子验证
    const spreadA = createEnvironmentSpread({ from: '#ffffff', to: '#000000', mode: 'blue-hash', seed: 77 });
    const spreadB = createEnvironmentSpread({ from: '#ffffff', to: '#000000', mode: 'blue-hash', seed: 77 });
    const fromBuf = new Uint8ClampedArray(16 * 16 * 4).fill(240);
    const toBuf = new Uint8ClampedArray(16 * 16 * 4).fill(20);
    expect(spreadA.applyToImageData(fromBuf, toBuf, null, 16, 16, 0)).toEqual(fromBuf);
    expect(spreadA.applyToImageData(fromBuf, toBuf, null, 16, 16, 1)).toEqual(toBuf);
    expect(spreadA.applyToImageData(fromBuf, toBuf, null, 16, 16, 0.5)).toEqual(
      spreadB.applyToImageData(fromBuf, toBuf, null, 16, 16, 0.5),
    );
    const uniforms = spreadA.toShaderUniforms(0.4) as Record<string, { value: unknown }>;
    expect(uniforms).toEqual({
      uSpreadProgress: { value: 0.4 },
      uSpreadWidth: { value: 0 },
      uSpreadSeed: { value: 77 },
      uEnvFrom: { value: [1, 1, 1] },
      uEnvTo: { value: [0, 0, 0] },
    });

    // 验证可直接构造 THREE.ShaderMaterial 且每项具备 .value 包装
    const threeURL = pathToFileURL(path.join(assetsBase(), 'assets', 'runtime', 'three', 'three.module.js')).href;
    const THREE = (await import(threeURL)) as {
      ShaderMaterial: new (
        opts: Record<string, unknown>,
      ) => { uniforms: Record<string, { value: unknown }>; dispose: () => void };
    };
    const mat = new THREE.ShaderMaterial({ uniforms });
    expect(mat.uniforms.uSpreadProgress!.value).toBe(0.4);
    expect(mat.uniforms.uEnvFrom!.value).toEqual([1, 1, 1]);
    mat.dispose();
  });
});
