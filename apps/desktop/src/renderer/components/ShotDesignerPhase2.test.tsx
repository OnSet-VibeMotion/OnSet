// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockApi, reply } from '../testing';
import type { ShotDesignCatalogResponse, ShotDesignRecommendResponse, StoryboardResponse } from '../types';
import { StoryboardTab } from './Storyboard';
import { clampBoxResize } from './storyboard/blockout-helpers';

const TEST_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

beforeEach(() => {
  const fakeCtx = {
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    lineCap: 'round',
    lineJoin: 'round',
    strokeStyle: '#f59e0b',
    lineWidth: 4,
  } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCtx);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(TEST_PNG_DATA_URL);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const watercolor = { key: 'lemo-opuscar/watercolor', kind: 'default' as const, cn: '水彩笔刷', category_cn: '绘画' };

const catalogFixture: ShotDesignCatalogResponse = {
  totalPatterns: 67,
  totalFx: 10,
  categories: [
    {
      id: 'ui-product',
      title: { zh: 'UI 与产品交互', en: 'UI & Product' },
      description: { zh: '界面交互', en: 'UI' },
      count: 10,
    },
  ],
  patterns: [],
  fx: [],
  enums: {
    subjects: [
      { id: 'ui-focus', label: { zh: '界面实操聚焦', en: 'UI Focus' }, description: { zh: '界面放大', en: 'UI' } },
      {
        id: 'split-compare',
        label: { zh: '对比分栏', en: 'Split Compare' },
        description: { zh: '左右对比', en: 'Compare' },
      },
    ],
    cameraMoves: [
      {
        id: 'focus-zoom',
        label: { zh: '局部特写缩放', en: 'Focus Zoom' },
        description: { zh: '放大局部', en: 'Zoom' },
      },
      {
        id: 'dolly-zoom',
        label: { zh: '希区柯克变焦', en: 'Dolly Zoom' },
        description: { zh: '变焦冲击', en: 'Dolly' },
      },
    ],
    pacingMoods: [
      { id: 'crisp-explainer', label: { zh: '干脆讲解', en: 'Crisp' }, description: { zh: '利落', en: 'Crisp' } },
      {
        id: 'cinematic-breath',
        label: { zh: '电影呼吸', en: 'Cinematic' },
        description: { zh: '沉浸', en: 'Cinematic' },
      },
    ],
    textDensities: [
      { id: 'minimal', label: { zh: '极简关键词', en: 'Minimal' }, description: { zh: '少字', en: 'Minimal' } },
    ],
    transitionsIn: [{ id: 'auto', label: { zh: '自动衔接', en: 'Auto' }, description: { zh: '自动', en: 'Auto' } }],
  },
};

const recommendFixture: ShotDesignRecommendResponse = {
  sceneId: 'scene-001',
  ratio: '16:9',
  narration: '对比重构前后的查询延迟并聚焦关键指标',
  queryUsed: '对比 延迟',
  current: null,
  hasHtml: true,
  recommendations: [],
  brainstorm: [
    {
      index: 1,
      label: { zh: '方向一：直观聚焦 / 界面与指标直给', en: 'Option 1: Direct Visual & UI Focus' },
      angle: { zh: '少废话、局部特写放大', en: 'Immediate clarity with zoom' },
      rationale: { zh: '以 ui-command-palette 为骨架直接展示重点。', en: 'Anchors on ui-command-palette.' },
      design: {
        sceneId: 'scene-001',
        patternId: 'ui-command-palette',
        subject: 'ui-focus',
        cameraMove: 'focus-zoom',
        pacingMood: 'crisp-explainer',
        focusStart: { x: 0.06, y: 0.1, w: 0.88, h: 0.8 },
        focusEnd: { x: 0.16, y: 0.2, w: 0.48, h: 0.48 },
      },
      asciiPreview: '┌──┐',
      cliCommand: 'onset shot design scene-001 --pattern ui-command-palette',
    },
    {
      index: 2,
      label: { zh: '方向二：结构拆解 / 流程与对比图解', en: 'Option 2: Structural Diagram & Comparison' },
      angle: { zh: '左右反差稳重耐看', en: 'Clear side-by-side comparison' },
      rationale: { zh: '采用 ab-split-compare 清晰呈现前后对比。', en: 'Uses ab-split-compare for contrast.' },
      design: {
        sceneId: 'scene-001',
        patternId: 'ab-split-compare',
        subject: 'split-compare',
        cameraMove: 'static',
        pacingMood: 'crisp-explainer',
        layoutBlocks: [
          { id: 'left', role: 'hero', x: 0.08, y: 0.24, w: 0.4, h: 0.56, label: '优化前' },
          { id: 'right', role: 'callout', x: 0.52, y: 0.24, w: 0.4, h: 0.56, label: '优化后' },
        ],
      },
      asciiPreview: '┌──┐',
      cliCommand: 'onset shot design scene-001 --pattern ab-split-compare',
    },
    {
      index: 3,
      label: { zh: '方向三：电影感特效隐喻 / 高记忆点视觉', en: 'Option 3: High-Impact Cinematic FX' },
      angle: { zh: '离线特效制造视觉高潮', en: 'Offline showcase-fx punch' },
      rationale: { zh: '选用 dolly-zoom-3d 制造强烈空间纵深。', en: 'Pairs dolly-zoom-3d for impact.' },
      design: {
        sceneId: 'scene-001',
        fxComponent: 'dolly-zoom-3d',
        subject: 'scene-3d',
        cameraMove: 'dolly-zoom',
        pacingMood: 'cinematic-breath',
      },
      asciiPreview: '┌──┐',
      cliCommand: 'onset shot design scene-001 --fx dolly-zoom-3d',
    },
  ],
};

const boardFixture: StoryboardResponse = {
  gate: null,
  plan_path: 'production/scene-plan.json',
  installed_styles: [watercolor.key],
  scenes: [
    {
      id: 'scene-001',
      dir: 'scenes/scene-001',
      summary: '性能对比镜头',
      style: watercolor,
      text: '对比重构前后的查询延迟并聚焦关键指标',
      seconds: 4,
      created: true,
      has_html: true,
      rendered: false,
    },
  ],
};

describe('Visual Shot Designer Phase 2: Blockout Canvas, Focus Boxes, Brainstorm Compare & --preview', () => {
  it('supports BlockoutCanvas presets, add/drag blocks, focusStart->focusEnd toggle, brush undo/clear & sketch upload on Save', async () => {
    const api = mockApi({
      '/api/storyboard': boardFixture,
      '/api/shot-design/catalog': catalogFixture,
      '/api/shot-design/recommend': recommendFixture,
      '/api/assets': { assets: [] },
      'POST /api/shot-design/scene-001/sketch': {
        ok: true,
        sceneId: 'scene-001',
        sketchPath: 'production/shot-sketches/scene-001.png',
        url: '/api/shot-design/scene-001/sketch?v=1',
        design: { sceneId: 'scene-001', sketchPath: 'production/shot-sketches/scene-001.png' },
      },
      'PUT /api/shot-design/scene-001': (req: { body?: unknown }) => ({
        ok: true,
        design: typeof req.body === 'string' ? JSON.parse(req.body) : req.body,
        promptSection: 'mock',
      }),
    });

    render(<StoryboardTab version={1} busy="" onQuick={vi.fn()} onFile={vi.fn()} onScene={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: '设计镜头' }));
    const dialog = await screen.findByRole('dialog', { name: /设计镜头 01/ });

    // Switch to Blockout Canvas tab
    await userEvent.click(within(dialog).getByRole('tab', { name: /空间草图画布/ }));

    // Apply preset 「双栏对比」 & add a 「图表」 block
    await userEvent.click(within(dialog).getByRole('button', { name: '双栏对比' }));
    await userEvent.click(within(dialog).getByRole('button', { name: '+ 图表' }));
    expect(within(dialog).getByText(/添加块 \(5\/12\)/)).toBeTruthy();

    // Edit newly added block label inline
    const labelInput = within(dialog).getByLabelText('当前块短标签');
    await userEvent.clear(labelInput);
    await userEvent.type(labelInput, '延迟折线');

    // Drag the hero block to verify coordinate mutation
    const stage = within(dialog).getByTestId('blockout-stage');
    const heroBlock = stage.querySelector('[data-block-id="hero-1"]') as HTMLElement;
    expect(heroBlock).toBeTruthy();
    fireEvent.pointerDown(heroBlock, { clientX: 50, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(stage, { clientX: 114, clientY: 86, pointerId: 1 });
    fireEvent.pointerUp(stage, { clientX: 114, clientY: 86, pointerId: 1 });

    // Toggle Start -> End focus boxes on
    await userEvent.click(within(dialog).getByRole('button', { name: '启用开场→落幅聚焦框' }));
    expect(within(dialog).getByTestId('focus-start-box')).toBeTruthy();
    expect(within(dialog).getByTestId('focus-end-box')).toBeTruthy();

    // Enable sketch brush, draw 2 strokes, undo 1 stroke (1 remaining), then save
    await userEvent.click(within(dialog).getByRole('button', { name: /手绘草图笔/ }));
    const canvas = within(dialog).getByTestId('sketch-canvas');
    fireEvent.pointerDown(canvas, { clientX: 40, clientY: 40, pointerId: 2 });
    fireEvent.pointerMove(canvas, { clientX: 90, clientY: 80, pointerId: 2 });
    fireEvent.pointerUp(canvas, { clientX: 90, clientY: 80, pointerId: 2 });
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 60, pointerId: 3 });
    fireEvent.pointerUp(canvas, { clientX: 100, clientY: 60, pointerId: 3 });
    expect(within(dialog).getByText(/已绘制 2 笔/)).toBeTruthy();

    await userEvent.click(within(dialog).getByRole('button', { name: '撤销笔迹' }));
    expect(within(dialog).getByText(/已绘制 1 笔/)).toBeTruthy();

    await userEvent.click(within(dialog).getByRole('button', { name: '保存镜头设计' }));

    const sketchCall = api.calls.find((c) => c.method === 'POST' && c.path === '/api/shot-design/scene-001/sketch');
    expect(sketchCall).toBeTruthy();
    const putCall = api.calls.find((c) => c.method === 'PUT' && c.path === '/api/shot-design/scene-001');
    expect(putCall).toBeTruthy();
    const saved = (typeof putCall!.body === 'string' ? JSON.parse(putCall!.body) : putCall!.body) as {
      sketchPath?: string;
      focusStart?: { x: number };
      focusEnd?: { x: number };
      layoutBlocks?: { id: string; label?: string; x: number }[];
    };
    expect(saved.sketchPath).toBe('production/shot-sketches/scene-001.png');
    expect(saved.focusStart).toBeTruthy();
    expect(saved.focusEnd).toBeTruthy();
    expect(saved.layoutBlocks?.some((b) => b.label === '延迟折线')).toBe(true);
    expect(saved.layoutBlocks?.find((b) => b.id === 'hero-1')?.x).toBeGreaterThan(0.06);
  });

  it('renders 3-Pick-1 BrainstormCompare side-by-side and adopts Option 2 into saved ShotDesign', async () => {
    const api = mockApi({
      '/api/storyboard': boardFixture,
      '/api/shot-design/catalog': catalogFixture,
      '/api/shot-design/recommend': recommendFixture,
      '/api/assets': { assets: [] },
      'PUT /api/shot-design/scene-001': (req: { body?: unknown }) => ({
        ok: true,
        design: typeof req.body === 'string' ? JSON.parse(req.body) : req.body,
        promptSection: 'mock',
      }),
    });

    render(<StoryboardTab version={1} busy="" onQuick={vi.fn()} onFile={vi.fn()} onScene={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: '设计镜头' }));
    const dialog = await screen.findByRole('dialog', { name: /设计镜头 01/ });

    // Switch to Brainstorm tab and verify all 3 options render
    await userEvent.click(within(dialog).getByRole('tab', { name: /3 选 1 脑洞提案/ }));
    expect(await within(dialog).findByText(/方向一：直观聚焦/)).toBeTruthy();
    expect(within(dialog).getByText(/方向二：结构拆解/)).toBeTruthy();
    expect(within(dialog).getByText(/方向三：电影感特效隐喻/)).toBeTruthy();

    // Adopt Option 2
    const opt2Card = dialog.querySelector('[data-brainstorm-option="2"]') as HTMLElement;
    await userEvent.click(within(opt2Card).getByRole('button', { name: '采用此方案' }));
    expect(within(opt2Card).getByRole('button', { name: '✓ 已采用此方案' })).toBeTruthy();

    // Save and confirm Option 2 fields were persisted
    await userEvent.click(within(dialog).getByRole('button', { name: '保存镜头设计' }));
    const putCall = api.calls.find((c) => c.method === 'PUT' && c.path === '/api/shot-design/scene-001');
    const saved = (typeof putCall!.body === 'string' ? JSON.parse(putCall!.body) : putCall!.body) as {
      patternId?: string;
      subject?: string;
      layoutBlocks?: unknown[];
    };
    expect(saved.patternId).toBe('ab-split-compare');
    expect(saved.subject).toBe('split-compare');
    expect(saved.layoutBlocks).toHaveLength(2);
  });

  it('triggers isolated --preview half-res render from SceneCard quick action and plays returned video', async () => {
    const api = mockApi({
      '/api/storyboard': boardFixture,
      '/api/shot-design/catalog': catalogFixture,
      '/api/shot-design/recommend': recommendFixture,
      '/api/assets': { assets: [] },
      'POST /api/shot-design/scene-001/preview-render': {
        ok: true,
        sceneId: 'scene-001',
        previewPath: 'scenes/scene-001/.onset/preview/scene-001.preview.mp4',
        url: '/api/raw?path=scenes%2Fscene-001%2F.onset%2Fpreview%2Fscene-001.preview.mp4&v=1',
        width: 960,
        height: 540,
        durationSec: 4,
        elapsedMs: 1400,
      },
    });

    render(<StoryboardTab version={1} busy="" onQuick={vi.fn()} onFile={vi.fn()} onScene={vi.fn()} />);

    // Quick 「半清试渲」 button appears on SceneCard when has_html is true
    await userEvent.click(await screen.findByRole('button', { name: '半清试渲' }));
    const dialog = await screen.findByRole('dialog', { name: /设计镜头 01/ });

    // Dialog opens directly in half-res preview mode; click 「半清快渲试看」
    await userEvent.click(within(dialog).getByRole('button', { name: '半清快渲试看' }));

    expect(api.calls.some((c) => c.method === 'POST' && c.path === '/api/shot-design/scene-001/preview-render')).toBe(
      true,
    );
    expect(await within(dialog).findByText(/960×540/)).toBeTruthy();
    const video = dialog.querySelector('video.sd-render-preview-video') as HTMLVideoElement;
    expect(video).toBeTruthy();
    expect(video.getAttribute('src')).toContain('scene-001.preview.mp4');
  });

  it('clears saved sketch via DELETE on Save and displays 409 missing-HTML guidance gracefully', async () => {
    const boardWithSketch: StoryboardResponse = {
      ...boardFixture,
      scenes: [
        {
          ...boardFixture.scenes[0]!,
          has_html: false,
          shot_design: {
            sceneId: 'scene-001',
            sketchPath: 'production/shot-sketches/scene-001.png',
            cameraMove: 'push-in',
          },
        },
      ],
    };
    const recWithSketch: ShotDesignRecommendResponse = {
      ...recommendFixture,
      hasHtml: false,
      current: boardWithSketch.scenes[0]!.shot_design!,
      sketchUrl: '/api/shot-design/scene-001/sketch?v=1',
    };

    const api = mockApi({
      '/api/storyboard': boardWithSketch,
      '/api/shot-design/catalog': catalogFixture,
      '/api/shot-design/recommend': recWithSketch,
      '/api/assets': { assets: [] },
      'POST /api/shot-design/scene-001/preview-render': () =>
        reply(409, { code: 'scene_html_missing', message: '请先生成该镜头画面，再执行半清试渲' }),
      'DELETE /api/shot-design/scene-001/sketch': { ok: true, removed: true },
      'PUT /api/shot-design/scene-001': (req: { body?: unknown }) => ({
        ok: true,
        design: typeof req.body === 'string' ? JSON.parse(req.body) : req.body,
        promptSection: 'mock',
      }),
    });

    render(<StoryboardTab version={1} busy="" onQuick={vi.fn()} onFile={vi.fn()} onScene={vi.fn()} />);
    expect(await screen.findByText('手绘草图')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: '调整镜头设计' }));
    const dialog = await screen.findByRole('dialog', { name: /设计镜头 01/ });

    // Switch preview pane to half-res mode and trigger 409
    await userEvent.click(within(dialog).getByRole('tab', { name: /半清实拍试渲/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: '半清快渲试看' }));
    expect(await within(dialog).findByText(/请先生成该镜头画面，再执行半清试渲/)).toBeTruthy();

    // Switch to Blockout Canvas, clear existing sketch, and Save
    await userEvent.click(within(dialog).getByRole('tab', { name: /空间草图画布/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: '清空草图' }));
    await userEvent.click(within(dialog).getByRole('button', { name: '保存镜头设计' }));

    expect(api.calls.some((c) => c.method === 'DELETE' && c.path === '/api/shot-design/scene-001/sketch')).toBe(true);
    const putCall = api.calls.find((c) => c.method === 'PUT' && c.path === '/api/shot-design/scene-001');
    const saved = (typeof putCall!.body === 'string' ? JSON.parse(putCall!.body) : putCall!.body) as {
      sketchPath?: string;
    };
    expect(saved.sketchPath).toBeUndefined();
  });

  it('clamps resize within canvas bounds near edges and preserves uploaded sketchPath on PUT retry', async () => {
    const clamped = clampBoxResize({ x: 0.97, y: 0.96, w: 0.03, h: 0.04 }, 0.2, 0.2, true);
    expect(clamped.x + clamped.w).toBeLessThanOrEqual(1);
    expect(clamped.y + clamped.h).toBeLessThanOrEqual(1);

    let putAttempts = 0;
    const api = mockApi({
      '/api/storyboard': boardFixture,
      '/api/shot-design/catalog': catalogFixture,
      '/api/shot-design/recommend': recommendFixture,
      '/api/assets': { assets: [] },
      'POST /api/shot-design/scene-001/sketch': {
        ok: true,
        sceneId: 'scene-001',
        sketchPath: 'production/shot-sketches/scene-001.png',
        url: '/api/shot-design/scene-001/sketch?v=2',
        design: { sceneId: 'scene-001', sketchPath: 'production/shot-sketches/scene-001.png' },
      },
      'PUT /api/shot-design/scene-001': (req: { body?: unknown }) => {
        putAttempts++;
        if (putAttempts === 1) return reply(409, { message: '项目正忙，请重试' });
        return {
          ok: true,
          design: typeof req.body === 'string' ? JSON.parse(req.body) : req.body,
          promptSection: 'ok',
        };
      },
    });

    render(<StoryboardTab version={1} busy="" onQuick={vi.fn()} onFile={vi.fn()} onScene={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: '设计镜头' }));
    const dialog = await screen.findByRole('dialog', { name: /设计镜头 01/ });

    await userEvent.click(within(dialog).getByRole('tab', { name: /空间草图画布/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: /手绘草图笔/ }));
    const canvas = within(dialog).getByTestId('sketch-canvas');
    fireEvent.pointerDown(canvas, { clientX: 20, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 60, clientY: 60, pointerId: 1 });

    // First Save uploads sketch, fails PUT with 409
    await userEvent.click(within(dialog).getByRole('button', { name: '保存镜头设计' }));
    expect(await within(dialog).findByText(/项目正忙，请重试/)).toBeTruthy();

    // Retry Save succeeds and STILL sends uploaded sketchPath without re-uploading sketch
    await userEvent.click(within(dialog).getByRole('button', { name: '保存镜头设计' }));
    expect(api.count('POST /api/shot-design/scene-001/sketch')).toBe(1);
    const secondPut = api.calls.filter((c) => c.method === 'PUT' && c.path === '/api/shot-design/scene-001')[1];
    expect(secondPut).toBeTruthy();
    const sent = (typeof secondPut!.body === 'string' ? JSON.parse(secondPut!.body) : secondPut!.body) as {
      sketchPath?: string;
    };
    expect(sent.sketchPath).toBe('production/shot-sketches/scene-001.png');
  });
});
