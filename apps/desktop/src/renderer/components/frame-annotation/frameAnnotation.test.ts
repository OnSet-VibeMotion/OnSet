import { describe, expect, it } from 'vitest';
import {
  annotationsForFrame,
  buildAnnotationPayload,
  buildSceneTimelineSpans,
  computeFrameIndex,
  computeVideoContentRect,
  type FrameAnnotationItem,
  formatAnnotationsForAgent,
  frameAnnotationReducer,
  initialAnnotationState,
  normalizedBBoxToContentPixels,
  normalizedBBoxToVideoPixels,
  parseCanvasResolution,
  parseProjectFps,
  pointerRectToNormalizedBBox,
  resolveSceneAtTime,
  toSceneSpans,
} from './index';

describe('frameAnnotationMath', () => {
  it('computes content rect accurately for exact fit, letterboxed 16:9, and pillarboxed 9:16', () => {
    // Exact 16:9 fit
    expect(computeVideoContentRect(640, 360, 1920, 1080)).toEqual({
      x: 0,
      y: 0,
      width: 640,
      height: 360,
    });

    // 16:9 landscape video inside a square 400x400 container -> top & bottom letterbox bars
    const letterboxed = computeVideoContentRect(400, 400, 1920, 1080);
    expect(letterboxed).toEqual({
      x: 0,
      y: 87.5,
      width: 400,
      height: 225,
    });

    // 9:16 portrait video inside a wide 800x400 container -> left & right pillarbox bars
    const pillarboxed = computeVideoContentRect(800, 400, 1080, 1920);
    expect(pillarboxed).toEqual({
      x: 287.5,
      y: 0,
      width: 225,
      height: 400,
    });

    // Invalid dimensions return null
    expect(computeVideoContentRect(0, 400, 1920, 1080)).toBeNull();
    expect(computeVideoContentRect(400, 400, 0, 1080)).toBeNull();
    expect(computeVideoContentRect(Number.NaN, 400, 1920, 1080)).toBeNull();
  });

  it('maps pointer drags to normalized [0..1] bbox while ignoring letterbox and pillarbox bars', () => {
    // 16:9 video in 400x400 container: content is x=[0..400], y=[87.5..312.5] (h=225)
    const lb = computeVideoContentRect(400, 400, 1920, 1080)!;
    const bbox = pointerRectToNormalizedBBox({ x0: 100, y0: 87.5 + 45, x1: 300, y1: 87.5 + 180 }, lb);
    expect(bbox).toEqual([0.25, 0.2, 0.5, 0.6]);

    // Reverse drag (bottom-right to top-left) produces identical normalized bbox
    const reversed = pointerRectToNormalizedBBox({ x0: 300, y0: 87.5 + 180, x1: 100, y1: 87.5 + 45 }, lb);
    expect(reversed).toEqual([0.25, 0.2, 0.5, 0.6]);

    // Drag wholly inside top letterbox bar (y=10..70) is rejected
    expect(pointerRectToNormalizedBBox({ x0: 20, y0: 10, x1: 200, y1: 70 }, lb)).toBeNull();

    // Drag crossing from top letterbox into frame clamps cleanly to y=0
    const clamped = pointerRectToNormalizedBBox({ x0: -20, y0: 20, x1: 200, y1: 87.5 + 112.5 }, lb);
    expect(clamped).toEqual([0, 0, 0.5, 0.5]);

    // 9:16 video in 800x400 container: content is x=[287.5..512.5] (w=225), y=[0..400]
    const pb = computeVideoContentRect(800, 400, 1080, 1920)!;
    const portraitBox = pointerRectToNormalizedBBox({ x0: 287.5 + 45, y0: 100, x1: 287.5 + 180, y1: 300 }, pb);
    expect(portraitBox).toEqual([0.2, 0.25, 0.6, 0.5]);

    // Drag wholly inside left pillarbox bar is rejected
    expect(pointerRectToNormalizedBBox({ x0: 10, y0: 40, x1: 250, y1: 200 }, pb)).toBeNull();

    // Tiny accidental click/drag below minNormSize is rejected
    expect(pointerRectToNormalizedBBox({ x0: 100, y0: 150, x1: 101, y1: 151 }, lb)).toBeNull();
  });

  it('projects normalized bbox back to container pixels and project video resolution pixels', () => {
    const lb = computeVideoContentRect(400, 400, 1920, 1080)!;
    const contentPx = normalizedBBoxToContentPixels([0.25, 0.2, 0.5, 0.6], lb);
    expect(contentPx).toEqual({
      left: 100,
      top: 87.5 + 45,
      width: 200,
      height: 135,
    });

    expect(normalizedBBoxToVideoPixels([0.25, 0.2, 0.5, 0.6], { width: 1920, height: 1080 })).toEqual({
      x: 480,
      y: 216,
      w: 960,
      h: 648,
    });

    expect(normalizedBBoxToVideoPixels([0.1, 0.25, 0.8, 0.5], { width: 1080, height: 1920 })).toEqual({
      x: 108,
      y: 480,
      w: 864,
      h: 960,
    });
  });

  it('computes frame indices, parses canvas/fps metadata, and maps full-film timestamps to scenes', () => {
    expect(computeFrameIndex(0, 30)).toBe(0);
    expect(computeFrameIndex(1.5, 30)).toBe(45);
    expect(computeFrameIndex(2.5, 24)).toBe(60);
    expect(computeFrameIndex(-1, 30)).toBe(0);

    expect(parseCanvasResolution('1920×1080')).toEqual({ width: 1920, height: 1080 });
    expect(parseCanvasResolution('1080x1920')).toEqual({ width: 1080, height: 1920 });
    expect(parseCanvasResolution('invalid', { width: 1280, height: 720 })).toEqual({ width: 1280, height: 720 });
    expect(parseCanvasResolution(undefined)).toEqual({ width: 1920, height: 1080 });

    expect(parseProjectFps('24')).toBe(24);
    expect(parseProjectFps('60')).toBe(60);
    expect(parseProjectFps('0', 30)).toBe(30);
    expect(parseProjectFps(undefined, 30)).toBe(30);

    const spans = buildSceneTimelineSpans([
      { id: 'scene-001', duration_seconds: 2.0 },
      { id: 'scene-002', duration_seconds: 3.5 },
      { id: 'scene-003', duration_seconds: 4.0 },
    ]);
    expect(spans).toEqual([
      { id: 'scene-001', startSec: 0, endSec: 2 },
      { id: 'scene-002', startSec: 2, endSec: 5.5 },
      { id: 'scene-003', startSec: 5.5, endSec: 9.5 },
    ]);
    expect(resolveSceneAtTime(0.5, spans)).toEqual({ sceneId: 'scene-001', localTimeSec: 0.5 });
    expect(resolveSceneAtTime(2.0, spans)).toEqual({ sceneId: 'scene-002', localTimeSec: 0 });
    expect(resolveSceneAtTime(9.5, spans)).toEqual({ sceneId: 'scene-003', localTimeSec: 4 });
    expect(resolveSceneAtTime(12.0, spans)).toBeNull();

    // Directory basename order overrides id order (matching schedule.sceneDirs concat order)
    const dirOrdered = buildSceneTimelineSpans([
      { id: 'scene-001', directory: '/proj/scenes/b', duration_seconds: 3.0 },
      { id: 'scene-002', directory: '/proj/scenes/a', duration_seconds: 2.0 },
    ]);
    expect(dirOrdered).toEqual([
      { id: 'scene-002', startSec: 0, endSec: 2 },
      { id: 'scene-001', startSec: 2, endSec: 5 },
    ]);

    // Backend timeline_spans takes precedence over fallback scenes
    const fromBackend = toSceneSpans(
      [
        { id: 'scene-002', start_seconds: 0, end_seconds: 2.5 },
        { id: 'scene-001', start_seconds: 2.5, end_seconds: 5.5 },
      ],
      [{ id: 'scene-001', duration_seconds: 3.0 }],
    );
    expect(fromBackend).toEqual([
      { id: 'scene-002', startSec: 0, endSec: 2.5 },
      { id: 'scene-001', startSec: 2.5, endSec: 5.5 },
    ]);
  });
});

