// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFilmStyles } from '../film-styles/shared';
import { HomeRail } from '../home/HomeRail';
import { MimicPanel } from './MimicPanel';
import { type MimicProbeResult, type MimicStyleSummary, MimicStylesChangedEvent } from './types';

const palette = {
  background: '#101820',
  surface: '#18242e',
  primary: '#e63946',
  secondary: '#457b9d',
  accent: '#f1faee',
  ink: '#ffffff',
  inkMuted: '#a8b2bd',
  mood: 'dark' as const,
  contrastRatio: 14.2,
  swatches: [{ hex: '#101820', share: 0.7, oklab: [0.2, 0, 0] as [number, number, number] }],
};

const probeResult: MimicProbeResult = {
  runId: '6f6a2585-0ae4-4f1b-b5dd-f9375ad6f27a',
  dna: {
    source: { filename: 'reference.mp4', width: 1920, height: 1080, durationSec: 2, aspect: '16:9', hasAudio: true },
    palette,
    cadence: {
      shotCount: 1,
      avgShotSec: 2,
      medianShotSec: 2,
      cutsPerMinute: 30,
      pacing: 'fast',
      bpmHint: 120,
      audioEnergyProfile: { rmsDb: -18.2, dynamicRangeDb: 9.4, onsetRatePerSec: 2.1 },
    },
    shots: [
      {
        index: 0,
        startSec: 0,
        endSec: 2,
        durationSec: 2,
        motionLevel: 'kinetic',
        keyframePath: 'keyframes/shot-001.png',
        burstPath: 'bursts/shot-001-burst.png',
      },
    ],
  },
  videoMd: '# Video DNA\n\n## Layer 3 — Shot Table\n\n保留硬切。',
  artifacts: {
    keyframes: ['/api/mimic/artifact/run/keyframes/shot-001.png'],
    bursts: ['/api/mimic/artifact/run/bursts/shot-001-burst.png'],
    seams: ['/api/mimic/artifact/run/seams/cut-001.png'],
  },
};

const installed: MimicStyleSummary = {
  id: 'mimic-vox-editorial',
  slug: 'vox-editorial',
  title: 'Vox 编辑风',
  styleKey: 'x-mimic-vox-editorial/vox-editorial',
  palette,
  pacing: 'fast',
  createdAt: '2026-12-24T00:00:00Z',
};

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const originalFetch = globalThis.fetch;
const originalOnset = window.onset;

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.onset = originalOnset;
  vi.restoreAllMocks();
});

