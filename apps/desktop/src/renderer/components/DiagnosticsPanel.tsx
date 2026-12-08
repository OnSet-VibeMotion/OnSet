import { useEffect, useState } from 'react';
import type { DiagnosticsExportResponse, DiagnosticsInfo } from '../diagnostics';
import { sizeText } from './Updates';

/**
 * 设置页「诊断与日志」面板：
 * - 一键导出脱敏后的诊断日志 ZIP（弹窗选保存路径，默认附带当前项目运行日志）；
 * - 导出成功后显示文件路径、体积、文件数，并提供「在访达中显示 / 在文件管理器中打开」快捷按钮；
 * - 支持一键打开客户端日志目录；
 * - 仅在桌面端 preload 存在时可执行本地打包，纯浏览器预览模式给出清晰提示。
 */
export function DiagnosticsPanel({ hasProject }: { hasProject: boolean }) {
  const bridge = window.onset;
  const available = Boolean(bridge?.exportDiagnostics);
  const [info, setInfo] = useState<DiagnosticsInfo | null>(null);
  const [includeProject, setIncludeProject] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<DiagnosticsExportResponse | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!bridge?.diagnosticsInfo) return;
    let alive = true;
    void bridge.diagnosticsInfo().then(
      (data) => {
        if (alive) setInfo(data);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [bridge, hasProject]);

  const projectReady = hasProject || Boolean(info?.has_project);
  const revealLabel = bridge?.platform === 'darwin' ? '在访达中显示' : '在文件管理器中打开';

  const handleExport = async () => {
    if (!bridge?.exportDiagnostics || exporting) return;
    setExporting(true);
    setError('');
    try {
      const res = await bridge.exportDiagnostics({ includeProject: projectReady ? includeProject : false });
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

  const handleOpenFolder = async (filePath?: string) => {
    if (!bridge?.openDiagnosticsFolder) return;
    setError('');
    try {
      const errMsg = await bridge.openDiagnosticsFolder(filePath);
      if (errMsg) setError(errMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="settings-card diagnostics-panel" aria-label="诊断与日志">
      <div className="diagnostics-head">
        <div className="diagnostics-title">
          <strong>一键导出诊断包（ZIP）</strong>
          <span>包含系统与依赖摘要、客户端运行日志、安装日志{projectReady ? '与当前项目文本诊断日志' : ''}。</span>
        </div>
        <div className="diagnostics-actions">
          <button
            type="button"
            className="primary"
            disabled={!available || exporting}
            onClick={() => void handleExport()}
          >
            {exporting ? '正在打包…' : '导出诊断日志…'}
          </button>
          <button type="button" disabled={!bridge?.openDiagnosticsFolder} onClick={() => void handleOpenFolder()}>
            打开日志目录
          </button>
        </div>
      </div>

      <p className="diagnostics-privacy">
        日志已自动脱敏，不含 API Key、Token、Cookie 或原始 .env / services.json 凭据，也不会打包视频/音频等大文件。
      </p>

      {projectReady && (
        <label className="diagnostics-toggle">
          <input type="checkbox" checked={includeProject} onChange={(e) => setIncludeProject(e.target.checked)} />
          <span>
            包含当前项目日志
            {info?.project_name ? `（${info.project_name}）` : ''}
          </span>
        </label>
      )}

      {!available && (
        <p className="diagnostics-note">
          当前未运行在桌面客户端中；命令行可使用 <code>onset logs export</code> 导出诊断日志。
        </p>
      )}

      {info?.log_dir && (
        <p className="diagnostics-dir" title={info.log_dir}>
          日志目录：{info.log_dir}
        </p>
      )}

      {error && (
        <p className="diagnostics-error" role="alert">
          {error}
        </p>
      )}

      {result && result.path && (
        <div className="diagnostics-result" role="status">
          <div className="diagnostics-result-meta">
            <strong>
              导出成功（{sizeText(result.bytes ?? 0)} · {result.file_count ?? 0} 个文件
              {result.included_project ? ' · 含项目日志' : ''}）
            </strong>
            <span className="diagnostics-path">{result.path}</span>
          </div>
          {bridge?.openDiagnosticsFolder && (
            <button type="button" onClick={() => void handleOpenFolder(result.path)}>
              {revealLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
