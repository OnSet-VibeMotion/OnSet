// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { type MockRequest, mockApi, reply } from '../../testing';
import type { BlenderStatus, SetupStatus } from '../../types';
import { SetupGuide, type SetupHandle } from '../SetupGuide';
import { BlenderSetupCard } from './BlenderSetupCard';

function status(overrides: Partial<BlenderStatus> = {}): BlenderStatus {
  return {
    state: 'missing',
    optional: true,
    installed: false,
    supported: false,
    version: null,
    executable: null,
    source: null,
    platform: 'darwin',
    minimum_version: '4.2.0',
    checked_at: '2026-12-24T00:00:00.000Z',
    message: '未找到 Blender。它只用于可选的 3D 风格；不安装也能用 Three.js 回退完成视频。',
    install: [
      { platform: 'darwin', label: 'macOS · Homebrew', command: 'brew install --cask blender' },
      {
        platform: 'win32',
        label: 'Windows · WinGet',
        command: 'winget install --id BlenderFoundation.Blender --exact',
      },
      { platform: 'linux', label: 'Linux · Snap', command: 'sudo snap install blender --classic' },
    ],
    download_url: 'https://www.blender.org/download/',
    skills_command: 'npx @el4cteo/blender-skills --project .',
    skills_url: 'https://github.com/EL4CTEO/blender-skills',
    fallback: 'threejs-cinema-pbr',
    ...overrides,
  };
}

afterEach(() => {
  delete window.onset;
  vi.unstubAllGlobals();
});

test('missing state copies the platform install and full skills commands and links to external guidance', async () => {
  window.onset = { desktop: true, platform: 'darwin' };
  const backend = mockApi({ '/api/setup/blender': status() });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(<BlenderSetupCard />);

  expect(await screen.findByText('未安装')).toBeTruthy();
  expect(screen.getByText(/不安装也能用 Three.js 回退/)).toBeTruthy();
  expect(screen.getByRole('link', { name: '打开 Blender 下载与安装指南' }).getAttribute('href')).toBe(
    'https://www.blender.org/download/',
  );
  expect(screen.getByRole('link', { name: '完整技能包说明（28 技能 / 45 工具）' }).getAttribute('href')).toBe(
    'https://github.com/EL4CTEO/blender-skills',
  );

  fireEvent.click(screen.getByRole('button', { name: '复制安装命令' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('brew install --cask blender'));
  expect(await screen.findByRole('button', { name: '已复制' })).toBeTruthy();

  fireEvent.click(screen.getByText('需要完整上游技能包时'));
  fireEvent.click(screen.getByRole('button', { name: '复制技能包命令' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('npx @el4cteo/blender-skills --project .'));
  expect(backend.unmatched).toEqual([]);
});

test('unsupported state refreshes into an installed state without an install command', async () => {
  window.onset = { desktop: true, platform: 'win32' };
  let checks = 0;
  const backend = mockApi({
    '/api/setup/blender': (request: MockRequest) => {
      checks++;
      if (request.query.get('refresh') === '1') {
        return status({
          state: 'installed',
          installed: true,
          supported: true,
          version: '4.5.1',
          executable: 'C:\\Program Files\\Blender Foundation\\Blender\\blender.exe',
          source: 'standard',
          message: 'Blender 4.5.1 已就绪；它是可选项，不影响其他制作功能。',
        });
      }
      return status({
        state: 'unsupported',
        installed: true,
        version: '3.6.0',
        executable: 'C:\\Blender\\blender.exe',
        message: 'Blender 3.6.0 低于支持的 4.2.0；请升级，或继续使用 Three.js 回退。',
      });
    },
  });
  const user = userEvent.setup();
  render(<BlenderSetupCard />);

  expect(await screen.findByText('需升级')).toBeTruthy();
  expect(screen.getByText(/Blender 3.6.0 低于支持的 4.2.0/)).toBeTruthy();
  expect(screen.getByText('winget install --id BlenderFoundation.Blender --exact')).toBeTruthy();

  await user.click(screen.getByRole('button', { name: '重新检查' }));
  expect(await screen.findByText('已就绪')).toBeTruthy();
  expect(screen.getByText(/Blender 4.5.1 已就绪/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '复制安装命令' })).toBeNull();
  expect(checks).toBe(2);
  expect(backend.calls[1]?.query.get('refresh')).toBe('1');
});

test('unsupported launch and unknown-version states are unavailable rather than an upgrade request', async () => {
  window.onset = { desktop: true, platform: 'darwin' };
  mockApi({
    '/api/setup/blender': status({
      state: 'unsupported',
      message: 'Blender 候选程序无法启动（EACCES）。请检查安装或 BLENDER_EXE；Three.js 回退仍可使用。',
    }),
  });
  render(<BlenderSetupCard />);

  expect(await screen.findByText('不可用')).toBeTruthy();
  expect(screen.queryByText('需升级')).toBeNull();
});

test('a successful copy retry clears only clipboard errors and preserves probe errors', async () => {
  window.onset = { desktop: true, platform: 'darwin' };
  mockApi({
    '/api/setup/blender': (request: MockRequest) =>
      request.query.get('refresh') === '1' ? reply(500, { message: 'probe still unavailable' }) : status(),
  });
  const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(<BlenderSetupCard />);

  expect(await screen.findByText('未安装')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '复制安装命令' }));
  expect(await screen.findByText('剪贴板不可用，请选中命令手动复制。')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '重新检查' }));
  expect(await screen.findByText('probe still unavailable')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '复制安装命令' }));
  await waitFor(() => expect(screen.queryByText('剪贴板不可用，请选中命令手动复制。')).toBeNull());
  expect(screen.getByText('probe still unavailable')).toBeTruthy();
  expect(screen.getByRole('button', { name: '已复制' })).toBeTruthy();
});

