// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { mockApi, reply } from '../testing';
import type { PrereqStatus, SetupStatus, SetupTask } from '../types';
import { SetupGuide, useSetup } from './SetupGuide';

afterEach(() => {
  delete window.onset;
});

// 顶栏「前置资源」弹窗里的安装页：与 app.tsx 一样用 useSetup 读状态、交给 SetupGuide。
// 缺项计数照 app.tsx 顶栏药丸的算法（还有没就绪的项才显示药丸）。
function Dialog() {
  const setup = useSetup();
  if (!setup.status) return null;
  const missing = setup.status.items.filter((item) => !item.ready).length;
  return (
    <section id="setup-dialog">
      <output aria-label="缺几项">{missing}</output>
      <SetupGuide setup={setup} compact />
    </section>
  );
}

test('the missing voice tool has a direct install channel that survives a failure and clears the missing badge after completion', async () => {
  const items: PrereqStatus[] = [
    ['skills', 'skills'],
    ['cli', 'cli'],
    ['browser', 'browser'],
    ['ffmpeg', 'ffmpeg'],
    ['tts:minimax', 'tts'],
    ['align:funasr', 'align'],
  ].map(([id, group]) => ({
    id,
    group,
    name: id === 'tts:minimax' ? '配音 MiniMax' : id,
    ready: id !== 'tts:minimax',
    required: !['tts', 'align'].includes(group),
    location: '',
  }));
  let task: SetupTask | undefined;
  let attempts = 0;
  const backend = mockApi({
    '/api/setup': (): SetupStatus => ({ ready: true, items, task, command: '' }),
    'POST /api/setup/run': () => {
      // 第一次下载失败：照实说原因，入口还在；再点一次装上。
      if (++attempts === 1) return reply(500, { message: '测试下载失败，请重试' });
      task = {
        running: true,
        started: new Date().toISOString(),
        items: { 'tts:minimax': { state: 'running', stage: '安装配音工具' } },
        log: 'test.log',
      };
      return reply(202, { running: true });
    },
  });
  const user = userEvent.setup();
  render(<Dialog />);

  await waitFor(() => expect(document.querySelector('#setup-dialog .crew-card')).not.toBeNull());
  const dialog = document.querySelector<HTMLElement>('#setup-dialog')!;
  const voice = [...dialog.querySelectorAll<HTMLElement>('.crew-card')].find((card) =>
    card.textContent?.includes('MiniMax'),
  )!;
  expect(voice).toBeTruthy();
  expect(screen.getByLabelText('缺几项').textContent).toBe('1');
  const install = within(voice).getByRole('button', { name: '安装配音工具' });
  await user.click(install);
  await waitFor(() => expect(dialog.querySelector('.setup-error')?.textContent).toContain('测试下载失败'));
  expect((install as HTMLButtonElement).disabled).toBe(false);
  await user.click(install);
  // 两次都只装这一项，代理没填。
  expect(backend.calls.filter((c) => c.method === 'POST' && c.path === '/api/setup/run').map((c) => c.body)).toEqual([
    { only: ['tts:minimax'], proxy: '' },
    { only: ['tts:minimax'], proxy: '' },
  ]);
  await waitFor(() =>
    expect((within(voice).getByRole('button', { name: '正在准备…' }) as HTMLButtonElement).disabled).toBe(true),
  );

  // 装完：后端报这一项就绪，安装中每秒一次的轮询把它接上，缺项清零。
  items.find((item) => item.id === 'tts:minimax')!.ready = true;
  task = { ...task!, running: false, items: { 'tts:minimax': { state: 'done', stage: '' } } };
  await waitFor(() => expect(dialog.textContent).toContain('摄制组已全部就位'), { timeout: 3000 });
  expect(screen.getByLabelText('缺几项').textContent).toBe('0');
  expect(backend.unmatched).toEqual([]);
});

