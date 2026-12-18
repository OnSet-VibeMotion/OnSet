// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublishInboxItem, PublishInboxStationInfo } from '../../types';
import { UploadCenter } from './UploadCenter';

function makeItem(overrides: Partial<PublishInboxItem> = {}): PublishInboxItem {
  return {
    id: 'pub-20261218010203-a1b2c3',
    label: '便携演示视频',
    source_kind: 'bundle',
    source_path: '/tmp/demo.onset-publish.zip',
    created_at: '2026-12-18T10:00:00Z',
    updated_at: '2026-12-18T10:00:00Z',
    draft: {
      publish_status: 'ready',
      platform: 'xiaohongshu',
      primary_title: '便携演示视频',
      introduction: '这是原始简介',
      hashtags: ['片场', '教程'],
      platform_titles: { xiaohongshu: '小红书短题' },
      video: { path: 'media/video.mp4', duration_seconds: 45, width_px: 1080, height_px: 1440, fps: 30 },
      cover_path: 'media/cover.png',
    },
    video_bytes: 2 * 1024 * 1024,
    video_url: '/api/publish-inbox/pub-20261218010203-a1b2c3/media?role=video',
    cover_url: '/api/publish-inbox/pub-20261218010203-a1b2c3/media?role=cover',
    stations: [{ station_id: 'xiaohongshu-upload', station_name: '小红书上传助手', status: 'todo', detail: '' }],
    ...overrides,
  };
}

function makeUploadStation(): PublishInboxStationInfo {
  return {
    id: 'xiaohongshu-upload',
    name: '小红书上传助手',
    version: '0.2.0',
    description: '上传视频到小红书',
    builtin: false,
    contents: null,
    source: 'github:OnSet-VibeMotion/xiaohongshu-upload#v0.2.0',
    commit: 'abc',
    linked: false,
    experimental: [],
    replaces: '',
    after: 'publish',
    prompt: '',
    nodes: [{ id: 'xhs', label: '小红书上传', step: 'publish', gate: false }],
    pages: [
      {
        id: 'slot',
        label: '小红书一键上传',
        tab: 'x:xiaohongshu-upload:slot',
        url: '/station-ui/xiaohongshu-upload/ui/slot.html',
        reads: ['publish.md'],
      },
    ],
    ops: [
      {
        name: 'prepare',
        tool: '',
        summary: '上传到小红书',
        description: '',
        trigger: 'user',
        project: true,
        list: false,
        form: true,
        params: [],
      },
    ],
    settings: [],
    permissions: { project: false, network: [], uses: [] },
    hooks: [],
    schedules: [],
    inserts: [],
    provides: { tts: '', align: '' },
    renderer_skills: [],
    film_styles: '',
    skins: [],
    flow: null,
    slots: [
      {
        at: 'publish',
        page: 'slot',
        height: 180,
        tab: 'x:xiaohongshu-upload:slot',
        url: '/station-ui/xiaohongshu-upload/ui/slot.html',
      },
    ],
    commands: [],
    inbox_status: {
      station_id: 'xiaohongshu-upload',
      station_name: '小红书上传助手',
      status: 'todo',
      detail: '未上传',
    },
  };
}

const origFetch = globalThis.fetch;
const origOnset = window.onset;

afterEach(() => {
  globalThis.fetch = origFetch;
  window.onset = origOnset;
  vi.restoreAllMocks();
});

