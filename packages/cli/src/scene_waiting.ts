/**
 * 批量渲染（scene_run_all）前置依赖收集：共用组件（component_waiting）与共享舞台/末帧状态（stage_waiting）。
 */
import * as scene from '@onset/engine/scene';
import * as schedule from '@onset/engine/schedule';
import { stageWaitingForScene } from '@onset/engine/stage';

export interface WaitingSummary {
  unstarted: Map<string, schedule.SceneResult>;
  componentWaiting: NonNullable<schedule.Report['component_waiting']>;
  stageWaiting: NonNullable<schedule.Report['stage_waiting']>;
}

export function collectWaitingScenes(
  scenes: readonly scene.Scene[],
  out: { write(s: string): unknown },
): WaitingSummary {
  const unstarted = new Map<string, schedule.SceneResult>();
  const componentWaiting: NonNullable<schedule.Report['component_waiting']> = [];
  const stageWaiting: NonNullable<schedule.Report['stage_waiting']> = [];

  for (const s of scenes) {
    const components = scene.missingComponents(s).filter((component) => component.source_scene !== '');
    if (components.length > 0) {
      componentWaiting.push({ scene_id: s.id, components });
      const reasons = components.map(({ name, source_scene }) =>
        source_scene ? `${name}（由 ${source_scene} 产出）` : name,
      );
      const reason = `等待登记共用组件：${reasons.join('、')}`;
      out.write(`[${s.id}] ${reason}\n`);
      unstarted.set(s.id, schedule.newSceneResult({ scene_id: s.id, status: schedule.Skipped, reason }));
      continue;
    }

    const root = scene.findProjectRoot(s.directory);
    const stageWait = stageWaitingForScene(s.id, s.stage ?? null, root);
    if (stageWait) {
      stageWaiting.push({
        scene_id: stageWait.scene_id,
        stage_id: stageWait.stage_id,
        ...(stageWait.source_scene ? { source_scene: stageWait.source_scene } : {}),
        waiting_for_stage: stageWait.waiting_for_stage,
        ...(stageWait.waiting_for_state_from ? { waiting_for_state_from: stageWait.waiting_for_state_from } : {}),
      });
      const parts: string[] = [];
      if (stageWait.waiting_for_stage) {
        parts.push(
          stageWait.source_scene
            ? `舞台 ${stageWait.stage_id} 登记（由主镜头 ${stageWait.source_scene} 产出）`
            : `舞台 ${stageWait.stage_id} 登记`,
        );
      }
      if (stageWait.waiting_for_state_from) {
        parts.push(`上游镜头 ${stageWait.waiting_for_state_from} 的末帧状态 state-exit.json`);
      }
      const reason = `等待共享舞台依赖：${parts.join('、')}`;
      out.write(`[${s.id}] ${reason}\n`);
      unstarted.set(s.id, schedule.newSceneResult({ scene_id: s.id, status: schedule.Skipped, reason }));
    }
  }

  return { unstarted, componentWaiting, stageWaiting };
}

export function attachWaitingToReport(
  report: schedule.RunReport,
  waiting: WaitingSummary,
  out: { write(s: string): unknown },
): void {
  if (waiting.componentWaiting.length > 0) {
    report.component_waiting = waiting.componentWaiting;
    out.write(
      `还有 ${waiting.componentWaiting.length} 个镜头等待共用组件。验收产出镜头、完成登记后，再派发等待的镜头。\n`,
    );
  }
  if (waiting.stageWaiting.length > 0) {
    report.stage_waiting = waiting.stageWaiting;
    out.write(
      `还有 ${waiting.stageWaiting.length} 个镜头等待共享舞台或上游末帧状态。主镜头登记舞台或上游完成渲染后，再派发等待的镜头。\n`,
    );
  }
}
