import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunBlenderOptions } from '../../blender';
import { generateBlenderStageScript } from './blender-stage-script';
import { runStage3dBuild } from './build';
import { type StageCorrespondence, solveStageCamera } from './camera-solve';
import { buildStage3dPlan, type Stage3dInput, stage3dLightsDocument } from './scale-plan';
import type { Vec3 } from './types';

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-stage3d-'));
  temporary.push(dir);
  return dir;
}

function correspondences(): StageCorrespondence[] {
  const worlds: Vec3[] = [
    [-2, 1, 0],
    [2, 1, 0],
    [2, 3, 0],
    [-2, 3, 0],
    [-2, 1, 2],
    [2, 1, 2],
    [2, 3, 2],
    [-2, 3, 2],
    [0, 2, 1],
  ];
  return worlds.map((world, index) => ({
    id: `p${index}`,
    world,
    pixel: [320 + (1000 * world[0]) / world[1], 240 - (1000 * world[2]) / world[1]],
  }));
}

function stageInput(): Stage3dInput {
  return {
    room: { widthM: 6, depthM: 5, heightM: 3.2 },
    anchors: [
      {
        id: 'z-door',
        kind: 'door',
        dimensionM: 0.9,
        toleranceM: 0.02,
        confidence: 'inferred',
        worldPos: [2, 3, 1],
        sizeM: [0.9, 0.1, 2],
      },
      {
        id: 'a-table',
        kind: 'table',
        dimensionM: 1.2,
        toleranceM: 0.01,
        confidence: 'measured',
        worldPos: [0, 2, 0.4],
        sizeM: [1.2, 0.8, 0.8],
      },
    ],
    lights: [{ id: 'key', type: 'area', worldPos: [1, -1, 2.8], colorHex: '#FFEEAA', energy: 450 }],
  };
}

describe('Stage3D metric scale plan', () => {
  it('validates measurements and emits a sorted floor-plan and lights coordinate table', () => {
    const plan = buildStage3dPlan(stageInput());
    expect(plan.units).toBe('meters');
    expect(plan.anchors.map((anchor) => anchor.id)).toEqual(['a-table', 'z-door']);
    expect(plan.floor_plan.anchors[0]).toEqual({
      id: 'a-table',
      world_pos: [0, 2, 0.4],
      size_m: [1.2, 0.8, 0.8],
      bounds_min: [-0.6, 1.6, 0],
      bounds_max: [0.6, 2.4, 0.8],
    });
    expect(stage3dLightsDocument(plan).lights[0]).toEqual({
      id: 'key',
      type: 'area',
      world_pos: [1, -1, 2.8],
      color_hex: '#ffeeaa',
      energy: 450,
    });
  });

  it('rejects zero, negative, non-finite, and duplicate metric inputs', () => {
    const zero = stageInput();
    zero.room!.widthM = 0;
    expect(() => buildStage3dPlan(zero)).toThrow('大于零');
    const negative = stageInput();
    negative.anchors[0]!.sizeM[1] = -1;
    expect(() => buildStage3dPlan(negative)).toThrow('大于零');
    const invalid = stageInput();
    invalid.lights![0]!.energy = Number.NaN;
    expect(() => buildStage3dPlan(invalid)).toThrow('大于零');
    const duplicate = stageInput();
    duplicate.anchors[1]!.id = duplicate.anchors[0]!.id;
    expect(() => buildStage3dPlan(duplicate)).toThrow('重复');
  });
});

describe('Stage3D Blender script and build orchestration', () => {
  it('emits deterministic offline Blender 5.x scene, camera, lights, exports, and wireframe code', () => {
    const plan = buildStage3dPlan(stageInput());
    const camera = solveStageCamera(correspondences(), { width: 640, height: 480 });
    const script = generateBlenderStageScript(plan, camera, { renderWireframe: true });
    expect(script).toBe(generateBlenderStageScript(plan, camera, { renderWireframe: true }));
    for (const token of [
      'stage.blend',
      'stage.glb',
      'lights.json',
      'wireframe-overlay.png',
      'BLENDER_EEVEE_NEXT',
      'export_scene.gltf',
    ]) {
      expect(script).toContain(token);
    }
    expect(script).toContain('RENDER_WIREFRAME = True');
    expect(script).not.toContain('requests.');
    expect(script).not.toContain('urllib.');
  });

  it('keeps all portable artifacts and returns available=false when Blender is absent', async () => {
    const outDir = path.join(tempDir(), 'stage');
    const runner = vi.fn(async (_options: RunBlenderOptions) => ({
      ok: false,
      code: 2 as const,
      data: null,
      stdout: '',
      stderr: '',
      error: 'install Blender',
      executable: null,
    }));
    const result = await runStage3dBuild({
      input: stageInput(),
      correspondences: correspondences(),
      imageSize: { width: 640, height: 480 },
      outDir,
      renderWireframe: true,
      blenderRunner: runner,
    });
    expect(runner).toHaveBeenCalledOnce();
    expect(runner.mock.calls[0]![0].script).toBe(path.join(outDir, 'build_stage.py'));
    expect(result.blender).toMatchObject({ requested: true, available: false, ran: false, code: 2 });
    for (const file of ['stage3d-plan.json', 'lights.json', 'camera-solution.json', 'build_stage.py']) {
      expect(fs.statSync(path.join(outDir, file)).size).toBeGreaterThan(0);
    }
    expect(fs.existsSync(path.join(outDir, 'stage.blend'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(result.stage3dPlanPath, 'utf8')).kind).toBe('onset-mimic-stage3d-plan');
    expect(result.wireframeOverlayPath).toBe(path.join(outDir, 'wireframe-overlay.png'));
  });

  it('does not invoke Blender unless execution or wireframe rendering was requested', async () => {
    const runner = vi.fn();
    const result = await runStage3dBuild({
      input: stageInput(),
      correspondences: correspondences(),
      imageSize: { width: 640, height: 480 },
      outDir: path.join(tempDir(), 'script-only'),
      blenderRunner: runner,
    });
    expect(runner).not.toHaveBeenCalled();
    expect(result.blender).toEqual({ requested: false, available: null, ran: false, code: null });
  });
});