describe('UploadCenter', () => {
  it('imports bundle & local video, edits draft fields, and renders publish-slot plugin iframe with inbox context', async () => {
    const items: PublishInboxItem[] = [];
    const calls: { method: string; url: string; body?: unknown }[] = [];
    const station = makeUploadStation();

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body: parsedBody });

      if (url === '/api/publish-inbox' && method === 'GET') {
        return new Response(JSON.stringify({ inbox_dir: '/tmp/inbox', items, upload_stations: [] }), { status: 200 });
      }
      if (url === '/api/publish-inbox/import-bundle' && method === 'POST') {
        const created = makeItem();
        items.unshift(created);
        return new Response(JSON.stringify({ item: created }), { status: 201 });
      }
      if (url === '/api/publish-inbox/from-local' && method === 'POST') {
        const created = makeItem({
          id: 'pub-local-2',
          label: '本地视频',
          source_kind: 'local-video',
          draft: { ...makeItem().draft, primary_title: '本地视频' },
        });
        items.unshift(created);
        return new Response(JSON.stringify({ item: created }), { status: 201 });
      }
      if (url.startsWith('/api/publish-inbox/') && url.endsWith('/stations') && method === 'GET') {
        return new Response(JSON.stringify({ inbox_id: items[0]?.id, stations: [station], problems: [] }), {
          status: 200,
        });
      }
      if (url.startsWith('/api/publish-inbox/') && method === 'PATCH') {
        const id = url.split('/').pop()!;
        const target = items.find((it) => it.id === id)!;
        const updated: PublishInboxItem = {
          ...target,
          updated_at: '2026-12-18T10:05:00Z',
          draft: {
            ...target.draft,
            primary_title: parsedBody.primary_title,
            introduction: parsedBody.introduction,
            hashtags: parsedBody.hashtags,
            platform_titles: parsedBody.platform_titles,
          },
        };
        items.splice(items.indexOf(target), 1, updated);
        return new Response(JSON.stringify({ item: updated }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: 'not found' }), { status: 404 });
    }) as typeof fetch;

    const selectPublishFile = vi
      .fn()
      .mockResolvedValueOnce('/tmp/demo.onset-publish.zip')
      .mockResolvedValueOnce('/tmp/local.mp4');
    window.onset = { desktop: true, platform: 'darwin', selectPublishFile };

    const notify = vi.fn();
    const run = vi.fn();
    render(
      <UploadCenter
        version={0}
        pluginsVersion={0}
        run={run}
        hasProject={false}
        onBack={() => {}}
        onOpenMarket={() => {}}
        notify={notify}
      />,
    );

    // 1. 导入便携发布包
    const importBtn = (await screen.findAllByRole('button', { name: /导入发布包/ }))[0];
    fireEvent.click(importBtn);
    await waitFor(() => expect(screen.getByDisplayValue('便携演示视频')).toBeTruthy());
    expect(calls.some((c) => c.url === '/api/publish-inbox/import-bundle')).toBe(true);

    // 2. 验证内嵌上传插件 iframe 带上了 ?inbox=<id> 上下文
    const iframe = await waitFor(() => {
      const el = document.querySelector('iframe.station-frame') as HTMLIFrameElement | null;
      expect(el).not.toBeNull();
      return el!;
    });
    expect(iframe.getAttribute('src')).toBe(
      '/station-ui/xiaohongshu-upload/ui/slot.html?inbox=pub-20261218010203-a1b2c3',
    );

    // 3. 修改文案并保存（同步 publish.md）
    fireEvent.change(screen.getByLabelText('主标题'), { target: { value: '编辑后的新标题' } });
    fireEvent.change(screen.getByLabelText('小红书标题'), { target: { value: '小红书新短标题' } });
    fireEvent.click(screen.getByRole('button', { name: '保存文案并同步 publish.md' }));
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === 'PATCH' &&
            c.url === '/api/publish-inbox/pub-20261218010203-a1b2c3' &&
            (c.body as { primary_title?: string })?.primary_title === '编辑后的新标题',
        ),
      ).toBe(true),
    );

    // 4. 添加本地视频
    const localBtn = screen.getAllByRole('button', { name: /选择本地视频/ })[0];
    fireEvent.click(localBtn);
    await waitFor(() => expect(calls.some((c) => c.url === '/api/publish-inbox/from-local')).toBe(true));
  });

  it('shows empty plugin guide with one-click Plugin Market jump when no upload plugins are installed', async () => {
    const item = makeItem({ stations: [] });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/publish-inbox') {
        return new Response(JSON.stringify({ inbox_dir: '/tmp/inbox', items: [item], upload_stations: [] }), {
          status: 200,
        });
      }
      if (url.endsWith('/stations')) {
        return new Response(JSON.stringify({ inbox_id: item.id, stations: [], problems: [] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const onOpenMarket = vi.fn();
    render(
      <UploadCenter
        version={0}
        pluginsVersion={0}
        run={() => {}}
        hasProject={false}
        onBack={() => {}}
        onOpenMarket={onOpenMarket}
        notify={() => {}}
      />,
    );

    const marketBtn = await screen.findByRole('button', { name: '前往插件市场安装上传助手' });
    fireEvent.click(marketBtn);
    expect(onOpenMarket).toHaveBeenCalledTimes(1);
  });
});
