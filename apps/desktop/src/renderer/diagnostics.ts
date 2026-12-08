/**
 * 渲染进程错误捕获与限流转发（经安全 IPC `window.onset.log` 写入主进程滚动日志）。
 *
 * 捕获：
 * - `window` `error` 事件
 * - `window` `unhandledrejection` 事件
 * - 限流后的 `console.error` / `console.warn`
 *
 * 仅在桌面端 preload 注入了 `window.onset.log` 时启用；浏览器或未注入 bridge 的测试环境中无副作用。
 */

export interface RendererLogEntry {
  level: 'info' | 'warn' | 'error';
  source: string;
  message: string;
  detail?: string;
}

export interface DiagnosticsInfo {
  log_dir: string;
  has_project: boolean;
  project_name: string;
}

export interface DiagnosticsExportResponse {
  canceled: boolean;
  path?: string;
  bytes?: number;
  file_count?: number;
  uncompressed_bytes?: number;
  included_project?: boolean;
  truncated_files?: number;
  error?: string;
}

const WindowMs = 10_000;
const MaxPerWindow = 20;
const SensitiveKeyRe =
  /(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|privatekey|cookie|authorization|auth(?!or\b)|credential)/i;
const NumericTokenMetricRe =
  /(?:^|[_-])(?:input|output|total|cached|cached_input|prompt|completion|reasoning|cache_read|cache_write|cache_creation)_tokens$/i;

function sensitiveJsonReplacer(key: string, value: unknown): unknown {
  if (key && SensitiveKeyRe.test(key)) {
    if (typeof value === 'number' && (NumericTokenMetricRe.test(key) || key.toLowerCase() === 'tokens')) return value;
    if (value !== '' && value !== null && value !== undefined) return '[REDACTED]';
  }
  return value;
}

function formatArg(arg: unknown): string {
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  if (typeof arg === 'string') return arg;
  if (typeof arg === 'number' || typeof arg === 'boolean' || arg === null || arg === undefined) return String(arg);
  try {
    return JSON.stringify(arg, sensitiveJsonReplacer);
  } catch {
    return Object.prototype.toString.call(arg);
  }
}

export function formatConsoleArgs(args: unknown[]): string {
  // 不在渲染端把长对象截断到 2 KB 导致引号丢失；主进程会先完整脱敏再限长落盘。
  return args.map(formatArg).join(' ').slice(0, 16_000);
}

let installed = false;

/** 安装渲染进程全局异常与控制台错误转发（幂等）。返回清理函数供测试使用。 */
export function installRendererErrorForwarding(): () => void {
  const send = window.onset?.log;
  if (!send || installed) return () => {};
  installed = true;

  let windowStart = 0;
  let count = 0;
  const emit = (entry: RendererLogEntry) => {
    const now = Date.now();
    if (windowStart === 0 || now - windowStart >= WindowMs) {
      windowStart = now;
      count = 1;
    } else if (count < MaxPerWindow) {
      count++;
    } else {
      return;
    }
    try {
      send(entry);
    } catch {
      // 忽略 IPC 异常。
    }
  };

  const onError = (event: ErrorEvent) => {
    const detail =
      event.error instanceof Error ? event.error.stack : `${event.filename || ''}:${event.lineno}:${event.colno}`;
    emit({ level: 'error', source: 'window.onerror', message: event.message || 'Uncaught error', detail });
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    const message = reason instanceof Error ? reason.message : formatArg(reason);
    const detail = reason instanceof Error ? reason.stack : undefined;
    emit({ level: 'error', source: 'window.unhandledrejection', message, detail });
  };

  const origError = console.error;
  const origWarn = console.warn;

  console.error = (...args: unknown[]) => {
    emit({ level: 'error', source: 'console.error', message: formatConsoleArgs(args) });
    origError.apply(console, args);
  };
  console.warn = (...args: unknown[]) => {
    emit({ level: 'warn', source: 'console.warn', message: formatConsoleArgs(args) });
    origWarn.apply(console, args);
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    console.error = origError;
    console.warn = origWarn;
    installed = false;
  };
}
