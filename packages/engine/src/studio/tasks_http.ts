/**
 * Studio 后台任务的 HTTP/SSE 接口（/api/tasks、/api/tasks/:id、/api/tasks/:id/events、/api/tasks/:id/cancel）。
 */
import { marshal } from '../gojson';
import { goMap, methodNotAllowed, writeError, writeJSON } from './http';
import type { Server } from './studio';
import { type TaskEvent, taskEventJSON, taskJSON, updateTask } from './tasks';

export function tasksAPI(s: Server, request: Request): Response {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  return writeJSON(200, goMap({ tasks: [...s.tasks.tasks.values()].map(taskJSON) }));
}

export function taskFeatureAPI(s: Server, request: Request, rest: string): Response {
  const parts = rest.replace(/^\/+|\/+$/g, '').split('/');
  if (parts.length === 0 || parts[0] === '') return writeError(404, 'task_not_found', '任务不存在');
  const t = s.tasks.tasks.get(parts[0]);
  if (!t) return writeError(404, 'task_not_found', '任务不存在');
  const events = [...(s.tasks.events.get(parts[0]) ?? [])];
  if (parts.length > 1 && parts[1] === 'events') return taskSSE(s, request, parts[0], events);
  if (parts.length > 1 && parts[1] === 'cancel' && request.method === 'POST') {
    if (t.status !== 'queued' && t.status !== 'running') return writeError(409, 'task_not_cancellable', '任务已经结束');
    s.tasks.cancel.get(t.task_id)?.abort();
    updateTask(s, t.task_id, 'cancelled', '用户已取消', t.progress, null);
    return writeJSON(200, goMap({ task_id: t.task_id, status: 'cancelled' }));
  }
  return writeJSON(200, taskJSON(t));
}

function taskSSE(s: Server, request: Request, taskID: string, events: TaskEvent[]): Response {
  const encoder = new TextEncoder();
  const frame = (ev: TaskEvent) => encoder.encode(`event: ${ev.event}\ndata: ${marshal(taskEventJSON(ev))}\n\n`);
  const follow = new URL(request.url).searchParams.get('follow') === '1';
  let timer: NodeJS.Timeout | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ev of events) controller.enqueue(frame(ev));
      if (!follow) {
        controller.close();
        return;
      }
      let seen = events.length;
      const stop = () => {
        if (timer) clearInterval(timer);
        timer = undefined;
      };
      request.signal.addEventListener('abort', () => {
        stop();
        try {
          controller.close();
        } catch {
          // 已经关了。
        }
      });
      timer = setInterval(() => {
        const current = s.tasks.events.get(taskID) ?? [];
        const status = s.tasks.tasks.get(taskID)?.status ?? '';
        for (const ev of current.slice(seen)) controller.enqueue(frame(ev));
        seen = current.length;
        if (status === 'succeeded' || status === 'failed' || status === 'cancelled') {
          stop();
          controller.close();
        }
      }, 250);
    },
    cancel() {
      if (timer) clearInterval(timer);
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
  });
}