test('exposes one-click diagnostic log export directly on the failed onboarding crew setup screen', async () => {
  const items: PrereqStatus[] = [
    { id: 'skills', group: 'skills', name: 'HyperFrames 技能', ready: true, required: true, location: '' },
    { id: 'cli', group: 'cli', name: 'HyperFrames CLI', ready: true, required: true, location: '' },
    { id: 'browser', group: 'browser', name: '渲染用浏览器', ready: true, required: true, location: '' },
    { id: 'ffmpeg', group: 'ffmpeg', name: 'ffmpeg / ffprobe', ready: false, required: true, location: '' },
  ];
  const failedTask: SetupTask = {
    running: false,
    started: '2026-12-08T16:00:00.000Z',
    finished: '2026-12-08T16:00:10.000Z',
    items: {
      ffmpeg: { state: 'failed', stage: '下载 ffmpeg', error: 'curl 退出码 22：502 Bad Gateway' },
    },
    error: 'ffmpeg / ffprobe 没准备好：下载 ffmpeg.gz 失败',
    log_tail: ['[download] failed name=ffmpeg.gz attempt=3/3'],
    log: '/Users/demo/.local/share/onset/setup.log',
  };
  mockApi({
    '/api/setup': (): SetupStatus => ({ ready: false, items, task: failedTask, command: 'onset setup' }),
  });

  const exportDiagnostics = vi.fn().mockResolvedValue({
    canceled: false,
    path: '/Users/demo/Downloads/onset-diagnostics-20261209-001000.zip',
    bytes: 65536,
    file_count: 5,
    included_project: false,
  });
  const openDiagnosticsFolder = vi.fn().mockResolvedValue('');
  window.onset = {
    desktop: true,
    platform: 'darwin',
    exportDiagnostics,
    openDiagnosticsFolder,
  };

  const user = userEvent.setup();
  render(<Dialog />);

  expect(await screen.findByText('有人在路上耽搁了')).toBeTruthy();
  // 失败横幅 CTA 与底部工具栏都提供「导出日志」入口
  const exportButtons = screen.getAllByRole('button', { name: '导出日志' });
  expect(exportButtons.length).toBeGreaterThanOrEqual(2);

  await user.click(exportButtons[0]!);
  await waitFor(() => expect(exportDiagnostics).toHaveBeenCalledOnce());
  expect(await screen.findByText(/64 KB · 5 个文件/)).toBeTruthy();
  expect(screen.getByText('/Users/demo/Downloads/onset-diagnostics-20261209-001000.zip')).toBeTruthy();

  await user.click(screen.getByRole('button', { name: '在访达中显示' }));
  expect(openDiagnosticsFolder).toHaveBeenCalledWith('/Users/demo/Downloads/onset-diagnostics-20261209-001000.zip');
});

test('shows concise redacted root cause instead of misleading network copy on non-network setup failure', async () => {
  const items: PrereqStatus[] = [
    { id: 'skills', group: 'skills', name: 'HyperFrames 技能', ready: true, required: true, location: '' },
    { id: 'cli', group: 'cli', name: 'HyperFrames CLI', ready: true, required: true, location: '' },
    { id: 'browser', group: 'browser', name: '渲染用浏览器', ready: true, required: true, location: '' },
    { id: 'ffmpeg', group: 'ffmpeg', name: 'ffmpeg / ffprobe', ready: false, required: true, location: '' },
  ];
  const failedTask: SetupTask = {
    running: false,
    started: '2026-12-09T02:39:20.000Z',
    finished: '2026-12-09T02:39:25.000Z',
    items: {
      ffmpeg: {
        state: 'failed',
        stage: '准备中',
        error: '没有给 win32/arm64 准备 ffmpeg 的下载：请用系统的包管理器安装 ffmpeg（含 ffprobe）后重试',
      },
    },
    error:
      'ffmpeg / ffprobe 没准备好：没有给 win32/arm64 准备 ffmpeg 的下载：请用系统的包管理器安装 ffmpeg（含 ffprobe）后重试',
    log: 'C:\\Users\\demo\\AppData\\Local\\onset\\setup.log',
  };
  mockApi({
    '/api/setup': (): SetupStatus => ({ ready: false, items, task: failedTask, command: 'onset setup' }),
  });
  window.onset = {
    desktop: true,
    platform: 'win32',
    exportDiagnostics: vi.fn(),
    openDiagnosticsFolder: vi.fn(),
  };

  render(<Dialog />);

  expect(await screen.findByText('有人在路上耽搁了')).toBeTruthy();
  expect(screen.queryByText(/多半是网络不太顺/)).toBeNull();
  expect(screen.getByText(/这次看起来不是网络问题/)).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('没有给 win32/arm64 准备 ffmpeg 的下载');
});

