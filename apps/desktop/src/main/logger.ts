/**
 * Electron 主进程滚动日志初始化、未捕获异常监听与渲染进程日志限流转发。
 *
 * 日志默认落在 `userData/logs/desktop.log`（同步设为 `app.setAppLogsPath`），单文件 5 MB 轮转、最多保留 5 份；
 * 所有日志内容在落盘前均由 `@onset/engine/diagnostics` 的 RotatingLogger 自动脱敏。
 */
import path from 'node:path';
import { type LogEntry, type LogLevel, RotatingLogger } from '@onset/engine/diagnostics';
import { app, type BrowserWindow, ipcMain } from 'electron';

export const RendererLogWindowMs = 10_000;
export const RendererLogMaxPerWindow = 30;
const MaxRendererMessageChars = 2000;
const MaxRendererDetailChars = 8000;

export interface RateLimiter {
  allow(now?: number): { ok: boolean; droppedBefore: number };
}

/** 固定时间窗限流器：防止渲染进程异常循环刷屏打满磁盘。 */
export function createRateLimiter(maxEvents: number, windowMs: number): RateLimiter {
  let windowStart = 0;
  let count = 0;
  let dropped = 0;
  return {
    allow(now = Date.now()) {
      if (windowStart === 0 || now - windowStart >= windowMs) {
        const droppedBefore = dropped;
        windowStart = now;
        count = 1;
        dropped = 0;
        return { ok: true, droppedBefore };
      }
      if (count < maxEvents) {
        count++;
        return { ok: true, droppedBefore: 0 };
      }
      dropped++;
      return { ok: false, droppedBefore: 0 };
    },
  };
}

let logger: RotatingLogger | null = null;
let processHooksInstalled = false;

/** 初始化桌面端滚动日志并同步注册 Electron logs 路径。 */
export function initDesktopLogger(logDir?: string): RotatingLogger {
  const targetDir = logDir || path.join(app.getPath('userData'), 'logs');
  try {
    app.setAppLogsPath(targetDir);
  } catch {
    // 某些测试或受限环境下忽略 setAppLogsPath 异常，直接用目标目录。
  }
  logger = new RotatingLogger({ dir: targetDir });
  return logger;
}

export function getDesktopLogger(): RotatingLogger | null {
  return logger;
}

export function getDesktopLogDir(): string {
  return logger ? logger.dir : path.join(app.getPath('userData'), 'logs');
}

export function writeDesktopLog(entry: LogEntry): void {
  logger?.write(entry);
}

export function logInfo(source: string, message: string, detail?: string): void {
  logger?.info(source, message, detail);
}

export function logWarn(source: string, message: string, detail?: string): void {
  logger?.warn(source, message, detail);
}

export function logError(source: string, message: string, detail?: string): void {
  logger?.error(source, message, detail);
}

/** 记录启动环境信息或异常对象，减少 main.ts 样板代码。 */
export function logStartup(): void {
  logInfo(
    'main',
    `app ready v${app.getVersion()} (${process.platform}/${process.arch}, electron=${process.versions.electron}, node=${process.versions.node})`,
  );
}

export function logCaught(source: string, message: string, err: unknown): void {
  logError(source, message, err instanceof Error ? err.stack || err.message : String(err));
}

/** 监听主进程未捕获异常与未处理 Promise 拒绝（使用 uncaughtExceptionMonitor 不改变默认崩溃行为）。 */
export function installProcessErrorLogging(): void {
  if (processHooksInstalled) return;
  processHooksInstalled = true;
  process.on('uncaughtExceptionMonitor', (err, origin) => {
    logError('main.uncaught', `${origin}: ${err instanceof Error ? err.message : String(err)}`, err?.stack);
  });
  process.on('unhandledRejection', (reason) => {
    const message = reason instanceof Error ? reason.message : String(reason);
    const detail = reason instanceof Error ? reason.stack : undefined;
    logError('main.unhandledRejection', message, detail);
  });
}

/** 绑定窗口级崩溃/加载失败与关闭事件到滚动日志。 */
export function attachWindowLogging(win: BrowserWindow, label = 'main'): void {
  logInfo('window', `${label} window created (id=${win.id})`);
  win.webContents.on('render-process-gone', (_event, details) => {
    logError('window.crash', `${label} renderer gone: reason=${details.reason} exitCode=${details.exitCode}`);
  });
  win.webContents.on('did-fail-load', (_event, code, desc, url) => {
    logError('window.load', `${label} did-fail-load (${code}): ${desc}`, url);
  });
  win.on('unresponsive', () => {
    logWarn('window', `${label} window became unresponsive`);
  });
  win.on('closed', () => {
    logInfo('window', `${label} window closed`);
  });
}

function normalizeLevel(raw: unknown): LogLevel {
  return raw === 'error' || raw === 'warn' || raw === 'info' ? raw : 'error';
}

/** 安装渲染进程错误转发 IPC（带限流与字段长度约束）。 */
export function installRendererLogIPC(): void {
  const limiter = createRateLimiter(RendererLogMaxPerWindow, RendererLogWindowMs);
  ipcMain.on('onset:log', (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const gate = limiter.allow();
    if (!gate.ok) return;
    if (gate.droppedBefore > 0) {
      logWarn('renderer.throttle', `suppressed ${gate.droppedBefore} renderer log entries in last window`);
    }
    const raw = payload as Record<string, unknown>;
    const level = normalizeLevel(raw.level);
    const sourceRaw = typeof raw.source === 'string' && raw.source.trim() !== '' ? raw.source.trim() : 'renderer';
    const source = sourceRaw.startsWith('renderer') ? sourceRaw : `renderer.${sourceRaw}`;
    const message = String(raw.message ?? '').slice(0, MaxRendererMessageChars);
    const detail =
      typeof raw.detail === 'string' && raw.detail !== '' ? raw.detail.slice(0, MaxRendererDetailChars) : undefined;
    if (message === '' && !detail) return;
    writeDesktopLog({ level, source, message, detail });
  });
}
