import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as flow from '../../flow';
import { runPrompt } from '../../project/runprompt';
import * as scene from '../../scene';
import { prepareResources } from '../../scene/resources';
import {
  finalizeStageExitState,
  promoteStage,
  StageContractFile,
  StageExitStateFile,
  StagePlanFile,
  StageReadmeFile,
  writeStageExitState,
} from '../../stage';

const temps: string[] = [];
function tempDir(prefix = 'onset-stage-plugin-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function writeBaseScene(dir: string, id: string, extra: Record<string, unknown> = {}): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'transcription.srt'), '1\n00:00:00,000 --> 00:00:02,000\nhello\n');
  fs.writeFileSync(path.join(dir, 'frame.md'), '---\ncanvas: {width_px: 1920, height_px: 1080, fps: 30}\n---\n');
  fs.writeFileSync(
    path.join(dir, 'scene.json'),
    JSON.stringify({
      id,
      duration_seconds: 2,
      output: 'out.mp4',
      transcript: 'transcription.srt',
      text: 'hello',
      ...extra,
    }),
  );
}

describe('stage builtin plugin integration', () => {
  it('keeps non-stage scenes and non-stage orchestrator prompts completely unchanged', () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'onset.conf'), 'RENDERER=codex\n');
    flow.recordFlow(root, { id: 'speech', canvas: 'landscape-16x9' });
    const sDir = path.join(root, 'scenes', 'scene-001');
    writeBaseScene(sDir, 'scene-001');

    const s = scene.load(sDir);
    expect(s.stage).toBeNull();
    const prompt = scene.buildPrompt(s, {});
    expect(prompt).not.toContain('共享舞台');
    const fp = scene.fingerprint(s, 'claude', {});
    expect(Object.keys(fp.parts ?? {}).some((k) => k.startsWith('stage'))).toBe(false);

    // 无 stage-plan.json 时编排提示词不含共享舞台段落
    const plainRun = runPrompt(root, '').prompt.toString('utf8');
    expect(plainRun).not.toContain('共享舞台与多机位分镜（按需生效）');

    // 存在 stage-plan.json 时按需注入 stage-guide.md
    fs.mkdirSync(path.join(root, 'production'), { recursive: true });
    fs.writeFileSync(path.join(root, StagePlanFile), JSON.stringify({ schema: 1, stages: [] }));
    const stageRun = runPrompt(root, '').prompt.toString('utf8');
    expect(stageRun).toContain('共享舞台与多机位分镜（按需生效）');
  });

  it('mounts stage/, stage/enter-state.json and shared_runtimes and computes targeted fingerprints', () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'onset.conf'), 'RENDERER=codex\n');
    const s1Dir = path.join(root, 'scenes', 'scene-001');
    const s2Dir = path.join(root, 'scenes', 'scene-002');
    const s3Dir = path.join(root, 'scenes', 'scene-003');

    writeBaseScene(s1Dir, 'scene-001', {
      stage: { stage_id: 'lab', role: 'master', camera: 'wide' },
    });
    writeBaseScene(s2Dir, 'scene-002', {
      stage: {
        stage_id: 'lab',
        role: 'shot',
        camera: 'closeup',
        enter_state_from: 'scene-001',
        camera_transition: { from: 'wide', to: 'closeup', duration_seconds: 0.8, ease: 'smoothInOut' },
      },
    });
    writeBaseScene(s3Dir, 'scene-003', {
      stage: { stage_id: 'lab', role: 'shot', camera: 'orbit', enter_state_from: 'scene-002' },
    });

    // 主镜头导出并 promote 舞台
    const exp = path.join(s1Dir, 'export', 'stage-lab');
    fs.mkdirSync(exp, { recursive: true });
    fs.writeFileSync(
      path.join(exp, StageContractFile),
      JSON.stringify({
        schema: 1,
        id: 'lab',
        engine: 'threejs',
        entry: 'stage.mjs',
        world_seed: 7,
        actors: [{ id: 'core', initial_position: [0, 1, 0] }],
        cameras: [
          { id: 'wide', position: [0, 4, 12], target: [0, 1, 0], fov: 45 },
          { id: 'closeup', position: [2, 2, 5], target: [0, 1, 0], fov: 35 },
          { id: 'orbit', position: [-5, 3, 6], target: [0, 1, 0], fov: 40 },
        ],
        lighting: { preset: 'studio' },
        shared_runtimes: ['three', 'onset-fx'],
      }),
    );
    fs.writeFileSync(path.join(exp, StageReadmeFile), '# Lab Stage\n');
    fs.writeFileSync(path.join(exp, 'stage.mjs'), 'export function createStage() { return {}; }\n');
    const promoted = promoteStage(root, s1Dir, 'lab');

    // 写入 scene-001 和 scene-002 的确定性 state-exit.json（绑定当前舞台版本 sha256）
    const exit1 = finalizeStageExitState(
      {
        camera: { id: 'wide', position: [0, 4, 12], target: [0, 1, 0], fov: 45 },
        actors: { core: { id: 'core', position: [0, 1, 0], visible: true } },
        lighting: { preset: 'studio' },
      },
      {
        frame: 59,
        atSeconds: 59 / 30,
        stageId: 'lab',
        stageSha256: promoted.sha256,
        sceneId: 'scene-001',
        elapsedMs: 10,
      },
    );
    writeStageExitState(exit1, path.join(s1Dir, StageExitStateFile));

    const exit2 = finalizeStageExitState(
      {
        camera: { id: 'closeup', position: [2, 2, 5], target: [0, 1, 0], fov: 35 },
        actors: { core: { id: 'core', position: [0, 1.5, 0], visible: true } },
        lighting: { preset: 'studio' },
      },
      {
        frame: 59,
        atSeconds: 59 / 30,
        stageId: 'lab',
        stageSha256: promoted.sha256,
        sceneId: 'scene-002',
        elapsedMs: 12,
      },
    );
    writeStageExitState(exit2, path.join(s2Dir, StageExitStateFile));

    const shot2 = scene.load(s2Dir);
    const shot3 = scene.load(s3Dir);
    scene.verifyBlockInputs(shot2);
    scene.verifyBlockInputs(shot3);

    // prepareResources 自动挂载 stage/、stage/enter-state.json 与 vendor/three + vendor/onset-fx
    prepareResources(shot2, {});
    expect(fs.existsSync(path.join(s2Dir, 'stage', 'stage.mjs'))).toBe(true);
    expect(fs.existsSync(path.join(s2Dir, 'stage', 'enter-state.json'))).toBe(true);
    expect(fs.existsSync(path.join(s2Dir, 'vendor', 'three', 'three.module.js'))).toBe(true);
    expect(fs.existsSync(path.join(s2Dir, 'vendor', 'onset-fx', 'stage-host.js'))).toBe(true);

    // 提示词段检查
    expect(scene.buildPrompt(scene.load(s1Dir), {})).toContain('export/stage-lab/');
    const shot2Prompt = scene.buildPrompt(shot2, {});
    expect(shot2Prompt).toContain('stage/stage.mjs');
    expect(shot2Prompt).toContain('stage/enter-state.json');
    expect(shot2Prompt).toContain('blendCameras');

    // 修改 shot3 的 prompt.md 不改变 shot2 的指纹
    const fp2Before = scene.fingerprint(shot2, 'claude', {}).fingerprint;
    const fp3Before = scene.fingerprint(shot3, 'claude', {}).fingerprint;
    fs.writeFileSync(path.join(s3Dir, 'prompt.md'), '修改机位 3 构图\n');
    expect(scene.fingerprint(scene.load(s2Dir), 'claude', {}).fingerprint).toBe(fp2Before);
    expect(scene.fingerprint(scene.load(s3Dir), 'claude', {}).fingerprint).not.toBe(fp3Before);

    // 仅改变上游 state-exit.json 的 extract_elapsed_ms 不得改变下游指纹
    writeStageExitState({ ...exit1, extract_elapsed_ms: 999 }, path.join(s1Dir, StageExitStateFile));
    expect(scene.fingerprint(scene.load(s2Dir), 'claude', {}).fingerprint).toBe(fp2Before);

    // 替换 stage 资产后，旧舞台的 state-exit.json 被拒绝复用；更新上游状态为新舞台版本后，shot2 指纹变化
    fs.writeFileSync(path.join(exp, 'stage.mjs'), 'export function createStage() { return { v: 2 }; }\n');
    const promotedV2 = promoteStage(root, s1Dir, 'lab', '', true);
    expect(() => scene.verifyBlockInputs(scene.load(s2Dir))).toThrow('舞台版本已过期');
    const exit1V2 = finalizeStageExitState(
      {
        camera: { id: 'wide', position: [0, 4, 12], target: [0, 1, 0], fov: 45 },
        actors: { core: { id: 'core', position: [0, 1, 0], visible: true } },
        lighting: { preset: 'studio' },
      },
      {
        frame: 59,
        atSeconds: 59 / 30,
        stageId: 'lab',
        stageSha256: promotedV2.sha256,
        sceneId: 'scene-001',
        elapsedMs: 11,
      },
    );
    writeStageExitState(exit1V2, path.join(s1Dir, StageExitStateFile));
    expect(scene.fingerprint(scene.load(s2Dir), 'claude', {}).fingerprint).not.toBe(fp2Before);
  });
});