describe('MimicPanel', () => {
  it('selects a native local video, renders DNA, installs a style, refreshes, and copies agent prompts', async () => {
    let installedNow = false;
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === '/api/mimic/styles') return reply({ styles: installedNow ? [installed] : [] });
      if (url === '/api/mimic/probe') return reply(probeResult);
      if (url === '/api/mimic/extract-style') {
        installedNow = true;
        return reply({ runId: probeResult.runId, plugin: installed }, 201);
      }
      return reply({ message: 'not found' }, 404);
    }) as typeof fetch;
    window.onset = {
      desktop: true,
      platform: 'darwin',
      selectPublishFile: vi.fn().mockResolvedValue('/movies/reference.mp4'),
    };
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
    const changed = vi.fn();
    window.addEventListener(MimicStylesChangedEvent, changed, { once: true });
    const onInstalled = vi.fn();
    render(<MimicPanel onClose={() => {}} onInstalled={onInstalled} />);

    expect(
      await screen.findByText('还没有提取风格。完成一次拉片后，把色彩、节奏与动效沉淀成新建视频可选的片场风格。'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '选择本地视频' }));
    expect(await screen.findByText('reference.mp4')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '开始拉片分析' }));
    expect(await screen.findByText('OKLab 色板')).toBeTruthy();
    const probe = calls.find((call) => call.url === '/api/mimic/probe')!;
    expect(JSON.parse(String(probe.init?.body))).toEqual({ videoPath: '/movies/reference.mp4' });
    expect(screen.getByText('#e63946')).toBeTruthy();
    expect(screen.getByText('14.20:1')).toBeTruthy();
    expect(screen.getByText('音乐提示 ≈ 120 BPM · 音频能量 -18.2 dB · 起音 2.1/s')).toBeTruthy();
    expect(screen.getByAltText('镜头 1 关键帧').getAttribute('src')).toBe(probeResult.artifacts.keyframes[0]);
    expect(screen.getByAltText('镜头 1 运动残影').getAttribute('src')).toBe(probeResult.artifacts.bursts[0]);
    expect(document.querySelector('.mimic-video-md pre')?.textContent).toBe(probeResult.videoMd);

    fireEvent.click(screen.getByRole('button', { name: '复制 1:1 复刻指令' }));
    await waitFor(() =>
      expect(clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('## Layer 3 — Shot Table')),
    );
    expect(clipboard.writeText.mock.calls[0][0]).toContain('不要复制参考片里的人脸');
    fireEvent.click(screen.getByRole('button', { name: '复制换词重拍指令' }));
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('先问我新文案')));

    fireEvent.change(screen.getByLabelText('风格标识（slug）'), { target: { value: 'vox-editorial' } });
    fireEvent.change(screen.getByLabelText('中文名称'), { target: { value: 'Vox 编辑风' } });
    fireEvent.change(screen.getByLabelText('补充设计说明（可选）'), { target: { value: '保留硬切。' } });
    fireEvent.click(screen.getByRole('button', { name: '提取并安装为片场风格' }));
    expect(await screen.findByText('「Vox 编辑风」已安装为片场风格，新建视频时立即可选。')).toBeTruthy();
    const extraction = calls.find((call) => call.url === '/api/mimic/extract-style')!;
    expect(JSON.parse(String(extraction.init?.body))).toEqual({
      runId: probeResult.runId,
      name: 'vox-editorial',
      title: 'Vox 编辑风',
      notes: '保留硬切。',
    });
    expect(onInstalled).toHaveBeenCalledWith(installed);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-style-key="x-mimic-vox-editorial/vox-editorial"]')).not.toBeNull();
  });

  it('uploads a raw File with a safe filename header and supports drag/drop validation', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/mimic/styles') return reply({ styles: [] });
      if (String(input) === '/api/mimic/probe') return reply(probeResult);
      return reply({}, 404);
    }) as typeof fetch;
    window.onset = undefined;
    render(<MimicPanel onClose={() => {}} />);
    await screen.findByRole('button', { name: '刷新列表' });
    const file = new File(['video bytes'], '../reference.mov', { type: 'video/quicktime' });
    const input = screen.getByLabelText('上传参考视频文件') as HTMLInputElement;
    await userEvent.upload(input, file);
    fireEvent.click(screen.getByRole('button', { name: '开始拉片分析' }));
    await screen.findByText('OKLab 色板');
    const probeCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url) === '/api/mimic/probe')!;
    const init = probeCall[1]!;
    expect(init.body).toBe(file);
    expect(init.headers).toMatchObject({
      'Content-Type': 'video/quicktime',
      'X-Onset-Filename': encodeURIComponent(file.name),
    });

    const bad = new File(['text'], 'notes.txt', { type: 'text/plain' });
    const dropzone = document.querySelector('.mimic-dropzone')!;
    fireEvent.drop(dropzone, { dataTransfer: { files: [bad] } });
    expect(screen.getByRole('alert').textContent).toContain('请选择 .mp4');
    const huge = new File(['x'], 'huge.mp4', { type: 'video/mp4' });
    Object.defineProperty(huge, 'size', { value: 512 * 1024 * 1024 + 1 });
    fireEvent.drop(dropzone, { dataTransfer: { files: [huge] } });
    expect(screen.getByRole('alert').textContent).toContain('不能超过 512 MB');
  });

  it('surfaces backend list, probe, and extraction errors without losing the workflow', async () => {
    let probeBroken = true;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/mimic/styles') return reply({ message: '风格目录暂不可用' }, 500);
      if (url === '/api/mimic/probe' && !probeBroken) return reply(probeResult);
      if (url === '/api/mimic/extract-style') return reply({ message: '风格标识已存在' }, 409);
      return reply({ message: '无法解码参考视频', code: 'probe_failed' }, 400);
    }) as typeof fetch;
    window.onset = {
      desktop: true,
      platform: 'darwin',
      selectPublishFile: vi.fn().mockResolvedValue('/movies/broken.mp4'),
    };
    render(<MimicPanel onClose={() => {}} />);
    expect((await screen.findByRole('alert')).textContent).toContain('风格目录暂不可用');
    fireEvent.click(screen.getByRole('button', { name: '选择本地视频' }));
    await screen.findByText('broken.mp4');
    fireEvent.click(screen.getByRole('button', { name: '开始拉片分析' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('无法解码参考视频'));
    expect(screen.getByRole('button', { name: '开始拉片分析' })).toHaveProperty('disabled', false);

    probeBroken = false;
    fireEvent.click(screen.getByRole('button', { name: '开始拉片分析' }));
    await screen.findByText('OKLab 色板');
    fireEvent.change(screen.getByLabelText('风格标识（slug）'), { target: { value: 'existing' } });
    fireEvent.click(screen.getByRole('button', { name: '提取并安装为片场风格' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('风格标识已存在'));
    expect(screen.getByRole('button', { name: '提取并安装为片场风格' })).toHaveProperty('disabled', false);
  });

  it('opens from the projectless Home rail', async () => {
    globalThis.fetch = vi.fn(async () => reply({ styles: [] })) as typeof fetch;
    render(
      <HomeRail
        projects={[]}
        summaries={{}}
        currentId=""
        onOpen={async () => {}}
        onRemove={async () => {}}
        onBrowse={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '参考视频提取风格 / Video Mimic' }));
    expect(await screen.findByRole('dialog', { name: '参考视频复刻与风格提取 Video Mimic' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '关闭 Video Mimic' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

function StyleSelectorProbe() {
  const { data } = useFilmStyles(true);
  return <output aria-label="全局风格数量">{data?.styles.length ?? 'loading'}</output>;
}

describe('Mimic global style refresh', () => {
  it('reloads active film-style selectors when a Mimic plugin is installed', async () => {
    let version = 0;
    globalThis.fetch = vi.fn(async () =>
      reply({ styles: Array.from({ length: version }, () => ({})), sources: [] }),
    ) as typeof fetch;
    render(<StyleSelectorProbe />);
    expect(await screen.findByText('0')).toBeTruthy();
    version = 1;
    fireEvent(window, new Event(MimicStylesChangedEvent));
    expect(await screen.findByText('1')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
