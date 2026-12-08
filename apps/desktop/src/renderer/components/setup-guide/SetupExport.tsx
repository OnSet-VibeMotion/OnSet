import { useState } from 'react';
import type { DiagnosticsExportResponse } from '../../diagnostics';
import { sizeText } from '../Updates';

export interface SetupDiagnosticsHandle {
  available: boolean;
  exporting: boolean;
  result: DiagnosticsExportResponse | null;
  error: string;
  exportLogs: () => Promise<void>;
  revealResult: () => Promise<void>;
  dismiss: () => void;
}

/**
 * 引导页 / 摄制组就位安装页复用主进程诊断导出 IPC：
 * 用户尚未进入主界面设置页、安装失败卡在「有人在路上耽搁了」时也能当场一键导出脱敏诊断包。
 */
export function useSetupDiagnosticsExport(): SetupDiagnosticsHandle {
  const bridge = window.onset;
  const available = Boolean(bridge?.exportDiagnostics);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<DiagnosticsExportResponse | null>(null);
  const [error, setError] = useState('');

  const exportLogs = async () => {
    if (!bridge?.exportDiagnostics || exporting) return;
    setExporting(true);
    setError('');
    try {
      const res = await bridge.exportDiagnostics();
      if (res.canceled) return;
      if (res.error) {
        setError(res.error);
        return;
      }
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const revealResult = async () => {
    if (!bridge?.openDiagnosticsFolder || !result?.path) return;
    setError('');
    try {
      const msg = await bridge.openDiagnosticsFolder(result.path);
      if (msg) setError(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const dismiss = () => {
    setResult(null);
    setError('');
  };

  return { available, exporting, result, error, exportLogs, revealResult, dismiss };
}

export function SetupExportNotice({ diag }: { diag: SetupDiagnosticsHandle }) {
  if (!diag.error && !diag.result?.path) return null;
  const revealLabel = window.onset?.platform === 'darwin' ? '在访达中显示' : '在文件管理器中打开';
  if (diag.error) {
    return (
      <div className="setup-export-notice error" role="alert">
        <span>导出诊断日志失败：{diag.error}</span>
        <button type="button" className="setup-link" onClick={diag.dismiss}>
          关闭
        </button>
      </div>
    );
  }
  const res = diag.result!;
  return (
    <div className="setup-export-notice" role="status">
      <div className="setup-export-meta">
        <strong>
          已导出脱敏诊断包（{sizeText(res.bytes ?? 0)} · {res.file_count ?? 0} 个文件）
        </strong>
        <span className="setup-export-path">{res.path}</span>
      </div>
      <div className="setup-export-actions">
        {window.onset?.openDiagnosticsFolder && (
          <button type="button" className="setup-link" onClick={() => void diag.revealResult()}>
            {revealLabel}
          </button>
        )}
        <button type="button" className="setup-link" onClick={diag.dismiss}>
          收起
        </button>
      </div>
    </div>
  );
}
