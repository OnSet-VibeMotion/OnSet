/**
 * Stage3D orchestration. Clean-room MIT-attributed design; see camera-solve.ts and scale-plan.ts.
 * No upstream source code was copied and no network access is performed.
 */
import path from 'node:path';
import { type BlenderRunResult, type RunBlenderOptions, runBlender } from '../../blender';
import { atomicWrite } from '../../fsutil';
import { marshalIndent } from '../../gojson';
import { generateBlenderStageScript } from './blender-stage-script';
import {
  type CameraSolveOptions,
  type StageCameraSolution,
  type StageCorrespondence,
  solveStageCamera,
} from './camera-solve';
import { buildStage3dPlan, type Stage3dInput, type Stage3dPlan, stage3dLightsDocument } from './scale-plan';
import type { ImageSize } from './types';

export interface Stage3dBuildOptions extends CameraSolveOptions {
  input: Stage3dInput;
  correspondences: StageCorrespondence[];
  imageSize: ImageSize;
  outDir: string;
  emitBlender?: boolean;
  renderWireframe?: boolean;
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** Integration seam; production uses OnSet's secured headless Blender runner. */
  blenderRunner?: (options: RunBlenderOptions) => Promise<BlenderRunResult>;
}

export interface Stage3dBlenderStatus {
  requested: boolean;
  available: boolean | null;
  ran: boolean;
  code: 0 | 1 | 2 | 3 | null;
  error?: string;
  executable?: string | null;
}

export interface Stage3dBuildResult {
  plan: Stage3dPlan;
  camera: StageCameraSolution;
  outDir: string;
  stage3dPlanPath: string;
  lightsPath: string;
  cameraSolutionPath: string;
  buildStagePath: string;
  stageBlendPath: string;
  stageGlbPath: string;
  wireframeOverlayPath?: string;
  blender: Stage3dBlenderStatus;
}

function json(value: unknown): string {
  return `${marshalIndent(value)}\n`;
}

/** Always emits portable plans/scripts before attempting any optional Blender execution. */
export async function runStage3dBuild(options: Stage3dBuildOptions): Promise<Stage3dBuildResult> {
  const outDir = path.resolve(options.outDir);
  const plan = buildStage3dPlan(options.input);
  const camera = solveStageCamera(options.correspondences, options.imageSize, options);
  const paths = {
    stage3dPlanPath: path.join(outDir, 'stage3d-plan.json'),
    lightsPath: path.join(outDir, 'lights.json'),
    cameraSolutionPath: path.join(outDir, 'camera-solution.json'),
    buildStagePath: path.join(outDir, 'build_stage.py'),
    stageBlendPath: path.join(outDir, 'stage.blend'),
    stageGlbPath: path.join(outDir, 'stage.glb'),
  };
  const script = generateBlenderStageScript(plan, camera, { renderWireframe: options.renderWireframe });
  atomicWrite(paths.stage3dPlanPath, json(plan));
  atomicWrite(paths.lightsPath, json(stage3dLightsDocument(plan)));
  atomicWrite(paths.cameraSolutionPath, json(camera));
  atomicWrite(paths.buildStagePath, script, 0o755);
  const requested = Boolean(options.emitBlender || options.renderWireframe);
  const result: Stage3dBuildResult = {
    plan,
    camera,
    outDir,
    ...paths,
    ...(options.renderWireframe ? { wireframeOverlayPath: path.join(outDir, 'wireframe-overlay.png') } : {}),
    blender: { requested, available: null, ran: false, code: null },
  };
  if (!requested) return result;
  const run = await (options.blenderRunner ?? runBlender)({
    script: paths.buildStagePath,
    env: options.env,
    signal: options.signal,
    projectDir: outDir,
  });
  result.blender = {
    requested: true,
    available: run.code !== 2,
    ran: run.code !== 2,
    code: run.code,
    ...(run.error ? { error: run.error } : {}),
    executable: run.executable,
  };
  if (run.code === 1 || run.code === 3)
    throw new Error(`Stage3D Blender 构建失败：${run.error ?? `退出码 ${run.code}`}`);
  return result;
}
