import { randomUUID } from 'node:crypto';
import { SceneBusyError } from '../scene';
import { decodeJSON, fieldString, fieldStrings, methodNotAllowed, writeError, writeJSON } from './http';
import { scanPropagation } from './propagation';
import { interruptedInstalls, recoverInterruptedInstalls } from './propagation_review';
import { latestCandidate, listPropagations, loadPropagation, settleInterrupted } from './propagation_store';
import type { Server } from './studio';
import { runStudioOp, runWriteTask, writeTaskError } from './tasks';

export async function propagationAPI(s: Server, request: Request): Promise<Response> {
  const p = s.projectOr404();
  if (p instanceof Response) return p;
  if (request.method === 'GET') {
    const name = new URL(request.url).searchParams.get('name');
    try {
      if (!s.busyHolder(p.path)) {
        if (interruptedInstalls(p.path).length) {
          s.acquire(p.path, '恢复被中断的候选换入');
          try {
            recoverInterruptedInstalls(p.path);
          } catch (err) {
            if (!(err instanceof SceneBusyError)) throw err;
          } finally {
            s.release(p.path);
          }
        }
      }
      if (!name) return writeJSON(200, { batches: listPropagations(p.path).map(settleInterrupted) });
      const { ctx, matches, applicable } = scanPropagation(p.path, name);
      return writeJSON(200, {
        name,
        project: p.path,
        digest: ctx.digest,
        exam: ctx.exam,
        snapshot: ctx.snapshot,
        blocked: ctx.blocked,
        matches,
        applicable,
      });
    } catch (err) {
      return writeError(400, 'propagation_scan_failed', (err as Error).message);
    }
  }
  if (request.method !== 'POST') return methodNotAllowed('GET, POST');
  let action: string;
  let name: string;
  let id: string;
  let digest = '';
  let scenes: string[];
  let versions: string[];
  try {
    const body = await decodeJSON(request);
    action = fieldString(body, 'action');
    id = fieldString(body, 'id');
    name = fieldString(body, 'name');
    scenes = fieldStrings(body, 'scenes');
    versions = fieldStrings(body, 'versions');
    if (!scenes.length || !['start', 'retry', 'adopt', 'reject'].includes(action))
      throw new Error('请选择镜头及推广操作');
    if (action === 'start') {
      if (!name) throw new Error('请选择要推广的经验');
      if (p.path !== fieldString(body, 'project')) throw new Error('当前项目已改变，请重新扫描');
      digest = fieldString(body, 'digest');
      if (!digest) throw new Error('请先扫描要推广的经验');
      id = 'prop-' + randomUUID();
    } else {
      const batch = loadPropagation(p.path, id);
      if (
        scenes.some(
          (sceneID, i) =>
            !batch.targets.some(
              (r) =>
                r.scene_id === sceneID &&
                (action === 'retry'
                  ? r.review !== 'adopted'
                  : r.review === 'pending' &&
                    latestCandidate(r).status === 'succeeded' &&
                    String(latestCandidate(r).generation) === versions[i]),
            ),
        )
      ) {
        throw new Error('部分候选版本已经变化或处理，请刷新推广记录');
      }
    }
  } catch (err) {
    return writeError(400, 'invalid_propagation', (err as Error).message);
  }
  try {
    const render = action === 'start' || action === 'retry';
    const label = render ? '渲染推广候选' : action === 'adopt' ? '采用推广候选' : '保留原版镜头';
    const t = runWriteTask(s, p, 'memory.propagation', label, async (signal, task) => {
      await runStudioOp(
        s,
        signal,
        p,
        render ? 'memory_propagate' : 'memory_propagation_review',
        render
          ? { id, task: task.task_id, name: action === 'start' ? name : '', digest, scenes }
          : { id, scenes, versions, decision: action },
      );
    });
    return writeJSON(202, { id, task_id: t.task_id });
  } catch (err) {
    return writeTaskError(err);
  }
}
