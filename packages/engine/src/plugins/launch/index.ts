/**
 * 内置插件「产品发布」（launch）：15–30 秒产品发布与品牌宣传片（Product Hypercut）创作赛道。
 *
 * 登记内容：
 * - 流程 `launch`：路线（盘点 → 品牌与事实审计/品牌简报审核 → 整片风格 → 五幕快切分镜/分镜审核 → 共享后半程 + 发布）；
 * - 站 `launch-brief`（节点 `brief` 与关卡 `gate-brief`）、`launch-plan`（可选短口播 + 五幕快切分镜 + 关卡 `gate-launch-storyboard`）与段落站 `launch-common`；
 * - 操作 `launch_init` / `launch_status` / `launch_brief_*` / `launch_storyboard_*` / `launch_cues`（不进 CompactCoreOps，+0 B 顶层 MCP 增量）；
 * - 首页/新建预设 `launch`（16:9 横屏产品发布）与 `launch-vertical`（9:16 竖屏产品发布）；
 * - 在用判断（项目根存在 launch.yaml）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { planRules, tailStations } from '../../flow/builtin';
import * as launch from '../../launch';
import type { BuiltinPlugin, JudgeContext } from '../../plugin/types';
import { registerLaunchInitAndBriefOps } from './ops_init';
import { registerLaunchOneTakeOps } from './ops_onetake';
import { registerLaunchPlanOps } from './ops_plan';

/** 产品发布流程 ID（与 launch.LaunchFlow 相同）。 */
export const LaunchFlow = 'launch';

const BriefStation = 'launch-brief';
const PlanStation = 'launch-plan';
const CommonStation = 'launch-common';

/** 产品发布流程的制作提示词段落顺序。 */
export const launchPrompt: readonly string[] = [
  `${CommonStation}/head`,
  'host/work',
  'host/scene-ownership',
  'host/renderer',
  'intake/stage',
  `${CommonStation}/visual`,
  'style/film-style',
  'style/film-style-using',
  'style/film-style-mix',
  `${BriefStation}/stage`,
  `${CommonStation}/treatment`,
  `${PlanStation}/stage`,
  `${PlanStation}/ui-demo`,
  'plan/budget',
  `${CommonStation}/render`,
  `${PlanStation}/storyboard-gate`,
  `${CommonStation}/run`,
  'visual-qc/stage',
  'assemble/stage',
  `${CommonStation}/sound`,
  `${CommonStation}/review`,
  'host/deliverables',
  `${CommonStation}/deliverables-tail`,
  'wrapup/stage',
];

