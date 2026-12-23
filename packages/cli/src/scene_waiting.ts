/**
 * 批量渲染（scene_run_all）前置依赖收集：共用组件（component_waiting）与共享舞台/末帧状态（stage_waiting）。
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { marshal } from '@onset/engine/gojson';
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

/**
 * 若上游镜头（enter_state_from 或同一舞台主镜头）也在本批队列中且非可复用（将重渲、过期或本身在等待），
 * 必须把下游镜头延后至 stage_waiting，避免并发执行时下游先挂载旧版 state-exit.json。
 */
export function deferDependentStageShots(
  scenes: readonly scene.Scene[],
  waiting: WaitingSummary,
  initial: Map<string, schedule.OutcomeError>,
  out: { write(s: string): unknown },
): void {
  const inBatch = new Set(scenes.map((s) => s.id));
  const masterByStage = new Map<string, string>();
  for (const s of scenes) {
    if (s.stage?.role === 'master') masterByStage.set(s.stage.stage_id, s.id);
  }
  const isReusableNow = (id: string): boolean => {
    if (!inBatch.has(id)) return true;
    if (waiting.unstarted.has(id)) return false;
    return initial.get(id)?.status === schedule.Skipped;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of scenes) {
      if (waiting.unstarted.has(s.id) || !s.stage) continue;
      const masterId = s.stage.role === 'shot' ? (masterByStage.get(s.stage.stage_id) ?? '') : '';
      const waitingMaster = masterId !== '' && !isReusableNow(masterId);
      const upstream = s.stage.enter_state_from;
      const waitingUpstream = upstream !== '' && !isReusableNow(upstream);
      if (!waitingMaster && !waitingUpstream) continue;

      initial.delete(s.id);
      waiting.stageWaiting.push({
        scene_id: s.id,
        stage_id: s.stage.stage_id,
        ...(waitingMaster ? { source_scene: masterId } : {}),
        waiting_for_stage: waitingMaster,
        ...(waitingUpstream ? { waiting_for_state_from: upstream } : {}),
      });
      const parts: string[] = [];
      if (waitingMaster) parts.push(`主镜头 ${masterId} 完成本批重渲并登记舞台`);
      if (waitingUpstream) parts.push(`上游镜头 ${upstream} 完成本批渲染并提交新 state-exit.json`);
      const reason = `等待本批上游重渲：${parts.join('、')}`;
      out.write(`[${s.id}] ${reason}\n`);
      waiting.unstarted.set(s.id, schedule.newSceneResult({ scene_id: s.id, status: schedule.Skipped, reason }));
      changed = true;
    }
  }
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

export interface QueueTraceHandle {
  path: string;
  onEvent: (event: unknown) => void;
  close: () => void;
  failed: () => boolean;
}

/** 创建批量渲染队列 JSONL 日志；没有项目根（独立镜头目录）时缺省跳过，显式传 queueTraceJson 则报错。 */
export function openQueueTrace(
  scenes: readonly scene.Scene[],
  unstarted: ReadonlyMap<string, unknown>,
  priority: readonly string[],
  run: string,
  queueTraceJson: string,
  out: { write(s: string): unknown },
  err: { write(s: string): unknown },
): QueueTraceHandle {
  const project = scenes.length ? scene.findProjectRoot(scenes[0].directory) : '';
  if (!project && queueTraceJson !== '')
    throw new Error('queue_trace_json 需要合法项目根目录（镜头目录上层要有 onset.conf）');
  let trace = '';
  let traceFD: number | undefined;
  let traceFailed = false;
  if (scenes.length && project) {
    trace = path.resolve(
      project,
      queueTraceJson || path.join('production/render-queues', run + '-' + randomUUID() + '.jsonl'),
    );
    const relative = path.relative(project, trace).split(path.sep).join('/');
    if (!relative.startsWith('production/') || relative.split('/').some((part) => part.startsWith('.'))) {
      throw new Error('queue_trace_json 必须是 production/ 下的新文件');
    }
    for (let dir = path.dirname(trace); dir !== project; dir = path.dirname(dir)) {
      if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) throw new Error('队列日志目录不能经过链接');
    }
    fs.mkdirSync(path.dirname(trace), { recursive: true });
    traceFD = fs.openSync(trace, 'wx');
    out.write(
      `连续队列：${scenes.length - unstarted.size} 个镜头已入队；优先 ${priority.join('、') || '按长镜头优先'}；日志 ${trace}\n`,
    );
  }
  return {
    path: trace,
    onEvent: (event) => {
      if (traceFD === undefined || traceFailed) return;
      try {
        fs.writeSync(traceFD, marshal({ ...(event as Record<string, unknown>), at: new Date().toISOString() }) + '\n');
      } catch (error) {
        traceFailed = true;
        err.write('队列监控写入失败：' + (error as Error).message + '\n');
      }
    },
    close: () => {
      if (traceFD === undefined) return;
      try {
        fs.closeSync(traceFD);
      } catch (error) {
        traceFailed = true;
        err.write('队列监控关闭失败：' + (error as Error).message + '\n');
      }
    },
    failed: () => traceFailed,
  };
}
