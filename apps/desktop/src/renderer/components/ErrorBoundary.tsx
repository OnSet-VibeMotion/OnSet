import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State {
  error: Error | null;
  exporting: boolean;
  exportNote: string;
}

/**
 * 顶层 React ErrorBoundary：界面渲染崩溃时记录堆栈到滚动日志，
 * 并提供一键「导出诊断日志」与「重新加载」退路，确保异常状态下也能拿到完整排查包。
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null, exporting: false, exportNote: '' };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const detail = [error.stack, info.componentStack].filter(Boolean).join('\n');
    window.onset?.log?.({
      level: 'error',
      source: 'react.boundary',
      message: error.message || 'React render error',
      detail,
    });
  }

  private handleExport = async () => {
    if (!window.onset?.exportDiagnostics || this.state.exporting) return;
    this.setState({ exporting: true, exportNote: '' });
    try {
      const res = await window.onset.exportDiagnostics({ includeProject: true });
      if (res.canceled) {
        this.setState({ exporting: false });
      } else if (res.error) {
        this.setState({ exporting: false, exportNote: `导出失败：${res.error}` });
      } else {
        this.setState({ exporting: false, exportNote: `已导出至：${res.path}` });
      }
    } catch (err) {
      this.setState({ exporting: false, exportNote: `导出失败：${err instanceof Error ? err.message : String(err)}` });
    }
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          padding: 32,
          background: 'var(--bg)',
          color: 'var(--text)',
          fontFamily: 'var(--sans)',
        }}
      >
        <div
          style={{
            maxWidth: 520,
            width: '100%',
            padding: 24,
            border: '1px solid var(--line)',
            borderRadius: 'var(--radius)',
            background: 'var(--panel)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <h2 style={{ margin: 0, font: '600 18px var(--serif)' }}>界面遇到意外错误</h2>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)', lineHeight: 1.7 }}>
            异常已自动记录到本地诊断日志。你可以先导出脱敏后的诊断包用于排查，再重新载入界面。
          </p>
          <pre
            style={{
              margin: 0,
              padding: 12,
              borderRadius: 8,
              background: 'var(--well)',
              color: 'var(--text-2)',
              font: '11px/1.6 var(--mono)',
              overflow: 'auto',
              maxHeight: 160,
              whiteSpace: 'pre-wrap',
            }}
          >
            {this.state.error.message}
          </pre>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {window.onset?.exportDiagnostics && (
              <button
                type="button"
                className="primary"
                disabled={this.state.exporting}
                onClick={() => void this.handleExport()}
              >
                {this.state.exporting ? '正在打包…' : '导出诊断日志…'}
              </button>
            )}
            <button type="button" onClick={() => window.location.reload()}>
              重新加载
            </button>
          </div>
          {this.state.exportNote && (
            <p style={{ margin: 0, font: '12px/1.6 var(--mono)', color: 'var(--muted)', wordBreak: 'break-all' }}>
              {this.state.exportNote}
            </p>
          )}
        </div>
      </div>
    );
  }
}