describe('frameAnnotationState', () => {
  const sampleItem = (over: Partial<FrameAnnotationItem> = {}): FrameAnnotationItem => ({
    id: 'a1',
    sceneId: 'scene-001',
    frame: 45,
    timeSec: 1.5,
    fps: 30,
    shape: 'box',
    bbox: [0.125, 0.25, 0.3, 0.2],
    resolution: { width: 1920, height: 1080 },
    note: '主标题偏左',
    ...over,
  });

  it('manages multi-frame annotation queue via reducer (add, edit, select, remove, clear, reset)', () => {
    let state = initialAnnotationState();
    expect(state.active).toBe(false);
    expect(state.shape).toBe('box');

    state = frameAnnotationReducer(state, { type: 'toggle_mode' });
    expect(state.active).toBe(true);

    state = frameAnnotationReducer(state, { type: 'set_shape', shape: 'circle' });
    expect(state.shape).toBe('circle');

    // Blank notes are ignored
    state = frameAnnotationReducer(state, { type: 'add_item', item: sampleItem({ id: 'empty', note: '   ' }) });
    expect(state.items).toHaveLength(0);

    state = frameAnnotationReducer(state, {
      type: 'add_item',
      item: sampleItem({ id: 'a1', frame: 45, note: '  主标题偏左  ' }),
    });
    state = frameAnnotationReducer(state, {
      type: 'add_item',
      item: sampleItem({ id: 'a2', frame: 45, shape: 'circle', note: '副标题对比度不足' }),
    });
    state = frameAnnotationReducer(state, {
      type: 'add_item',
      item: sampleItem({ id: 'a3', sceneId: 'scene-002', frame: 90, timeSec: 3.0, note: '图表标签重叠' }),
    });
    expect(state.items).toHaveLength(3);
    expect(state.items[0].note).toBe('主标题偏左');
    expect(state.selectedId).toBe('a3');

    // Filter visible annotations per frame preserves 1-based global indices
    const frame45 = annotationsForFrame(state.items, 45, { sceneId: 'scene-001' });
    expect(frame45.map((x) => [x.number, x.item.id])).toEqual([
      [1, 'a1'],
      [2, 'a2'],
    ]);
    const scene2Frame90 = annotationsForFrame(state.items, 90, { sceneId: 'scene-002' });
    expect(scene2Frame90.map((x) => [x.number, x.item.id])).toEqual([[3, 'a3']]);

    // Update note inline
    state = frameAnnotationReducer(state, { type: 'update_note', id: 'a1', note: '主标题向右移 24px' });
    expect(state.items[0].note).toBe('主标题向右移 24px');

    // Remove selected item clears selection
    state = frameAnnotationReducer(state, { type: 'remove_item', id: 'a3' });
    expect(state.items).toHaveLength(2);
    expect(state.selectedId).toBeNull();

    // Clear all empties queue
    state = frameAnnotationReducer(state, { type: 'clear_all' });
    expect(state.items).toEqual([]);
    expect(state.active).toBe(true);

    // Reset restores defaults
    state = frameAnnotationReducer(state, { type: 'reset' });
    expect(state).toEqual(initialAnnotationState());
  });

  it('serializes annotations into human-readable summary + machine-parseable JSON with scene/repair cue', () => {
    expect(formatAnnotationsForAgent([])).toBe('');

    const items: FrameAnnotationItem[] = [
      sampleItem({
        id: 'a1',
        sceneId: 'scene-001',
        frame: 45,
        timeSec: 1.5,
        shape: 'box',
        bbox: [0.125, 0.25, 0.3, 0.2],
        resolution: { width: 1920, height: 1080 },
        note: '标题与图标间距太窄',
      }),
      sampleItem({
        id: 'a2',
        sceneId: 'scene-002',
        target: 'final.mp4',
        frame: 120,
        timeSec: 4.0,
        sceneFrame: 30,
        sceneTimeSec: 1.0,
        shape: 'circle',
        bbox: [0.5, 0.6, 0.25, 0.15],
        resolution: { width: 1920, height: 1080 },
        note: '底部数字被字幕遮住',
      }),
      sampleItem({
        id: 'a3',
        sceneId: undefined,
        target: 'final.mp4',
        frame: 300,
        timeSec: 10.0,
        shape: 'box',
        bbox: [0.1, 0.1, 0.2, 0.2],
        resolution: { width: 1920, height: 1080 },
        note: '片尾黑场过长',
      }),
    ];

    const payload = buildAnnotationPayload(items, { resolution: { width: 1920, height: 1080 }, fps: 30 });
    expect(payload.schema).toBe('onset.frame_annotations.v1');
    expect(payload.count).toBe(3);
    expect(payload.annotations[0]).toEqual({
      index: 1,
      coordinateSystem: 'scene',
      sceneId: 'scene-001',
      frame: 45,
      timeSec: 1.5,
      sceneFrame: 45,
      sceneTimeSec: 1.5,
      fps: 30,
      shape: 'box',
      bbox: [0.125, 0.25, 0.3, 0.2],
      pixelRect: { x: 240, y: 270, w: 576, h: 216 },
      resolution: '1920x1080',
      note: '标题与图标间距太窄',
    });
    expect(payload.annotations[1]).toMatchObject({
      index: 2,
      coordinateSystem: 'film',
      sceneId: 'scene-002',
      target: 'final.mp4',
      frame: 120,
      timeSec: 4,
      filmFrame: 120,
      filmTimeSec: 4,
      sceneFrame: 30,
      sceneTimeSec: 1,
      shape: 'circle',
      pixelRect: { x: 960, y: 648, w: 480, h: 162 },
    });
    expect(payload.annotations[2]).not.toHaveProperty('sceneId');
    expect(payload.annotations[2]).not.toHaveProperty('sceneFrame');
    expect(payload.annotations[2]).toMatchObject({
      index: 3,
      coordinateSystem: 'film',
      target: 'final.mp4',
      filmFrame: 300,
      filmTimeSec: 10,
    });

    const formatted = formatAnnotationsForAgent(items, { resolution: { width: 1920, height: 1080 }, fps: 30 });
    expect(formatted).toContain('scene/repair');
    expect(formatted).toContain('镜头 scene-001 | 镜头内帧 45 @ 1.50s');
    expect(formatted).toContain('final.mp4 全片帧 120 @ 4.00s → 镜头 scene-002 镜头内帧 30 @ 1.00s');
    expect(formatted).toContain('sceneFrame');
    expect(formatted).toContain('bbox=[0.1250, 0.2500, 0.3000, 0.2000]');
    expect(formatted).toContain('1920×1080 像素: x=240, y=270, w=576, h=216');
    expect(formatted).toContain('标题与图标间距太窄');
    expect(formatted).toContain('底部数字被字幕遮住');
    expect(formatted).toContain('片尾黑场过长');

    // Verify fenced JSON block is strictly parseable
    const jsonMatch = formatted.match(/```json\n([\s\S]+?)\n```/);
    expect(jsonMatch).not.toBeNull();
    const parsed = JSON.parse(jsonMatch![1]);
    expect(parsed).toEqual(payload);
  });
});
