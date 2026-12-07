// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockApi } from '../../testing';
import type { ProjectState, Scene, SceneTimelineSpan } from '../../types';
import { Preview } from '../Preview';
import { idleActivity, sceneRow } from '../previewTesting';
import { resetAnnotationStore } from './index';

function mockVideoMetrics(
  video: HTMLVideoElement,
  opts: { duration: number; videoWidth: number; videoHeight: number; clientWidth: number; clientHeight: number },
) {
  let time = 0;
  let paused = false;
  const pauseSpy = vi.fn(() => {
    paused = true;
    video.dispatchEvent(new Event('pause'));
  });
  const playSpy = vi.fn(() => {
    paused = false;
    video.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  Object.defineProperties(video, {
    duration: { configurable: true, get: () => opts.duration },
    videoWidth: { configurable: true, get: () => opts.videoWidth },
    videoHeight: { configurable: true, get: () => opts.videoHeight },
    clientWidth: { configurable: true, get: () => opts.clientWidth },
    clientHeight: { configurable: true, get: () => opts.clientHeight },
    paused: { configurable: true, get: () => paused },
    pause: { configurable: true, value: pauseSpy },
    play: { configurable: true, value: playSpy },
    currentTime: {
      configurable: true,
      get: () => time,
      set: (v: number) => {
        time = v;
        video.dispatchEvent(new Event('seeked'));
      },
    },
  });
  fireEvent.loadedMetadata(video);
  return { pauseSpy, playSpy, getTime: () => time };
}

function dragOn(layer: Element, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(layer, { button: 0, buttons: 1, pointerId: 1, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(layer, {
    buttons: 1,
    pointerId: 1,
    clientX: (from[0] + to[0]) / 2,
    clientY: (from[1] + to[1]) / 2,
  });
  fireEvent.pointerMove(layer, { buttons: 1, pointerId: 1, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(layer, { button: 0, buttons: 0, pointerId: 1, clientX: to[0], clientY: to[1] });
}

function projectState(canvas = '1920×1080', fps = '30', projectPath = '/tmp/demo-project'): ProjectState {
  return {
    project: { id: 'p1', path: projectPath, name: 'Demo' },
    metadata: { canvas, fps },
    scenes: { total: 2, completed: 2, stale: 0 },
  };
}

beforeEach(() => {
  Element.prototype.setPointerCapture ??= function () {};
  resetAnnotationStore();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetAnnotationStore();
});

describe('Screening Room visual frame-annotation flow', () => {
  it('supports pause -> draw box/circle across frames -> edit/delete -> send structured repair payload on SceneTab', async () => {
    const scenes: Scene[] = [
      sceneRow('scene-001', { exists: true, duration_seconds: 2 }),
      sceneRow('scene-002', { exists: true, duration_seconds: 3 }),
    ];
    mockApi({
      '/api/storyboard': { gate: null, plan_path: '', installed_styles: [], scenes: [] },
      '/api/film-style': { installed: false },
      '/api/scenes/scene-001/activity': idleActivity('scene-001'),
    });
    const onQuick = vi.fn();
    const { container } = render(
      <Preview
        tab="scene"
        state={projectState('1920×1080', '30')}
        scenes={scenes}
        usage={null}
        sceneId="scene-001"
        filePath=""
        tree={[]}
        recent={new Set()}
        version={1}
        pages={[]}
        progress={null}
        busy=""
        onTab={vi.fn()}
        onAttach={vi.fn()}
        onQuick={onQuick}
        onFile={vi.fn()}
        onScene={vi.fn()}
        onTurn={vi.fn()}
        run={vi.fn()}
      />,
    );

    const video = container.querySelector('video:not(.thumb)') as HTMLVideoElement;
    // 16:9 video in a square 400x400 letterboxed container: content rect y=[87.5..312.5], h=225
    const { pauseSpy } = mockVideoMetrics(video, {
      duration: 2,
      videoWidth: 1920,
      videoHeight: 1080,
      clientWidth: 400,
      clientHeight: 400,
    });

    // Activate Screening Room annotation mode
    await userEvent.click(screen.getByRole('button', { name: /标注审片/ }));
    expect(pauseSpy).toHaveBeenCalled();
    const layer = container.querySelector('.frame-annot-layer')!;
    expect(layer).toBeTruthy();
    expect(container.querySelector('.select-layer')).toBeNull();

    // Draw box on frame 0 and cancel with Escape
    dragOn(layer, [100, 87.5 + 45], [300, 87.5 + 180]);
    const inputCancel = screen.getByRole('textbox', { name: '批注内容' });
    await userEvent.type(inputCancel, '草稿取消{Escape}');
    expect(screen.queryByRole('dialog', { name: '添加画面批注' })).toBeNull();
    expect(screen.queryByText(/待发画面批注/)).toBeNull();

    // Draw box again and submit with Enter
    dragOn(layer, [100, 87.5 + 45], [300, 87.5 + 180]);
    await userEvent.type(screen.getByRole('textbox', { name: '批注内容' }), '主标题太靠左{Enter}');
    expect(screen.getByText('待发画面批注（1）')).toBeTruthy();
    expect(screen.getByRole('button', { name: '批注 #1：主标题太靠左' })).toBeTruthy();

    // Step forward 10 frames (Shift+ArrowRight -> frame 10), switch to circle, draw second note
    await userEvent.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(screen.queryByRole('button', { name: '批注 #1：主标题太靠左' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: '圆框' }));
    dragOn(layer, [200, 87.5 + 90], [360, 87.5 + 180]);
    await userEvent.type(screen.getByRole('textbox', { name: '批注内容' }), '右下角图标裁切{Enter}');
    expect(screen.getByText('待发画面批注（2）')).toBeTruthy();
    expect(screen.getByRole('button', { name: '批注 #2：右下角图标裁切' })).toBeTruthy();

    // Click item #1 in the queue to jump back to frame 0
    const queue = screen.getByRole('region', { name: '画面标注审片面板' });
    await userEvent.click(within(queue).getByRole('button', { name: /scene-001.*帧 0/ }));
    expect(screen.getByRole('button', { name: '批注 #1：主标题太靠左' })).toBeTruthy();

    // Edit item #1 inline
    await userEvent.click(screen.getByRole('button', { name: '编辑批注 #1' }));
    const editInput = screen.getByRole('textbox', { name: '编辑批注内容' });
    await userEvent.clear(editInput);
    await userEvent.type(editInput, '主标题右移居中{Enter}');
    expect(screen.getByText('主标题右移居中')).toBeTruthy();

    // Send all notes to Agent
    await userEvent.click(screen.getByRole('button', { name: '发送批注给导演' }));
    await vi.waitFor(() => expect(onQuick).toHaveBeenCalledTimes(1));
    const [prompt, attachments] = onQuick.mock.calls[0] as [string, unknown[]];
    expect(attachments).toEqual([]);
    expect(prompt).toContain('scene/repair');
    expect(prompt).toContain('主标题右移居中');
    expect(prompt).toContain('右下角图标裁切');

    const jsonBlock = prompt.match(/```json\n([\s\S]+?)\n```/);
    expect(jsonBlock).not.toBeNull();
    const payload = JSON.parse(jsonBlock![1]);
    expect(payload.schema).toBe('onset.frame_annotations.v1');
    expect(payload.count).toBe(2);
    expect(payload.annotations[0]).toMatchObject({
      coordinateSystem: 'scene',
      sceneId: 'scene-001',
      frame: 0,
      sceneFrame: 0,
      shape: 'box',
      bbox: [0.25, 0.2, 0.5, 0.6],
      pixelRect: { x: 480, y: 216, w: 960, h: 648 },
      note: '主标题右移居中',
    });
    expect(payload.annotations[1]).toMatchObject({
      coordinateSystem: 'scene',
      sceneId: 'scene-001',
      frame: 10,
      sceneFrame: 10,
      shape: 'circle',
      bbox: [0.5, 0.4, 0.4, 0.4],
      note: '右下角图标裁切',
    });

    // Queue clears and standard select-layer is restored after send
    await vi.waitFor(() => expect(screen.queryByText(/待发画面批注/)).toBeNull());
    expect(container.querySelector('.select-layer')).toBeTruthy();
  });

  it('uses backend concat timeline_spans (dir order != id order) and emits scene-local sceneFrame on FinalTab', async () => {
    // Directory order ('a' -> scene-002 first, 'b' -> scene-001 second) differs from id-sorted scenes list.
    const scenes: Scene[] = [
      sceneRow('scene-001', { directory: 'scenes/b', exists: true, duration_seconds: 3 }),
      sceneRow('scene-002', { directory: 'scenes/a', exists: true, duration_seconds: 2 }),
    ];
    const timelineSpans: SceneTimelineSpan[] = [
      { id: 'scene-002', start_seconds: 0, end_seconds: 2 },
      { id: 'scene-001', start_seconds: 2, end_seconds: 5 },
    ];
    mockApi({ '/api/review': { available: false, issues: [] } });
    const onQuick = vi.fn().mockResolvedValue(true);
    const { container } = render(
      <Preview
        tab="final"
        state={projectState('1080×1920', '30')}
        scenes={scenes}
        timelineSpans={timelineSpans}
        usage={null}
        sceneId="scene-001"
        filePath=""
        tree={[{ path: 'final.mp4', size: 1000, mtime: 1 }]}
        recent={new Set()}
        version={1}
        pages={[]}
        progress={null}
        busy=""
        onTab={vi.fn()}
        onAttach={vi.fn()}
        onQuick={onQuick}
        onFile={vi.fn()}
        onScene={vi.fn()}
        onTurn={vi.fn()}
        run={vi.fn()}
      />,
    );

    const video = container.querySelector('.final-tab video') as HTMLVideoElement;
    // 9:16 portrait video inside wide 800x400 container -> pillarboxed x=[287.5..512.5], w=225
    mockVideoMetrics(video, {
      duration: 5,
      videoWidth: 1080,
      videoHeight: 1920,
      clientWidth: 800,
      clientHeight: 400,
    });

    await userEvent.click(screen.getByRole('button', { name: /标注审片/ }));
    expect(video.hasAttribute('controls')).toBe(false);

    // Seek to 2.5s (inside scene-001 [2..5] -> full-film frame 75, scene-local frame 15 @ 0.50s)
    fireEvent.change(screen.getByRole('slider', { name: '播放位置' }), { target: { value: '2.5' } });
    expect(screen.getByText(/帧 75 · 00:02\.50 · scene-001/)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: '圆框' }));
    const layer = container.querySelector('.frame-annot-layer')!;
    dragOn(layer, [287.5 + 45, 100], [287.5 + 180, 300]);
    await userEvent.type(screen.getByRole('textbox', { name: '批注内容' }), '底部字幕遮挡重点{Enter}');

    await userEvent.click(screen.getByRole('button', { name: '发送批注给导演' }));
    await vi.waitFor(() => expect(onQuick).toHaveBeenCalledTimes(1));
    const [prompt] = onQuick.mock.calls[0] as [string];
    expect(prompt).toContain('final.mp4 全片帧 75 @ 2.50s → 镜头 scene-001 镜头内帧 15 @ 0.50s');
    const parsed = JSON.parse(prompt.match(/```json\n([\s\S]+?)\n```/)![1]);
    expect(parsed.resolution).toBe('1080x1920');
    expect(parsed.annotations[0]).toEqual({
      index: 1,
      coordinateSystem: 'film',
      sceneId: 'scene-001',
      target: 'final.mp4',
      frame: 75,
      timeSec: 2.5,
      filmFrame: 75,
      filmTimeSec: 2.5,
      sceneFrame: 15,
      sceneTimeSec: 0.5,
      fps: 30,
      shape: 'circle',
      bbox: [0.2, 0.25, 0.6, 0.5],
      pixelRect: { x: 216, y: 480, w: 648, h: 960 },
      resolution: '1080x1920',
      note: '底部字幕遮挡重点',
    });
  });

  it('persists queued annotations across panel collapse/reopen, locks transport while drafting, and preserves queue on blocked send', async () => {
    const scenes: Scene[] = [sceneRow('scene-001', { exists: true, duration_seconds: 2 })];
    mockApi({
      '/api/storyboard': { gate: null, plan_path: '', installed_styles: [], scenes: [] },
      '/api/film-style': { installed: false },
      '/api/scenes/scene-001/activity': idleActivity('scene-001'),
    });
    const onQuick = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const makeProps = (state = projectState('1920×1080', '30', '/tmp/proj-a')) => ({
      tab: 'scene' as const,
      state,
      scenes,
      usage: null,
      sceneId: 'scene-001',
      filePath: '',
      tree: [],
      recent: new Set<string>(),
      version: 1,
      pages: [],
      progress: null,
      busy: '',
      onTab: vi.fn(),
      onAttach: vi.fn(),
      onQuick,
      onFile: vi.fn(),
      onScene: vi.fn(),
      onTurn: vi.fn(),
      run: vi.fn(),
    });

    const view = render(<Preview {...makeProps()} />);
    const video = view.container.querySelector('video:not(.thumb)') as HTMLVideoElement;
    mockVideoMetrics(video, { duration: 2, videoWidth: 1920, videoHeight: 1080, clientWidth: 400, clientHeight: 225 });

    await userEvent.click(screen.getByRole('button', { name: /标注审片/ }));
    const layer = view.container.querySelector('.frame-annot-layer')!;
    dragOn(layer, [40, 20], [200, 120]);

    // While draft popover is open, transport controls are disabled and keyboard ArrowRight does not discard the draft.
    const noteInput = screen.getByRole('textbox', { name: '批注内容' }) as HTMLInputElement;
    await userEvent.type(noteInput, '未提交草稿');
    expect((screen.getByRole('button', { name: '前进一帧' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('slider', { name: '播放位置' }) as HTMLInputElement).disabled).toBe(true);
    noteInput.blur();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('dialog', { name: '添加画面批注' })).toBeTruthy();
    expect(noteInput.value).toBe('未提交草稿');

    // Submit the draft into the pending queue
    await userEvent.click(screen.getByRole('button', { name: '添加' }));
    expect(screen.getByText('待发画面批注（1）')).toBeTruthy();

    // Simulate collapsing the Preview panel (unmount) and reopening it (remount) for the same project
    view.unmount();
    const reopened = render(<Preview {...makeProps()} />);
    expect(screen.getByText('待发画面批注（1）')).toBeTruthy();
    expect(screen.getByText('未提交草稿')).toBeTruthy();

    // First send is blocked (returns false): annotations stay intact and error is displayed instead of success
    await userEvent.click(screen.getByRole('button', { name: '发送批注给导演' }));
    await vi.waitFor(() => expect(screen.getByText(/已保留全部批注/)).toBeTruthy());
    expect(screen.getByText('待发画面批注（1）')).toBeTruthy();
    expect(screen.queryByText(/已发送 1 条/)).toBeNull();

    // Retry succeeds (returns true): queue clears and success message appears
    await userEvent.click(screen.getByRole('button', { name: '发送批注给导演' }));
    await vi.waitFor(() => expect(screen.getByText(/已发送 1 条/)).toBeTruthy());
    expect(screen.queryByText(/待发画面批注/)).toBeNull();

    // Switching to another project resets any queued annotations
    const video2 = reopened.container.querySelector('video:not(.thumb)') as HTMLVideoElement;
    mockVideoMetrics(video2, { duration: 2, videoWidth: 1920, videoHeight: 1080, clientWidth: 400, clientHeight: 225 });
    await userEvent.click(screen.getByRole('button', { name: /标注审片/ }));
    dragOn(reopened.container.querySelector('.frame-annot-layer')!, [40, 20], [200, 120]);
    await userEvent.type(screen.getByRole('textbox', { name: '批注内容' }), '项目 A 的批注{Enter}');
    expect(screen.getByText('待发画面批注（1）')).toBeTruthy();

    reopened.rerender(<Preview {...makeProps(projectState('1920×1080', '30', '/tmp/proj-b'))} />);
    await vi.waitFor(() => expect(screen.queryByText(/待发画面批注/)).toBeNull());
  });
});
