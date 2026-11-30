import fs from 'node:fs';
import path from 'node:path';
import * as scene from '@onset/engine/scene';
import * as schedule from '@onset/engine/schedule';
import {
  finalizeStageExitState,
  StageContractFile,
  StageExitStateFile,
  StagePlanFile,
  StageReadmeFile,
  stageDir,
  stageTreeSha256,
  writeStageExitState,
} from '@onset/engine/stage';
import { describe, expect, it } from 'vitest';
import { runIn, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps, toolCategory } from './toolsmcp_policy';

describe('stage ops, scene_prepare stages & scene_run_all stage_waiting', () => {
  it('keeps stage_* ops outside CompactCoreOps with zero top-level MCP schema growth', () => {
    for (const op of ['stage_promote', 'stage_validate', 'stage_state_extract']) {
      expect(CompactCoreOps.has(op), op).toBe(false);
      expect(toolCategory(op).id, op).toBe('scene');
    }
    const catalog = describeToolCatalog('orchestrator');
    const exposed = catalog.exposed.map((t) => t.name);
    const all = catalog.all.map((t) => t.name);
    for (const op of ['stage_promote', 'stage_validate', 'stage_state_extract']) {
      expect(exposed, op).not.toContain(op);
      expect(all, op).toContain(op);
    }
    expect(describeTools('renderer').some((t) => t.name.startsWith('stage_'))).toBe(false);
  });

  it('prepares stages plan and scene.json.stage blocks, promotes & validates via CLI ops', async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'onset.conf'), 'RENDERER=codex\n');
    fs.mkdirSync(path.join(root, 'production'), { recursive: true });
    fs.writeFileSync(path.join(root, 'transcription-production.srt'), '1\n00:00:00,000 --> 00:00:03,000\n多机位测试\n');
    fs.writeFileSync(
      path.join(root, 'production', 'scene-briefs.json'),
      JSON.stringify({
        scenes: [
          { id: 'scene-001', text: '主舞台', prompt: '建立共享 3D 实验室舞台' },
          { id: 'scene-002', text: '机位一', prompt: '推镜特写' },
          { id: 'scene-003', text: '机位二', prompt: '环绕镜头' },
        ],
        stages: [
          {
            id: 'lab',
            source_scene: 'scene-001',
            shared_runtimes: ['three', 'onset-fx'],
            shots: [
              { scene_id: 'scene-001', role: 'master', camera: 'wide' },
              {
                scene_id: 'scene-002',
                role: 'shot',
                camera: 'closeup',
                enter_state_from: 'scene-001',
                camera_transition: { from: 'wide', to: 'closeup', duration_seconds: 0.5, ease: 'smoothInOut' },
              },
              { scene_id: 'scene-003', role: 'shot', camera: 'orbit', enter_state_from: 'scene-002' },
            ],
          },
        ],
      }),
    );

    const prep = await runIn(root, ['scene', 'prepare', '--project-root', root]);
    expect(prep.code, prep.out).toBe(0);
    expect(fs.existsSync(path.join(root, StagePlanFile))).toBe(true);

    // 相同 stages 配置重复 scene_prepare 应继续成功
    const prepRepeat = await runIn(root, ['scene', 'prepare', '--project-root', root]);
    expect(prepRepeat.code, prepRepeat.out).toBe(0);

    // 修改已有镜头的 stages 计划与保留的 scene.json.stage 不一致时必须拒绝发布新计划
    const briefsPath = path.join(root, 'production', 'scene-briefs.json');
    const origBriefs = fs.readFileSync(briefsPath, 'utf8');
    const conflictBriefs = JSON.parse(origBriefs);
    conflictBriefs.stages[0].shots[1].camera = 'orbit';
    fs.writeFileSync(briefsPath, JSON.stringify(conflictBriefs));
    const prepConflict = await runIn(root, ['scene', 'prepare', '--project-root', root]);
    expect(prepConflict.code).toBe(1);
    expect(prepConflict.out).toContain('scene.json.stage 配置与清单中的 stages 计划不一致');
    fs.writeFileSync(briefsPath, origBriefs);

    const s1 = scene.load(path.join(root, 'scenes', 'scene-001'));
    const s2 = scene.load(path.join(root, 'scenes', 'scene-002'));
    const s3 = scene.load(path.join(root, 'scenes', 'scene-003'));
    expect(s1.stage).toMatchObject({ stage_id: 'lab', role: 'master', camera: 'wide' });
    expect(s2.stage).toMatchObject({ stage_id: 'lab', role: 'shot', camera: 'closeup', enter_state_from: 'scene-001' });
    expect(s3.stage).toMatchObject({ stage_id: 'lab', role: 'shot', camera: 'orbit', enter_state_from: 'scene-002' });

    // stage_validate 非严格模式下对尚未登记的计划通过，严格模式拒绝
    const valLoose = await runIn(root, ['stage', 'validate', '--project-root', root]);
    expect(valLoose.code, valLoose.out).toBe(0);
    const valStrictBefore = await runIn(root, ['stage', 'validate', '--project-root', root, '--strict']);
    expect(valStrictBefore.code).toBe(1);

    // 主镜头导出舞台并 promote + strict validate
    const exp = path.join(root, 'scenes', 'scene-001', 'export', 'stage-lab');
    fs.mkdirSync(exp, { recursive: true });
    fs.writeFileSync(
      path.join(exp, StageContractFile),
      JSON.stringify({
        schema: 1,
        id: 'lab',
        engine: 'threejs',
        entry: 'stage.mjs',
        world_seed: 1,
        actors: [{ id: 'hero' }],
        cameras: [
          { id: 'wide', position: [0, 4, 12], target: [0, 1, 0], fov: 45 },
          { id: 'closeup', position: [2, 2, 5], target: [0, 1, 0], fov: 35 },
          { id: 'orbit', position: [-5, 3, 6], target: [0, 1, 0], fov: 40 },
        ],
        lighting: { preset: 'studio' },
      }),
    );
    fs.writeFileSync(path.join(exp, StageReadmeFile), '# Lab\n');
    fs.writeFileSync(path.join(exp, 'stage.mjs'), 'export function createStage() {}\n');
    fs.writeFileSync(
      path.join(root, 'scenes', 'scene-001', 'index.html'),
      '<html><body><script type="module">import { createStage } from "./export/stage-lab/stage.mjs";</script></body></html>',
    );

    const prom = await runIn(root, ['stage', 'promote', 'scenes/scene-001', '--stage-id', 'lab']);
    expect(prom.code, prom.out).toBe(0);
    expect(prom.out).toContain('已登记共享舞台 lab');

    const valStrictAfter = await runIn(root, ['stage', 'validate', '--project-root', root, '--strict']);
    expect(valStrictAfter.code, valStrictAfter.out).toBe(0);

    // 校验 stage_waiting 收集逻辑
    const { collectWaitingScenes } = await import('./scene_waiting');
    const logs: string[] = [];
    const w1 = collectWaitingScenes([s1, s2, s3], { write: (s) => logs.push(s) });
    // 此时 stage 已 promote，但 scene-001/002 尚未产出 state-exit.json -> s2 & s3 进入 stage_waiting，s1 可直接派发
    expect(w1.stageWaiting.map((w) => [w.scene_id, w.waiting_for_stage, w.waiting_for_state_from])).toEqual([
      ['scene-002', false, 'scene-001'],
      ['scene-003', false, 'scene-002'],
    ]);
    expect(w1.unstarted.has('scene-001')).toBe(false);
    expect(w1.unstarted.has('scene-002')).toBe(true);
    expect(w1.unstarted.has('scene-003')).toBe(true);

    // 写入 scene-001 的 state-exit.json（绑定当前舞台版本）后，s2 解锁，s3 继续等待 s2
    const stageSha = stageTreeSha256(stageDir(root, 'lab'));
    const exit1 = finalizeStageExitState(
      {
        camera: { id: 'wide', position: [0, 4, 12], target: [0, 1, 0], fov: 45 },
        actors: { hero: { id: 'hero', position: [0, 0, 0] } },
        lighting: {},
      },
      { frame: 29, atSeconds: 29 / 30, stageId: 'lab', stageSha256: stageSha, sceneId: 'scene-001', elapsedMs: 5 },
    );
    writeStageExitState(exit1, path.join(root, 'scenes', 'scene-001', StageExitStateFile));
    const w2 = collectWaitingScenes([s1, s2, s3], { write: () => {} });
    expect(w2.stageWaiting.map((w) => w.scene_id)).toEqual(['scene-003']);

    // 批量重渲时（如 force=true，s1 不在可复用集合 initial 中），s2 不得与 s1 并发挂载旧状态，必须延后至 stage_waiting
    const { deferDependentStageShots } = await import('./scene_waiting');
    const forceInitial = new Map<string, schedule.OutcomeError>();
    deferDependentStageShots([s1, s2, s3], w2, forceInitial, { write: () => {} });
    expect(w2.unstarted.has('scene-001')).toBe(false);
    expect(w2.unstarted.has('scene-002')).toBe(true);
    expect(w2.unstarted.has('scene-003')).toBe(true);

    // 当 s1 可复用（initial 中状态为 Skipped）时，s2 直接派发
    const w3 = collectWaitingScenes([s1, s2, s3], { write: () => {} });
    const reuseInitial = new Map<string, schedule.OutcomeError>([
      ['scene-001', schedule.outcome(schedule.Skipped, 'reused')],
    ]);
    deferDependentStageShots([s1, s2, s3], w3, reuseInitial, { write: () => {} });
    expect(w3.unstarted.has('scene-002')).toBe(false);
    expect(w3.unstarted.has('scene-003')).toBe(true);
  });
});
