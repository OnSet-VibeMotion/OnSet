/**
 * 桌面端诊断日志导出 IPC 与原生菜单交互。
 *
 * - 设置页经 preload 调用 `onset:diagnostics-info` / `onset:diagnostics-export` / `onset:diagnostics-open-folder`；
 * - 原生菜单「帮助 → 导出诊断日志…」直接走主进程 `exportLogs()`，即使页面卡死或未打开任何项目也能立即导出；
 * - `open-folder` 仅放行主进程日志目录或最近一次导出的诊断 ZIP 路径，防止渲染进程借此探测任意本地路径。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  defaultDiagnosticsZipName,
  type ExportDiagnosticsOptions,
  type ExportDiagnosticsResult,
  exportDiagnosticsZip,
} from '@onset/engine/diagnostics';
import { app, type BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { getDesktopLogDir, installRendererLogIPC, logError, logInfo } from './logger';
import type { DiagnosticsMenu } from './menu';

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

export interface DiagnosticsController {
  exportLogs: () => Promise<void>;
  openLogsDir: () => Promise<void>;
}

export interface DiagnosticsIPCOptions {
  getProjectRoot: () => string;
  getLogDir: () => string;
  getMainWindow: () => BrowserWindow | undefined;
  getAppVersion?: () => string;
}

function defaultExportDir(): string {
  for (const name of ['downloads', 'desktop'] as const) {
    try {
      const dir = app.getPath(name);
      if (dir && fs.existsSync(dir)) return dir;
    } catch {
      // 回退到下一个候选目录。
    }
  }
  return os.homedir();
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** 定位打包后（含 asarUnpack）或开发构建出的工作线程脚本；源码直跑单元测试时返回空串。 */
function resolveWorkerScript(): string {
  const candidates = [
    path.join(__dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked'), 'diagnostics-worker.js'),
    path.join(__dirname, 'diagnostics-worker.js'),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return file;
  }
  return '';
}

/** 在工作线程执行完整诊断扫描、脱敏与 ZIP 打包，避免阻塞 Electron 主进程事件循环。 */
function runExportInWorker(options: ExportDiagnosticsOptions): Promise<ExportDiagnosticsResult> {
  const workerScript = resolveWorkerScript();
  if (workerScript === '') {
    return Promise.resolve(exportDiagnosticsZip(options));
  }
  return new Promise<ExportDiagnosticsResult>((resolve, reject) => {
    const worker = new Worker(workerScript, { workerData: options });
    let settled = false;
    worker.once('message', (msg: { ok: boolean; result?: ExportDiagnosticsResult; error?: string; stack?: string }) => {
      settled = true;
      if (msg?.ok && msg.result) {
        resolve(msg.result);
      } else {
        const err = new Error(msg?.error || '诊断导出工作线程失败');
        if (msg?.stack) err.stack = msg.stack;
        reject(err);
      }
    });
    worker.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    worker.once('exit', (code) => {
      if (!settled) {
        settled = true;
        reject(new Error(`诊断导出工作线程异常退出（code=${code}）`));
      }
    });
  });
}

export function installDiagnosticsIPC(opts: DiagnosticsIPCOptions): DiagnosticsController {
  let lastExportedZipPath = '';

  const runExport = async (includeProjectOverride?: boolean): Promise<DiagnosticsExportResponse> => {
    const win = opts.getMainWindow();
    const projectRoot = opts.getProjectRoot();
    const includeProject = includeProjectOverride ?? projectRoot !== '';
    const saveOpts = {
      title: '导出诊断日志',
      defaultPath: path.join(defaultExportDir(), defaultDiagnosticsZipName()),
      filters: [{ name: 'ZIP 诊断包', extensions: ['zip'] }],
    };
    const picked = win ? await dialog.showSaveDialog(win, saveOpts) : await dialog.showSaveDialog(saveOpts);
    if (picked.canceled || !picked.filePath) return { canceled: true };

    const targetPath = picked.filePath.toLowerCase().endsWith('.zip') ? picked.filePath : `${picked.filePath}.zip`;
    try {
      const appVersion = opts.getAppVersion ? opts.getAppVersion() : app.getVersion();
      const res = await runExportInWorker({
        outputPath: targetPath,
        exporter: 'desktop',
        appVersion,
        desktopLogsDir: opts.getLogDir(),
        projectRoot: includeProject ? projectRoot : '',
        includeProject: includeProject && projectRoot !== '',
        versions: {
          app: appVersion,
          electron: process.versions.electron,
          node: process.versions.node,
          chrome: process.versions.chrome,
          v8: process.versions.v8,
        },
      });
      lastExportedZipPath = res.path;
      logInfo(
        'diagnostics',
        `exported diagnostics zip (${res.file_count} files, ${res.bytes} bytes, project=${res.included_project})`,
      );
      return {
        canceled: false,
        path: res.path,
        bytes: res.bytes,
        file_count: res.file_count,
        uncompressed_bytes: res.uncompressed_bytes,
        included_project: res.included_project,
        truncated_files: res.truncated_files,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logError('diagnostics', `export failed: ${message}`, err instanceof Error ? err.stack : undefined);
      return { canceled: false, error: message };
    }
  };

  const openLogsDir = async (): Promise<string> => {
    const logDir = opts.getLogDir();
    try {
      fs.mkdirSync(logDir, { recursive: true });
      return (await shell.openPath(logDir)) || '';
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  };

  ipcMain.handle('onset:diagnostics-info', (): DiagnosticsInfo => {
    const projectRoot = opts.getProjectRoot();
    return {
      log_dir: opts.getLogDir(),
      has_project: projectRoot !== '',
      project_name: projectRoot !== '' ? path.basename(projectRoot) : '',
    };
  });

  ipcMain.handle('onset:diagnostics-export', async (_event, options?: { includeProject?: unknown }) => {
    const includeProject =
      options && typeof options === 'object' && typeof options.includeProject === 'boolean'
        ? options.includeProject
        : undefined;
    return runExport(includeProject);
  });

  ipcMain.handle('onset:diagnostics-open-folder', async (_event, targetPath?: unknown): Promise<string> => {
    if (typeof targetPath === 'string' && targetPath !== '') {
      if (lastExportedZipPath !== '' && path.resolve(targetPath) === path.resolve(lastExportedZipPath)) {
        shell.showItemInFolder(lastExportedZipPath);
        return '';
      }
      return '只能打开刚刚导出的诊断包或客户端日志目录';
    }
    return openLogsDir();
  });

  const exportLogsFromMenu = async (): Promise<void> => {
    const result = await runExport();
    if (result.canceled) return;
    const win = opts.getMainWindow();
    if (result.error) {
      const box = {
        type: 'error' as const,
        title: '导出诊断日志失败',
        message: '未能导出诊断日志包',
        detail: result.error,
      };
      if (win) await dialog.showMessageBox(win, box);
      else await dialog.showMessageBox(box);
      return;
    }
    const revealLabel = process.platform === 'darwin' ? '在访达中显示' : '在文件管理器中显示';
    const box = {
      type: 'info' as const,
      title: '诊断日志已导出',
      message: `已保存诊断包（${formatSize(result.bytes ?? 0)}，共 ${result.file_count ?? 0} 个文件）`,
      detail: `${result.path}\n\n日志已自动脱敏，不包含 API Key、Token 或原始 .env 凭据。`,
      buttons: [revealLabel, '完成'],
      defaultId: 0,
      cancelId: 1,
    };
    const picked = win ? await dialog.showMessageBox(win, box) : await dialog.showMessageBox(box);
    if (picked.response === 0 && result.path) shell.showItemInFolder(result.path);
  };

  return {
    exportLogs: exportLogsFromMenu,
    openLogsDir: async () => {
      await openLogsDir();
    },
  };
}

/** 一键安装渲染进程日志转发与诊断导出 IPC，并返回可直接交给 installMenu 的帮助菜单动作。 */
export function setupMainDiagnostics(
  getProjectRoot: () => string,
  getMainWindow: () => BrowserWindow | undefined,
): DiagnosticsMenu {
  installRendererLogIPC();
  const ctrl = installDiagnosticsIPC({ getProjectRoot, getLogDir: getDesktopLogDir, getMainWindow });
  return { exportLogs: () => void ctrl.exportLogs(), openLogsDir: () => void ctrl.openLogsDir() };
}
