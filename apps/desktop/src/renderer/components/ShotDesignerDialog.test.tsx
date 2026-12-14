// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { mockApi } from '../testing';
import type { ShotDesignCatalogResponse, ShotDesignRecommendResponse, StoryboardResponse } from '../types';
import { StoryboardTab } from './Storyboard';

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
  patterns: [
    {
      id: 'ui-command-palette',
      title: { zh: '命令面板弹出', en: 'Command Palette' },
      category: 'ui-product',
      summary: { zh: '快捷键唤起居中命令面板并逐条高亮选项', en: 'Centered command palette' },
      intents: ['ui', 'command', '命令'],
      supportedRatios: ['16:9', '9:16'],
      recommendedDurationSec: [3, 6],
      renderTech: 'dom-svg',
      defaultSubject: 'ui-focus',
    },
  ],
  fx: [
    {
      id: 'dolly-zoom-3d',
      title: { zh: '3D 希区柯克变焦', en: '3D Dolly Zoom' },
      summary: { zh: '前景主体稳住、背景纵深剧烈压缩拉伸', en: 'Vertigo dolly zoom' },
      intents: ['3d', 'dolly', '变焦'],
      defaultSubject: 'scene-3d',
      defaultCamera: 'dolly-zoom',
      defaultMood: 'cinematic-breath',
      defaultDensity: 'none',
      defaultTransition: 'match-cut',
      needsThree: true,
    },
  ],
  enums: {
    subjects: [
      { id: 'ui-focus', label: { zh: '界面实操聚焦', en: 'UI Focus' }, description: { zh: '界面放大', en: 'UI' } },
      { id: 'scene-3d', label: { zh: '3D 空间镜头', en: '3D Scene' }, description: { zh: '3D 立体', en: '3D' } },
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
      {
        id: 'crisp-explainer',
        label: { zh: '干脆讲解', en: 'Crisp Explainer' },
        description: { zh: '清晰利落', en: 'Crisp' },
      },
      { id: 'hypercut', label: { zh: '高能快切', en: 'Hypercut' }, description: { zh: '节奏紧凑', en: 'Fast' } },
    ],
    textDensities: [
      { id: 'none', label: { zh: '纯画面无字', en: 'Visual Only' }, description: { zh: '无字', en: 'None' } },
      { id: 'minimal', label: { zh: '极简关键词', en: 'Minimal' }, description: { zh: '少字', en: 'Minimal' } },
    ],
    transitionsIn: [
      { id: 'auto', label: { zh: '自动衔接', en: 'Auto' }, description: { zh: '自动', en: 'Auto' } },
      { id: 'match-cut', label: { zh: '匹配剪辑', en: 'Match Cut' }, description: { zh: '匹配', en: 'Match' } },
    ],
  },
};

const recommendFixture: ShotDesignRecommendResponse = {
  sceneId: 'scene-001',
  ratio: '16:9',
  narration: '用命令面板一键搜索功能',
  queryUsed: '命令面板',
  current: null,
  recommendations: [
    {
      id: 'ui-command-palette',
      kind: 'pattern',
      patternId: 'ui-command-palette',
      title: { zh: '命令面板弹出', en: 'Command Palette' },
      category: 'ui-product',
      summary: { zh: '快捷键唤起命令面板', en: 'Command palette' },
      score: 90,
      matchedTerms: ['命令'],
      rationale: { zh: '贴合本镜语义关键词（命令）', en: 'Matches command cue' },
      suggestedDesign: {
        sceneId: 'scene-001',
        patternId: 'ui-command-palette',
        subject: 'ui-focus',
        cameraMove: 'focus-zoom',
        pacingMood: 'crisp-explainer',
        textDensity: 'minimal',
      },
      asciiPreview: '┌──┐\n└──┘',
      cliCommand: 'onset shot design scene-001 --pattern ui-command-palette',
    },
  ],
  brainstorm: [
    {
      index: 1,
      label: { zh: '方向一：直观聚焦', en: 'Option 1' },
      angle: { zh: '局部放大', en: 'Zoom' },
      rationale: { zh: '直接展示界面', en: 'Show UI' },
      design: { sceneId: 'scene-001', patternId: 'ui-command-palette', subject: 'ui-focus', cameraMove: 'focus-zoom' },
      asciiPreview: '┌──┐',
      cliCommand: 'onset shot design scene-001',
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
      summary: '开场展示命令面板',
      style: watercolor,
      text: '用命令面板一键搜索功能',
      seconds: 4,
      created: true,
      rendered: false,
      shot_design: {
        sceneId: 'scene-001',
        patternId: 'ui-command-palette',
        cameraMove: 'focus-zoom',
        pacingMood: 'crisp-explainer',
      },
    },
  ],
};

