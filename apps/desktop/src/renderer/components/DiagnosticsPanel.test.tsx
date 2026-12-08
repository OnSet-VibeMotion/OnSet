// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installRendererErrorForwarding } from '../diagnostics';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { ErrorBoundary } from './ErrorBoundary';

afterEach(() => {
  delete window.onset;
  vi.restoreAllMocks();
});

describe('DiagnosticsPanel and renderer error forwarding', () => {
  it('exports diagnostics with project toggle, shows result, and reveals file or logs folder', async () => {
    const user = userEvent.setup();
    const exportDiagnostics = vi.fn().mockResolvedValue({
      canceled: false,
      path: '/Users/demo/Downloads/onset-diagnostics-20261208-120000.zip',
      bytes: 131072,
      file_count: 8,
      included_project: true,
    });
    const openDiagnosticsFolder = vi.fn().mockResolvedValue('');
    const diagnosticsInfo = vi.fn().mockResolvedValue({
      log_dir: '/Users/demo/Library/Application Support/片场/logs',
      has_project: true,
      project_name: 'demo-film',
    });

    window.onset = {
      desktop: true,
      platform: 'darwin',
      diagnosticsInfo,
      exportDiagnostics,
      openDiagnosticsFolder,
    };

    render(<DiagnosticsPanel hasProject />);

    expect(await screen.findByText(/日志已自动脱敏/)).toBeTruthy();
    const toggle = (await screen.findByRole('checkbox', { name: /包含当前项目日志/ })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    // 导出（默认包含当前项目）
    await user.click(screen.getByRole('button', { name: '导出诊断日志…' }));
    await waitFor(() => expect(exportDiagnostics).toHaveBeenCalledWith({ includeProject: true }));
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.getByText(/128 KB · 8 个文件/)).toBeTruthy();
    expect(screen.getByText('/Users/demo/Downloads/onset-diagnostics-20261208-120000.zip')).toBeTruthy();

    // 点击「在访达中显示」
    await user.click(screen.getByRole('button', { name: '在访达中显示' }));
    expect(openDiagnosticsFolder).toHaveBeenCalledWith('/Users/demo/Downloads/onset-diagnostics-20261208-120000.zip');

    // 取消勾选「包含当前项目日志」后再导出
    await user.click(toggle);
    expect(toggle.checked).toBe(false);
    await user.click(screen.getByRole('button', { name: '导出诊断日志…' }));
    await waitFor(() => expect(exportDiagnostics).toHaveBeenLastCalledWith({ includeProject: false }));

    // 打开日志目录
    await user.click(screen.getByRole('button', { name: '打开日志目录' }));
    expect(openDiagnosticsFolder).toHaveBeenLastCalledWith(undefined);
  });

  it('displays error alert when diagnostics export fails', async () => {
    const user = userEvent.setup();
    window.onset = {
      desktop: true,
      platform: 'win32',
      diagnosticsInfo: vi.fn().mockResolvedValue({ log_dir: 'C:\\logs', has_project: false, project_name: '' }),
      exportDiagnostics: vi.fn().mockResolvedValue({ canceled: false, error: '磁盘空间不足' }),
      openDiagnosticsFolder: vi.fn().mockResolvedValue(''),
    };

    render(<DiagnosticsPanel hasProject={false} />);
    await user.click(screen.getByRole('button', { name: '导出诊断日志…' }));
    expect((await screen.findByRole('alert')).textContent).toContain('磁盘空间不足');
  });

  it('forwards renderer console/window errors and catches React crashes in ErrorBoundary', async () => {
    const log = vi.fn();
    const exportDiagnostics = vi.fn().mockResolvedValue({
      canceled: false,
      path: '/tmp/crash-diag.zip',
      bytes: 1024,
      file_count: 3,
    });
    window.onset = { desktop: true, platform: 'darwin', log, exportDiagnostics };

    const cleanup = installRendererErrorForwarding();
    try {
      const origSpy = vi.spyOn(console, 'warn');
      console.warn('warning sample', 42);
      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'warn', source: 'console.warn', message: 'warning sample 42' }),
      );
      console.warn({ cookie: `session=renderer-secret-xyz-${'a'.repeat(2200)}` });
      const lastCall = log.mock.calls[log.mock.calls.length - 1][0];
      expect(lastCall.message).not.toContain('renderer-secret-xyz');
      expect(lastCall.message).toContain('[REDACTED]');
      origSpy.mockRestore();
    } finally {
      cleanup();
    }

    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    function Boom(): never {
      throw new Error('render exploded');
    }
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert').textContent).toContain('render exploded');
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'error', source: 'react.boundary', message: 'render exploded' }),
    );
    await userEvent.click(screen.getByRole('button', { name: '导出诊断日志…' }));
    await waitFor(() => expect(exportDiagnostics).toHaveBeenCalled());
    expect(await screen.findByText(/\/tmp\/crash-diag\.zip/)).toBeTruthy();
    consoleErrSpy.mockRestore();
  });
});