test('the optional card also appears on the all-ready setup screen and stays outside required status', async () => {
  window.onset = { desktop: true, platform: 'darwin' };
  mockApi({ '/api/setup/blender': status({ state: 'installed', installed: true, supported: true, version: '4.4.0' }) });
  const setupStatus: SetupStatus = { ready: true, items: [], command: '' };
  const setup: SetupHandle = {
    status: setupStatus,
    checking: false,
    recheck: vi.fn(),
    start: vi.fn(),
    cancel: vi.fn(),
    startError: '',
    proxy: '',
    setProxy: vi.fn(),
  };
  render(<SetupGuide setup={setup} />);

  expect(screen.getByText('摄制组已全部就位')).toBeTruthy();
  expect(await screen.findByRole('region', { name: 'Blender 可选 3D 后端' })).toBeTruthy();
  await waitFor(() => expect(screen.getByText('已就绪')).toBeTruthy());
  expect(setupStatus.items).toEqual([]);
});

test('renders detected extension chips, empty state, and copyable official install hints', async () => {
  window.onset = { desktop: true, platform: 'darwin' };
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  mockApi({
    '/api/setup/blender': status({
      state: 'installed',
      installed: true,
      supported: true,
      version: '4.4.0',
      extensions: {
        installed: true,
        probe_method: 'extension-cli',
        detected: [
          {
            id: 'vrm_format',
            catalog_id: 'vrm',
            name: 'VRM Add-on for Blender',
            version: '2.20.80',
            enabled: true,
            capabilities: ['vrm-avatar', 'spring-bone'],
            license: 'MIT',
            official_url: 'https://extensions.blender.org/add-ons/vrm-format/',
          },
        ],
        missing_recommended: [
          {
            id: 'camera_shakify',
            name: 'Camera Shakify',
            capabilities: ['handheld-camera'],
            license: 'GPL-3.0-or-later',
            license_notice: 'Read-only runtime detection only.',
            official_url: 'https://extensions.blender.org/add-ons/camera-shakify/',
            install_command: 'blender --command extension install camera_shakify',
            summary: 'Handheld camera presets.',
          },
        ],
        capabilities: ['spring-bone', 'vrm-avatar'],
      },
    }),
  });
  render(<BlenderSetupCard />);

  expect(await screen.findByText('已检测扩展 / Detected Extensions')).toBeTruthy();
  expect(screen.getByText('VRM Add-on for Blender')).toBeTruthy();
  expect(screen.getByText('v2.20.80')).toBeTruthy();
  expect(screen.getByText('1 已安装 / installed')).toBeTruthy();

  fireEvent.click(screen.getByText(/推荐扩展与官方安装命令/));
  expect(screen.getByRole('link', { name: '官方页 / Official' }).getAttribute('href')).toBe(
    'https://extensions.blender.org/add-ons/camera-shakify/',
  );
  expect(screen.getByText('GPL-3.0-or-later')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '复制命令 / Copy' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('blender --command extension install camera_shakify'));
  expect(await screen.findByRole('button', { name: '已复制 / Copied' })).toBeTruthy();
});

test('shows bilingual empty state when no recommended extensions are detected', async () => {
  window.onset = { desktop: true, platform: 'darwin' };
  mockApi({
    '/api/setup/blender': status({
      state: 'installed',
      installed: true,
      supported: true,
      version: '4.4.0',
      extensions: {
        installed: true,
        probe_method: 'extension-cli',
        detected: [],
        missing_recommended: [],
        capabilities: [],
      },
    }),
  });
  render(<BlenderSetupCard />);

  expect(await screen.findByText(/未检测到已安装的推荐扩展/)).toBeTruthy();
  expect(screen.getByText('0 已安装 / installed')).toBeTruthy();
});

test('shows unknown probe state and recheck hint when probe_method is none with empty detected list', async () => {
  window.onset = { desktop: true, platform: 'darwin' };
  mockApi({
    '/api/setup/blender': status({
      state: 'installed',
      installed: true,
      supported: true,
      version: '4.4.0',
      extensions: {
        installed: true,
        probe_method: 'none',
        detected: [],
        missing_recommended: [],
        capabilities: [],
      },
    }),
  });
  render(<BlenderSetupCard />);

  expect(await screen.findByText('探测未知 / Unknown')).toBeTruthy();
  expect(screen.getByText(/扩展探测失败或未执行/)).toBeTruthy();
  expect(screen.getByRole('button', { name: '重新检查' })).toBeTruthy();
  expect(screen.queryByText('0 已安装 / installed')).toBeNull();
  expect(screen.queryByText(/未检测到已安装的推荐扩展/)).toBeNull();
});
