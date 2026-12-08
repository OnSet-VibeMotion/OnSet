/**
 * 桌面端诊断日志导出工作线程入口（由 apps/desktop/src/main/diagnostics.ts 经 worker_threads 启动）。
 *
 * 将磁盘扫描、正则/JSON 脱敏与 ZIP 压缩完全移出 Electron 主线程，防止大日志场景阻塞 IPC 与窗口响应。
 */
import { parentPort, workerData } from 'node:worker_threads';
import { type ExportDiagnosticsOptions, exportDiagnosticsZip } from '@onset/engine/diagnostics';

if (parentPort) {
  try {
    const result = exportDiagnosticsZip(workerData as ExportDiagnosticsOptions);
    parentPort.postMessage({ ok: true, result });
  } catch (err) {
    parentPort.postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
  }
}
