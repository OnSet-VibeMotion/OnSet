import fs from 'node:fs/promises';
import path from 'node:path';
import type { Server, Task } from '@onset/engine/studio';
import { app, type BrowserWindow, dialog, ipcMain } from 'electron';

type Diagnostic = {
  module: 'window' | 'renderer' | 'chromium' | 'studio' | 'main';
  kind: string;
  detail?: string | number;
  durationMs?: number;
};

/** 只记录类别、固定路由和计时；主动舍弃 URL、请求内容、堆栈与凭据。 */
export function createDiagnostics(userData: string) {
  const file = path.join(userData, 'desktop-diagnostics.jsonl');
  const queue: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing = false;
  async function flush(): Promise<void> {
    timer = undefined;
    if (writing || queue.length === 0) return;
    writing = true;
    try {
      const batch = queue.splice(0).join('');
      await fs.mkdir(userData, { recursive: true });
      const size = await fs.stat(file).then(
        (info) => info.size,
        () => 0,
      );
      if (size >= 1024 * 1024) await fs.rename(file, file + '.previous').catch(() => {});
      await fs.appendFile(file, batch, 'utf8');
    } catch {
      // 诊断目录不可写时不影响启动或项目工作。
    } finally {
      writing = false;
      schedule();
    }
  }
  function schedule(): void {
    if (queue.length === 0 || timer || writing) return;
    timer = setTimeout(() => void flush(), 500);
    timer.unref();
  }
  function note(event: Diagnostic): void {
    if (queue.length >= 64) return;
    queue.push(JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n');
    schedule();
  }
  return { file, note };
}

export function watchMain(diagnostics: ReturnType<typeof createDiagnostics>): void {
  const { note } = diagnostics;
  app.on('child-process-gone', (_event, detail) => {
    if (detail.type === 'GPU') note({ module: 'chromium', kind: 'gpu_exit_' + detail.reason, detail: detail.exitCode });
  });
  process.on('uncaughtExceptionMonitor', () => note({ module: 'main', kind: 'uncaught_exception' }));
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const lag = Math.round(now - last - 1000);
    last = now;
    if (lag >= 250) note({ module: 'main', kind: 'event_loop_delay', durationMs: lag });
  }, 1000);
  timer.unref();
  app.once('will-quit', () => clearInterval(timer));
}

/** 任务可能只是在等待上游工具；记录一次静默时长，交给用户选择等待或取消。 */
export function watchTasks(
  tasks: () => Iterable<Task>,
  sessions: () => ReturnType<Server['sessions']['values']> | [],
  diagnostics: ReturnType<typeof createDiagnostics>,
): void {
  let reported = new Map<string, string>();
  let reportedSessions = new Set<string>();
  const timer = setInterval(() => {
    const now = Date.now();
    const stillQuiet = new Map<string, string>();
    for (const task of tasks()) {
      const age = now - Date.parse(task.updated_at);
      if (task.status !== 'running' || !Number.isFinite(age) || age < 120_000) continue;
      stillQuiet.set(task.task_id, task.updated_at);
      if (reported.get(task.task_id) === task.updated_at) continue;
      const group = task.type.split('.')[0];
      const detail = ['scene', 'project', 'memory', 'beat', 'audition'].includes(group) ? group : 'other';
      diagnostics.note({ module: 'studio', kind: 'task_quiet', detail, durationMs: age });
    }
    reported = stillQuiet;
    const quietSessions = new Set<string>();
    for (const session of sessions()) {
      const turn = session.meta.running_turn;
      if (!turn || !session.cancel) continue;
      let index = session.events.length - 1;
      while (index >= 0 && session.events[index].turn_id !== turn) index--;
      const event = session.events[index];
      const age = now - Date.parse(event?.time ?? '');
      if (!event || !Number.isFinite(age) || age < 120_000) continue;
      const key = turn + '/' + event.seq;
      quietSessions.add(key);
      if (reportedSessions.has(key)) continue;
      const detail =
        event.compaction?.state === 'running'
          ? 'compacting'
          : event.kind === 'tool-call'
            ? 'tool_pending'
            : event.permission || event.question
              ? 'waiting_for_user'
              : 'awaiting_agent_event';
      diagnostics.note({ module: 'studio', kind: 'session_quiet', detail, durationMs: age });
    }
    reportedSessions = quietSessions;
  }, 30_000);
  timer.unref();
  app.once('will-quit', () => clearInterval(timer));
}

