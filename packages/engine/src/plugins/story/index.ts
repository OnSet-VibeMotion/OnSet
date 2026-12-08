/**
 * 内置插件「讲故事」（story）：单集与连载剧场叙事创作赛道。
 *
 * 登记内容：
 * - 流程 `story`：路线（盘点 → 设定集与大纲/设定集审核 → 剧场剧本 → 配音 → 字幕时间轴 → 整片风格 → 分镜/分镜审核 → 共享后半程 + 发布）；
 * - 站 `story-bible`（节点 `bible` 与关卡 `gate-bible` 及判断函数）与提示词段落站 `story-common`；
 * - 操作 `story_init` / `story_status` / `story_bible_*` / `story_outline_*` / `story_episode_*`（不进 CompactCoreOps，+0 B 顶层 MCP 增量）；
 * - 首页/新建预设 `story`（讲故事单集/连载）与 `story-cast`（多角色剧场故事）；
 * - 在用判断（项目根存在 story.yaml）。
 *
 * 风格层完全开放解耦：不硬编码任何 film-style 列表，可自由搭配所有内置与外部风格插件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { tailStations } from '../../flow/builtin';
import type { BuiltinPlugin, JudgeContext } from '../../plugin/types';
import * as story from '../../story';
import { registerStoryBibleOps } from './ops_bible';
import { registerStoryInitOps } from './ops_init';
import { registerStoryLedgerOps } from './ops_ledger';

/** 讲故事流程 ID（与 story.StoryFlow 相同）。 */
export const StoryFlow = story.StoryFlow;

const BibleStation = 'story-bible';
const CommonStation = 'story-common';

/** 讲故事流程的制作提示词段落顺序。 */
export const storyPrompt: readonly string[] = [
  `${CommonStation}/head`,
  'host/work',
  'host/scene-ownership',
  'host/renderer',
  'intake/stage',
  `${CommonStation}/visual`,
  'style/film-style',
  'style/film-style-using',
  'style/film-style-mix',
  `${BibleStation}/stage`,
  `${CommonStation}/script`,
  `${CommonStation}/treatment`,
  'voice/stage',
  'timeline/stage',
  'plan/stage',
  `${CommonStation}/plan-cinema`,
  'plan/budget',
  'render/stage',
  'render/cues',
  'plan/storyboard-gate',
  'render/run',
  'visual-qc/stage',
  'assemble/stage',
  'sound/stage',
  `${CommonStation}/sound-theater`,
  'sound/mix',
  'review/stage',
  'host/deliverables',
  'host/deliverables-tail',
  `${CommonStation}/wrapup`,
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

export const storyPlugin: BuiltinPlugin = {
  id: 'story',
  apply(ctx) {
    ctx.station({
      id: BibleStation,
      name: '故事设定集与大纲',
      nodes: [
        {
          id: 'bible',
          label: '设定集与大纲',
          step: 'script',
          file: story.StoryBibleFile,
          produces: [{ prefix: `${story.StoryDir}/` }, { path: story.StoryConfigFile }],
        },
        {
          id: 'gate-bible',
          label: '设定集审核',
          step: 'script',
          gate: true,
          file: story.StoryBibleFile,
          gateFiles: [story.StoryBibleFile, story.StoryOutlineFile],
        },
      ],
      flows: [],
      after: '',
      sections: [
        { id: 'stage', file: 'sections/bible-stage.md', stage: 'story-bible', title: '建立故事设定集与剧情大纲' },
      ],
      judges: {
        bible: {
          output: (c) => {
            const bibleAt = f(c, story.StoryBibleFile);
            const outlineAt = f(c, story.StoryOutlineFile);
            return bibleAt > 0 && outlineAt > 0 ? Math.max(bibleAt, outlineAt) : 0;
          },
          detail: (c) => {
            try {
              const raw = JSON.parse(fs.readFileSync(path.join(c.root, story.StoryBibleFile), 'utf8')) as {
                title?: string;
                characters?: unknown[];
                locations?: unknown[];
              };
              const chars = Array.isArray(raw.characters) ? raw.characters.length : 0;
              const locs = Array.isArray(raw.locations) ? raw.locations.length : 0;
              return raw.title ? `《${raw.title}》· ${chars} 角色 / ${locs} 场景` : undefined;
            } catch {
              return undefined;
            }
          },
          guide: {
            ai: 'AI 在整理故事设定集（世界观、角色、场景、道具）与本集戏剧大纲。',
            user: '先定好故事设定集：可以贴一段现成故事，或给一句灵感先扩写大纲。',
            actions: [{ kind: 'draft', label: '说说故事', text: '我想讲这样一个故事：' }],
          },
        },
        'gate-bible': {
          guide: {
            user: '故事设定集与大纲写好了，确认人物、场景与风格方向后继续写剧本。',
            actions: [
              { kind: 'gate', label: '设定集没问题，继续', gate: 'gate-bible' },
              { kind: 'draft', label: '我要改', text: '设定集这几处要改：\n' },
            ],
            confirm: '故事设定集和大纲我看过了，没问题，继续写剧本。',
          },
        },
      },
    });

    ctx.station({
      id: CommonStation,
      name: '讲故事剧场叙事规则',
      nodes: [],
      flows: [],
      after: '',
      sections: [
        { id: 'head', file: 'sections/head.md' },
        { id: 'visual', file: 'sections/visual.md' },
        {
          id: 'script',
          file: 'sections/script.md',
          stage: 'story-script',
          title: '撰写剧场剧本与台词稿',
          focusIncludes: ['cast-rules/addendum'],
        },
        { id: 'treatment', file: 'sections/treatment.md' },
        { id: 'plan-cinema', file: 'sections/plan-cinema.md' },
        { id: 'sound-theater', file: 'sections/sound-theater.md' },
        { id: 'wrapup', file: 'sections/wrapup.md' },
      ],
    });

    ctx.flow({
      id: StoryFlow,
      name: '讲故事',
      stations: ['intake', BibleStation, 'script', 'voice', 'timeline', 'style', 'plan', ...tailStations],
      prompt: [...storyPrompt],
      stage_aliases: { script: 'story-script' },
      first_page: 'script',
      marker: { file: story.StoryConfigFile, body: story.DefaultStoryConfig },
      excludes: { flows: ['beat', 'song'], message: '讲故事模式不能与卡点或歌曲讲解同时启用' },
      check: (root) => {
        if (story.storyEnabled(root)) void story.readStoryConfig(root);
      },
    });

    registerStoryInitOps(ctx);
    registerStoryBibleOps(ctx);
    registerStoryLedgerOps(ctx);

    ctx.preset({
      id: 'story',
      label: '讲故事',
      hint: '单集或连载剧场叙事，去 PPT 化',
      delivery: StoryFlow,
      narration: 'solo',
      canvas: 'landscape-16x9',
      example: '把这段故事做成 2 分钟的剧场动画短片，建立角色与场景设定集，配环境音效和电影字幕',
    });
    ctx.preset({
      id: 'story-cast',
      label: '多角色故事',
      hint: '旁白 + 多角色分轨对白与连载设定集',
      delivery: StoryFlow,
      narration: 'cast',
      canvas: 'landscape-16x9',
      example: '用旁白加两位角色对白拍一集悬疑短剧，建立可连载的故事设定集和常驻场景',
    });

    ctx.presentIn((root) => (story.storyEnabled(root) ? story.StoryConfigFile : ''));
  },
};
