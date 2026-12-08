import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readZip } from '@onset/engine/projectzip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  listeners: new Map<string, (...args: any[]) => any>(),
  saveDialogResult: { canceled: false, filePath: '' as string | undefined },
  messageBoxResult: { response: 1 },
  openPath: vi.fn().mockResolvedValue(''),
  showItemInFolder: vi.fn(),
  showSaveDialog: vi.fn(),
  showMessageBox: vi.fn(),
  userDataDir: '',
}));

vi.mock('electron', () => ({
  app: {
    getVersion: () => '2.4.0',
    getPath: (name: string) => (name === 'userData' ? fake.userDataDir : fake.userDataDir),
    setAppLogsPath: vi.fn(),
  },
  dialog: {
    showSaveDialog: (...args: any[]) => fake.showSaveDialog(...args),
    showMessageBox: (...args: any[]) => fake.showMessageBox(...args),
  },
  ipcMain: {
    handle: (name: string, fn: (...args: any[]) => any) => fake.handlers.set(name, fn),
    on: (name: string, fn: (...args: any[]) => any) => fake.listeners.set(name, fn),
  },
  shell: {
    openPath: (...args: any[]) => fake.openPath(...args),
    showItemInFolder: (...args: any[]) => fake.showItemInFolder(...args),
  },
}));

import { installDiagnosticsIPC } from './diagnostics';
import { createRateLimiter, initDesktopLogger, installRendererLogIPC, logError } from './logger';

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-desktop-diag-'));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  fake.handlers.clear();
  fake.listeners.clear();
  vi.clearAllMocks();
  fake.userDataDir = tempDir();
  fake.showSaveDialog.mockImplementation(async () => fake.saveDialogResult);
  fake.showMessageBox.mockImplementation(async () => fake.messageBoxResult);
});

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('desktop main logger and diagnostics IPC', () => {
  it('rate-limits renderer log forwarding and redacts secrets before writing to disk', () => {
    const limiter = createRateLimiter(2, 1000);
    expect(limiter.allow(100)).toEqual({ ok: true, droppedBefore: 0 });
    expect(limiter.allow(200)).toEqual({ ok: true, droppedBefore: 0 });
    expect(limiter.allow(300)).toEqual({ ok: false, droppedBefore: 0 });
    expect(limiter.allow(1200)).toEqual({ ok: true, droppedBefore: 1 });

    const logDir = path.join(fake.userDataDir, 'logs');
    const logger = initDesktopLogger(logDir);
    installRendererLogIPC();

    const onLog = fake.listeners.get('onset:log')!;
    onLog({}, { level: 'error', source: 'token=Zq8mW2nV7pL4kR9t', message: 'boom token=ghp_renderer123456789' });
    // 非字符串 message（如恶意 {toString: 0}）不得抛未捕获异常
    expect(() => onLog({}, { level: 'error', source: 'bad', message: { toString: 0 } })).not.toThrow();
    // 超长敏感 JSON 在截断前已脱敏，不得泄露 session 凭据
    const longJson = JSON.stringify({ cookie: `session=long-secret-cookie-${'x'.repeat(2500)}` });
    onLog({}, { level: 'error', source: 'console.error', message: longJson });

    const written = fs.readFileSync(logger.activePath(), 'utf8');
    expect(written).toContain('[ERROR] [renderer.token=REDACTED]');
    expect(written).toContain('[REDACTED]');
    expect(written).not.toContain('ghp_renderer123456789');
    expect(written).not.toContain('Zq8mW2nV7pL4kR9t');
    expect(written).not.toContain('long-secret-cookie');
  });

  it('exports diagnostics via IPC, restricts open-folder to allowed paths, and supports Help menu export', async () => {
    const logDir = path.join(fake.userDataDir, 'logs');
    initDesktopLogger(logDir);
    logError('main', 'test error with sk-main-secret-12345');

    const projectDir = path.join(fake.userDataDir, 'sample-project');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'onset.conf'), 'ORCHESTRATOR=claude\n');
    fs.writeFileSync(path.join(projectDir, '.env'), 'OPENAI_API_KEY=sk-never-export-this\n');

    const outZip = path.join(fake.userDataDir, 'exported-diag.zip');
    fake.saveDialogResult = { canceled: false, filePath: outZip };

    const controller = installDiagnosticsIPC({
      getProjectRoot: () => projectDir,
      getLogDir: () => logDir,
      getMainWindow: () => undefined,
      getAppVersion: () => '2.4.0',
    });

    const info = await fake.handlers.get('onset:diagnostics-info')!({});
    expect(info).toEqual({ log_dir: logDir, has_project: true, project_name: 'sample-project' });

    const exported = await fake.handlers.get('onset:diagnostics-export')!({}, { includeProject: true });
    expect(exported.canceled).toBe(false);
    expect(exported.path).toBe(outZip);
    expect(exported.included_project).toBe(true);
    expect(exported.file_count).toBeGreaterThanOrEqual(4);

    const unpacked = readZip(fs.readFileSync(outZip));
    const allText = [...unpacked.values()].map((b) => b.toString('utf8')).join('\n');
    expect(allText).not.toContain('sk-main-secret-12345');
    expect(allText).not.toContain('sk-never-export-this');

    // 安全边界：拒绝打开任意路径，只允许打开最近导出的诊断包或日志目录
    const openFolder = fake.handlers.get('onset:diagnostics-open-folder')!;
    expect(await openFolder({}, '/etc/passwd')).toContain('只能打开');
    expect(fake.showItemInFolder).not.toHaveBeenCalled();

    expect(await openFolder({}, outZip)).toBe('');
    expect(fake.showItemInFolder).toHaveBeenCalledWith(outZip);

    expect(await openFolder({}, '')).toBe('');
    expect(fake.openPath).toHaveBeenCalledWith(logDir);

    // 原生菜单触发导出并点击「在访达中显示 / 在文件管理器中显示」
    fake.messageBoxResult = { response: 0 };
    await controller.exportLogs();
    expect(fake.showMessageBox).toHaveBeenCalledOnce();
    expect(fake.showItemInFolder).toHaveBeenCalledTimes(2);
  });
});
