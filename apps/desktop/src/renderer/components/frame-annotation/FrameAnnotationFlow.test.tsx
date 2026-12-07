// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockApi } from '../../testing';
import type { ProjectState, Scene } from '../../types';
import { Preview } from '../Preview';
import { idleActivity, sceneRow } from '../previewTesting';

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

function projectState(canvas = '1920×1080', fps = '30'): ProjectState {
  return {
    project: { id: 'p1', path: '/tmp/demo-project', name: 'Demo' },
    metadata: { canvas, fps },
    scenes: { total: 2, completed: 2, stale: 0 },
  };
}

beforeEach(() => {
  Element.prototype.setPointerCapture ??= function () {};
});

afterEach(() => {
  vi.restoreAllMocks();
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
    expect(onQuick).toHaveBeenCalledTimes(1);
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
      sceneId: 'scene-001',
      frame: 0,
      shape: 'box',
      bbox: [0.25, 0.2, 0.5, 0.6],
      pixelRect: { x: 480, y: 216, w: 960, h: 648 },
      note: '主标题右移居中',
    });
    expect(payload.annotations[1]).toMatchObject({
      sceneId: 'scene-001',
      frame: 10,
      shape: 'circle',
      bbox: [0.5, 0.4, 0.4, 0.4],
      note: '右下角图标裁切',
    });

    // Queue clears and standard select-layer is restored after send
    expect(screen.queryByText(/待发画面批注/)).toBeNull();
    expect(container.querySelector('.select-layer')).toBeTruthy();
  });

  it('maps full-film timestamps on FinalTab to sceneId and sends portrait 9:16 coordinates accurately', async () => {
    const scenes: Scene[] = [
      sceneRow('scene-001', { exists: true, duration_seconds: 2 }),
      sceneRow('scene-002', { exists: true, duration_seconds: 3 }),
    ];
    mockApi({ '/api/review': { available: false, issues: [] } });
    const onQuick = vi.fn();
    const { container } = render(
      <Preview
        tab="final"
        state={projectState('1080×1920', '30')}
        scenes={scenes}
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

    // Seek to 2.5s (inside scene-002, frame 75)
    fireEvent.change(screen.getByRole('slider', { name: '播放位置' }), { target: { value: '2.5' } });
    expect(screen.getByText(/帧 75 · 00:02\.50 · scene-002/)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: '圆框' }));
    const layer = container.querySelector('.frame-annot-layer')!;
    dragOn(layer, [287.5 + 45, 100], [287.5 + 180, 300]);
    await userEvent.type(screen.getByRole('textbox', { name: '批注内容' }), '底部字幕遮挡重点{Enter}');

    await userEvent.click(screen.getByRole('button', { name: '发送批注给导演' }));
    expect(onQuick).toHaveBeenCalledTimes(1);
    const [prompt] = onQuick.mock.calls[0] as [string];
    const parsed = JSON.parse(prompt.match(/```json\n([\s\S]+?)\n```/)![1]);
    expect(parsed.resolution).toBe('1080x1920');
    expect(parsed.annotations[0]).toEqual({
      index: 1,
      sceneId: 'scene-002',
      target: 'final.mp4',
      frame: 75,
      timeSec: 2.5,
      fps: 30,
      shape: 'circle',
      bbox: [0.2, 0.25, 0.6, 0.5],
      pixelRect: { x: 216, y: 480, w: 648, h: 960 },
      resolution: '1080x1920',
      note: '底部字幕遮挡重点',
    });
  });
});