describe('Visual Shot Designer Dialog in StoryboardTab', () => {
  it('renders saved shot design badges, lets user pick FX/blocks, preview 9:16, save, and hand off to director', async () => {
    const api = mockApi({
      '/api/storyboard': boardFixture,
      '/api/shot-design/catalog': catalogFixture,
      '/api/shot-design/recommend': recommendFixture,
      '/api/assets': { assets: [{ path: 'assets/demo-ui.png', size: 1200 }] },
      'PUT /api/shot-design/scene-001': (req: { body?: unknown }) => ({
        ok: true,
        design: typeof req.body === 'string' ? JSON.parse(req.body) : req.body,
        promptSection: 'mock prompt',
      }),
      'DELETE /api/shot-design/scene-001': { ok: true, removed: true },
    });

    const onQuick = vi.fn();
    render(<StoryboardTab version={1} busy="" onQuick={onQuick} onFile={vi.fn()} onScene={vi.fn()} />);

    // Badge on Storyboard SceneCard
    const badges = await screen.findByLabelText('镜头 scene-001 视觉设计');
    expect(badges.textContent).toContain('ui-command-palette');
    expect(badges.textContent).toContain('聚焦缩放');

    // Open Visual Shot Designer
    await userEvent.click(screen.getByRole('button', { name: '调整镜头设计' }));
    const dialog = await screen.findByRole('dialog', { name: /设计镜头 01/ });

    // Switch to 离线特效 tab and pick dolly-zoom-3d
    await userEvent.click(within(dialog).getByRole('tab', { name: /离线特效/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: /3D 希区柯克变焦/ }));

    // Toggle pacing mood & attach project reference asset & toggle 9:16 preview
    await userEvent.click(within(dialog).getByRole('radio', { name: /高能快切/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: /\+ demo-ui\.png/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: '9:16' }));
    expect(within(dialog).getByRole('img', { name: /9:16.*dolly-zoom.*hypercut/ })).toBeTruthy();

    // Save & hand off to director
    await userEvent.click(within(dialog).getByRole('button', { name: '保存并按此重渲本镜' }));

    const putCall = api.calls.find((c) => c.method === 'PUT' && c.path === '/api/shot-design/scene-001');
    expect(putCall).toBeTruthy();
    const sent = (typeof putCall!.body === 'string' ? JSON.parse(putCall!.body) : putCall!.body) as Record<
      string,
      unknown
    >;
    expect(sent.fxComponent).toBe('dolly-zoom-3d');
    expect(sent.pacingMood).toBe('hypercut');
    expect(sent.referenceAssets).toEqual(['assets/demo-ui.png']);
    expect(onQuick).toHaveBeenCalledWith(expect.stringContaining('dolly-zoom-3d'), [], false);

    // Reopen and reset to AI default
    await userEvent.click(screen.getByRole('button', { name: '调整镜头设计' }));
    const dialog2 = await screen.findByRole('dialog', { name: /设计镜头 01/ });
    await userEvent.click(within(dialog2).getByRole('button', { name: '恢复 AI 自动' }));
    expect(api.calls.some((c) => c.method === 'DELETE' && c.path === '/api/shot-design/scene-001')).toBe(true);
    expect(api.unmatched).toEqual([]);
  });

  it('does not overwrite user edits made while /api/shot-design/recommend is still loading', async () => {
    let resolveRec!: (value: ShotDesignRecommendResponse) => void;
    const delayedRec = new Promise<ShotDesignRecommendResponse>((resolve) => {
      resolveRec = resolve;
    });
    const noSavedBoard: StoryboardResponse = {
      ...boardFixture,
      scenes: [{ ...boardFixture.scenes[0]!, shot_design: undefined }],
    };

    const api = mockApi({
      '/api/storyboard': noSavedBoard,
      '/api/shot-design/catalog': catalogFixture,
      '/api/shot-design/recommend': () => delayedRec,
      '/api/assets': { assets: [] },
      'PUT /api/shot-design/scene-001': (req: { body?: unknown }) => ({
        ok: true,
        design: typeof req.body === 'string' ? JSON.parse(req.body) : req.body,
        promptSection: 'mock',
      }),
    });

    render(<StoryboardTab version={1} busy="" onQuick={vi.fn()} onFile={vi.fn()} onScene={vi.fn()} />);
    const openBtn = await screen.findByRole('button', { name: '设计镜头' });
    openBtn.focus();
    await userEvent.click(openBtn);
    const dialog = await screen.findByRole('dialog', { name: /设计镜头 01/ });
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Edit mood BEFORE delayed recommend resolves
    await userEvent.click(within(dialog).getByRole('radio', { name: /高能快切/ }));

    // Now resolve the delayed recommend response (which recommends crisp-explainer)
    resolveRec(recommendFixture);
    await screen.findByText('方向 1');

    // Save and verify the user's hypercut choice was NOT overwritten, and opener focus restores on close
    await userEvent.click(within(dialog).getByRole('button', { name: '保存镜头设计' }));
    expect(document.activeElement).toBe(openBtn);
    const putCall = api.calls.find((c) => c.method === 'PUT' && c.path === '/api/shot-design/scene-001');
    expect(putCall).toBeTruthy();
    const sent = (typeof putCall!.body === 'string' ? JSON.parse(putCall!.body) : putCall!.body) as Record<
      string,
      unknown
    >;
    expect(sent.pacingMood).toBe('hypercut');
  });
});