/** 原生窗口挂了也能提示；只在用户确认后重载渲染器，后台任务由原主进程继续维护。 */
export function watchWorkspace(
  win: BrowserWindow,
  diagnostics: ReturnType<typeof createDiagnostics>,
  background: boolean,
  workspaceURL: string,
  onPaint: () => void,
) {
  const { note, file } = diagnostics;
  const contents = win.webContents;
  let ready = false;
  let asking = false;
  let navigation = 0;
  let navigatedAt = 0;
  let lastReload = -Infinity;
  let stopping = false;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  const recover = async (message: string) => {
    if (background || stopping || win.isDestroyed() || asking) return;
    asking = true;
    const generation = navigation;
    try {
      win.show();
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: '片场',
        message,
        detail: '重新加载会重新连接当前工作台。诊断记录保存在\n' + file,
        buttons: ['重新加载', '稍后'],
        cancelId: 1,
      });
      if (response === 0 && !stopping && generation === navigation && !win.isDestroyed()) {
        await win.loadURL(workspaceURL);
      }
    } catch {
      // 窗口可能在原生提示开启时被关闭。
    } finally {
      asking = false;
    }
  };
  const reloadOnce = (reason: 'renderer' | 'gpu') => {
    if (stopping || win.isDestroyed() || performance.now() - lastReload < 30_000) return false;
    lastReload = performance.now();
    note({ module: 'window', kind: 'workspace_reload', detail: reason });
    void win.loadURL(workspaceURL).catch(() => {});
    return true;
  };
  const onQuit = () => {
    stopping = true;
  };
  const gpuGone = (_event: Electron.Event, detail: Electron.Details) => {
    if (detail.type !== 'GPU' || !['crashed', 'killed', 'oom', 'launch-failed'].includes(detail.reason)) return;
    if (!reloadOnce('gpu')) void recover('图形进程异常退出，工作台可能无法显示。');
  };
  app.on('before-quit', onQuit);
  app.on('child-process-gone', gpuGone);
  contents.on('did-start-navigation', (detail) => {
    if (!detail.isMainFrame || detail.isSameDocument) return;
    ready = false;
    navigation++;
    navigatedAt = performance.now();
    note({ module: 'window', kind: 'navigation_started' });
    clearTimeout(startTimer);
    startTimer = setTimeout(() => {
      if (ready) return;
      note({ module: 'window', kind: 'first_paint_timeout' });
      void recover('工作台未能加载。');
    }, 12_000);
    startTimer.unref();
  });
  contents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
    if (!mainFrame || code === -3) return;
    clearTimeout(startTimer);
    note({ module: 'window', kind: 'load_failed', detail: code });
    void recover('工作台页面加载失败。');
  });
  contents.on('render-process-gone', (_event, detail) => {
    clearTimeout(startTimer);
    note({ module: 'renderer', kind: 'exit_' + detail.reason, detail: detail.exitCode });
    if (detail.reason !== 'clean-exit' && !reloadOnce('renderer')) void recover('工作台的显示进程已退出。');
  });
  win.on('unresponsive', () => {
    note({ module: 'window', kind: 'unresponsive' });
    void recover('工作台暂时无响应。');
  });
  win.on('responsive', () => note({ module: 'window', kind: 'responsive' }));
  const painted = (event: Electron.IpcMainEvent) => {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame) return;
    if (ready) return;
    ready = true;
    clearTimeout(startTimer);
    note({ module: 'window', kind: 'first_paint', durationMs: Math.round(performance.now() - navigatedAt) });
    onPaint();
  };
  const rendererFault = (event: Electron.IpcMainEvent, kind: unknown) => {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame) return;
    if (kind === 'script_error' || kind === 'unhandled_rejection' || kind === 'component_error')
      note({ module: 'renderer', kind });
  };
  ipcMain.on('onset:painted', painted);
  ipcMain.on('onset:renderer-fault', rendererFault);
  win.once('closed', () => {
    clearTimeout(startTimer);
    ipcMain.removeListener('onset:painted', painted);
    ipcMain.removeListener('onset:renderer-fault', rendererFault);
    app.removeListener('before-quit', onQuit);
    app.removeListener('child-process-gone', gpuGone);
  });
}