function mtime(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

const f = (c: JudgeContext, rel: string) => mtime(path.join(c.root, rel));

export const launchPlugin: BuiltinPlugin = {
  id: 'launch',
  apply(ctx) {
    ctx.station({
      id: BriefStation,
      name: '品牌事实核查与素材审计',
      nodes: [
        {
          id: 'brief',
          label: '品牌与事实审计',
          step: 'script',
          file: launch.LaunchBriefFile,
          produces: [{ prefix: `${launch.LaunchDir}/` }, { path: launch.LaunchConfigFile }],
        },
        {
          id: 'gate-brief',
          label: '品牌简报审核',
          step: 'script',
          gate: true,
          file: launch.LaunchBriefFile,
          gateFiles: [launch.LaunchBriefFile],
        },
      ],
      flows: [],
      after: '',
      sections: [
        {
          id: 'stage',
          file: 'sections/brief-stage.md',
          stage: 'launch-brief',
          title: '品牌事实核查与素材审计',
        },
      ],
      judges: {
        brief: {
          output: (c) => {
            const at = f(c, launch.LaunchBriefFile);
            if (!at) return 0;
            const res = launch.readLaunchBrief(c.root);
            return res.result.ok ? at : 0;
          },
          detail: (c) => {
            const res = launch.readLaunchBrief(c.root);
            if (!res.brief) return undefined;
            const mode = res.brief.audio_mode === 'voiceover' ? '短口播' : '纯音乐+音效';
            return `《${res.brief.product_name}》· ${res.brief.duration_seconds}s · ${mode} · ${res.brief.assets.length} 素材`;
          },
          guide: {
            ai: 'AI 在核实品牌资产（官方 Logo、色板、离线字体、真实产品截图与可追溯卖点）并编写 launch-brief.json。',
            user: '提供官网链接、BrandKit 或真实产品截图，先锁定品牌事实再开始分镜。',
            actions: [
              { kind: 'draft', label: '提供产品素材', text: '产品官网与真实截图如下，帮我做一条 24 秒发布宣传片：' },
            ],
          },
        },
        'gate-brief': {
          guide: {
            user: '品牌与产品事实简报（launch-brief.json）已整理好，核对配色、真实素材、卖点与 CTA 后继续分镜。',
            actions: [
              { kind: 'gate', label: '品牌简报没问题，继续', gate: 'gate-brief' },
              { kind: 'draft', label: '我要改', text: '品牌简报这几处要改：\n' },
            ],
            confirm: '品牌简报和素材核查我看过了，没问题，继续写五幕快切分镜。',
          },
        },
      },
    });

    ctx.station({
      id: PlanStation,
      name: '五幕快切分镜与可选短口播',
      nodes: [
        {
          id: 'launch-voice',
          label: '可选短口播与对齐',
          step: 'script',
          optional: true,
          file: 'production/audio/voice.wav',
          produces: [
            { path: 'production/script-final.md' },
            { prefix: 'production/audio/' },
            { path: 'transcription-production.srt' },
            { path: 'transcription.srt' },
          ],
        },
        {
          id: 'launch-storyboard',
          label: '五幕快切分镜',
          step: 'storyboard',
          page: 'storyboard',
          produces: [
            { path: launch.LaunchStoryboardFile },
            { path: launch.LaunchStoryboardMdFile },
            { path: launch.LaunchCuesFile },
            ...planRules,
          ],
        },
        {
          id: 'gate-launch-storyboard',
          label: '分镜审核',
          step: 'storyboard',
          gate: true,
          page: 'storyboard',
          gateFiles: [launch.LaunchStoryboardFile],
        },
      ],
      flows: [],
      after: '',
      sections: [
        {
          id: 'stage',
          file: 'sections/plan-stage.md',
          stage: 'launch-plan',
          title: '五幕快切分镜与可选短口播',
        },
        { id: 'ui-demo', file: 'sections/ui-demo.md' },
        { id: 'storyboard-gate', file: 'sections/storyboard-gate.md' },
      ],
      judges: {
        'launch-voice': {
          output: (c) => f(c, 'production/audio/voice.wav'),
          detail: (c) => (f(c, 'production/audio/voice.wav') > 0 ? '已配音' : '纯音乐+音效模式跳过'),
        },
        'launch-storyboard': {
          output: (c) => f(c, launch.LaunchStoryboardFile),
          stale: (c, out) => f(c, launch.LaunchBriefFile) > out,
          detail: (c) => {
            const res = launch.readLaunchStoryboard(c.root);
            if (!res.storyboard) return undefined;
            return `${res.storyboard.shots.length} 个镜头 · ${res.storyboard.total_duration_seconds}s`;
          },
        },
        'gate-launch-storyboard': {
          guide: {
            user: '五幕快切分镜写好了。渲染前先核对 15–30 秒节奏、真实 UI 交互演示与动态标题。',
            actions: [
              { kind: 'page', label: '看分镜', page: 'storyboard' },
              { kind: 'gate', label: '没问题，开始渲染', gate: 'gate-launch-storyboard' },
              { kind: 'draft', label: '我要改', text: '分镜这几处要改：\n' },
            ],
            confirm: '五幕快切分镜我看过了，没问题，开始渲染。',
          },
        },
      },
    });

    ctx.station({
      id: CommonStation,
      name: '产品发布片公共规则与各阶段',
      nodes: [],
      flows: [],
      after: '',
      sections: [
        { id: 'head', file: 'sections/head.md' },
        { id: 'visual', file: 'sections/visual.md' },
        { id: 'treatment', file: 'sections/treatment.md' },
        { id: 'render', file: 'sections/render.md', stage: 'render', title: '建立镜头目录、并发调度渲染工具' },
        { id: 'run', file: 'sections/run.md' },
        { id: 'sound', file: 'sections/sound.md', stage: 'launch-sound', title: '配乐、拟音与声音混合' },
        { id: 'review', file: 'sections/review.md', stage: 'review', title: '最终验收、试听与交付' },
        { id: 'deliverables-tail', file: 'sections/deliverables-tail.md' },
      ],
    });

    ctx.flow({
      id: LaunchFlow,
      name: '产品发布',
      stations: ['intake', BriefStation, 'style', PlanStation, ...tailStations],
      prompt: [...launchPrompt],
      stage_aliases: {
        script: 'launch-brief',
        plan: 'launch-plan',
        sound: 'launch-sound',
        mix: 'launch-sound',
      },
      first_page: 'script',
      marker: { file: launch.LaunchConfigFile, body: launch.DefaultLaunchConfig },
      excludes: {
        plugins: ['cast'],
        flows: ['beat', 'song', 'story'],
        message: '产品发布模式不能与卡点、歌曲讲解、讲故事或多角色对话同时启用',
      },
      check: (root) => {
        if (launch.launchEnabled(root)) void launch.readLaunchConfig(root);
      },
    });

    registerLaunchInitAndBriefOps(ctx);
    registerLaunchPlanOps(ctx);
    registerLaunchOneTakeOps(ctx);

    ctx.preset({
      id: 'launch',
      label: '产品发布 / Launch',
      hint: '15–30 秒产品发布与品牌快切宣传片（16:9 横屏）',
      delivery: LaunchFlow,
      narration: 'solo',
      canvas: 'landscape-16x9',
      example: '基于官网链接与真实产品截图，制作一条 24 秒 16:9 的产品发布快切宣传片（纯音乐+动效音效）',
    });
    ctx.preset({
      id: 'launch-onetake',
      label: '一镜到底发布 / Launch One-Take',
      hint: '15–30 秒单舞台连续镜头 + 高清 HTML UI 复刻（16:9 横屏）',
      delivery: LaunchFlow,
      narration: 'solo',
      canvas: 'landscape-16x9',
      example:
        '用 one_take 单舞台一镜到底模式，以高清 HTML UI 复刻真实产品界面并串联 5 个 carryAnchor 节拍完成 22 秒发布片',
    });
    ctx.preset({
      id: 'launch-vertical',
      label: '竖屏发布 / Launch 9:16',
      hint: '15–30 秒竖屏产品发布快切（抖音 / Reels / Shorts）',
      delivery: LaunchFlow,
      narration: 'solo',
      canvas: 'vertical-9x16',
      example: '把这款 App 的核心亮点做成 20 秒 9:16 竖屏发布宣传片，展示真实界面交互与品牌收尾 CTA',
    });

    ctx.presentIn((root) => (launch.launchEnabled(root) ? launch.LaunchConfigFile : ''));
  },
};