test('classifies checksum mismatch and redacts embedded proxy credentials in failure summary', async () => {
  const items: PrereqStatus[] = [
    { id: 'ffmpeg', group: 'ffmpeg', name: 'ffmpeg / ffprobe', ready: false, required: true, location: '' },
  ];
  const failedTask: SetupTask = {
    running: false,
    started: '2026-12-09T02:39:20.000Z',
    finished: '2026-12-09T02:39:25.000Z',
    items: {
      ffmpeg: {
        state: 'failed',
        stage: '下载 ffmpeg',
        error:
          '下载 ffmpeg.gz 失败：ffmpeg.gz 的 sha256 是 aaa，期望 bbb（代理 http://alice:topsecret@127.0.0.1:7890）',
      },
    },
    error:
      'ffmpeg / ffprobe 没准备好：下载 ffmpeg.gz 失败：ffmpeg.gz 的 sha256 是 aaa，期望 bbb（代理 http://alice:topsecret@127.0.0.1:7890）',
    log: '/tmp/setup.log',
  };
  mockApi({
    '/api/setup': (): SetupStatus => ({ ready: false, items, task: failedTask, command: 'onset setup' }),
  });

  render(<Dialog />);

  expect(await screen.findByText('有人在路上耽搁了')).toBeTruthy();
  expect(screen.queryByText(/多半是网络不太顺/)).toBeNull();
  const alert = screen.getByRole('alert').textContent ?? '';
  expect(alert).toContain('sha256');
  expect(alert).not.toContain('topsecret');
  expect(alert).toContain('[REDACTED]');
});

test('classifies long model checksum failures where sha256 appears past the 140-char display summary limit', async () => {
  const items: PrereqStatus[] = [
    {
      id: 'tts:breeze',
      group: 'tts',
      name: '配音 Breeze TTS 2',
      ready: false,
      required: false,
      location: '',
    },
  ];
  const longError =
    '配音 Breeze TTS 2 没准备好：下载模型文件 model.safetensors.index.json 失败：' +
    '下载 model.safetensors.index.json.download 失败（可以加 --proxy 走代理，或设 ONSET_GITHUB_MIRROR 用镜像；断了重跑会接着下）：' +
    'model.safetensors.index.json.download 的 sha256 是 111111，期望 222222';
  expect(longError.indexOf('sha256')).toBeGreaterThan(140);
  const failedTask: SetupTask = {
    running: false,
    started: '2026-12-09T02:39:20.000Z',
    finished: '2026-12-09T02:39:25.000Z',
    items: {
      'tts:breeze': { state: 'failed', stage: '下载模型', error: longError },
    },
    error: longError,
    log: '/tmp/setup.log',
  };
  mockApi({
    '/api/setup': (): SetupStatus => ({ ready: true, items, task: failedTask, command: 'onset setup' }),
  });

  render(<Dialog />);

  expect(await screen.findByText('有人在路上耽搁了')).toBeTruthy();
  expect(screen.queryByText(/多半是网络不太顺/)).toBeNull();
  expect(screen.getByText(/这次看起来不是网络问题/)).toBeTruthy();
  const alert = screen.getByRole('alert').textContent ?? '';
  expect(alert).toContain('model.safetensors.index.json');
  expect(alert).toContain('sha256');
  expect(alert).toContain('期望');
  expect(alert).not.toContain('--proxy');
  expect(alert).not.toContain('走代理');
  expect(alert.length).toBeLessThanOrEqual(140);
});
