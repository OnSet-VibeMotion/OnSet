/**
 * 专栏（Series）生命周期管理命令：series list / create / bind / unbind。
 * 与 packages/cli/src/series_cmd.ts 共用 series 命令组，均支持全局 --json。
 */
import path from 'node:path';
import * as preset from '@onset/engine/preset';
import * as projectinit from '@onset/engine/projectinit';
import * as series from '@onset/engine/series';
import * as story from '@onset/engine/story';
import { currentEnvironment } from './cli';
import { bool, num, projectRoot, str } from './ops/common';
import { defineOp, isParamProvided, ParamError } from './ops/op';

function seriesRoot(): string {
  return series.defaultDir(currentEnvironment());
}

defineOp({
  name: 'series_list',
  cli: ['series', 'list'],
  summary: '列出本机已创建的全部专栏（Series）',
  description: `扫描用户级专栏目录（默认 ~/.local/share/onset/series，可用 ONSET_SERIES_DIR 覆盖），
返回每个专栏的 id、名称、简介、默认配置、下一期号（next_episode）与 brief 摘要。`,
  examples: ['series_list({})'],
  scopes: ['cli'],
  params: {},
  run: (_p, { out }) => {
    const root = seriesRoot();
    const items = series.listSeries(root);
    const enriched = items.map((cfg) => ({
      ...cfg,
      brief: series.readBrief(root, cfg.id),
      publish_template: series.readPublishTemplate(root, cfg.id),
    }));
    if (enriched.length === 0) {
      out.write(`当前还没有专栏（目录：${root}）。用 \`onset series create <名称>\` 创建一个。\n`);
    } else {
      out.write(`共 ${enriched.length} 个专栏（${root}）：\n`);
      for (const item of enriched) {
        const canvas = item.defaults.canvas ? `，默认画幅 ${item.defaults.canvas}` : '';
        out.write(`  - ${item.id}  ${item.name}（下期 EP${String(item.next_episode).padStart(2, '0')}${canvas}）\n`);
      }
    }
    return { data: { dir: root, count: enriched.length, series: enriched } };
  },
});

defineOp({
  name: 'series_create',
  cli: ['series', 'create'],
  summary: '创建一个新的专栏（Series）及其默认画幅/流程/风格规范',
  description: `在用户级专栏目录下创建新的专栏配置（series.json），可选同时写入默认画幅、讲解形式、叙事模式、整片风格与视觉/口播规范（brief.md）。
创建后可用 \`onset init <dir> --series <id>\` 或 \`onset series bind <id>\` 将单期项目归入该专栏。`,
  examples: [
    'series_create({"name": "硬核科普周刊", "id": "tech-weekly", "canvas": "vertical-3x4"})',
    'series_create({"name": "视觉设计拆解", "description": "每期拆解一个经典动效", "brief": "# 视觉规范\\n炭黑底色"})',
  ],
  scopes: ['cli'],
  params: {
    name: { type: 'string', description: '专栏显示名称', required: true, positional: 0 },
    id: { type: 'string', description: '可选：自定义专栏 ID（小写字母、数字和短横线；留空按名称自动生成）' },
    description: { type: 'string', description: '可选：专栏简介' },
    accent: { type: 'string', description: '可选：主题强调色（如 #E5A93C）' },
    parent_dir: { type: 'string', description: '可选：该专栏新期数默认存放的父目录' },
    naming_pattern: { type: 'string', description: '可选：期数目录命名规则（如 EP{nn}-{slug}）' },
    next_episode: { type: 'integer', description: '可选：起始期号（正整数，默认 1）' },
    canvas: {
      type: 'string',
      description: '可选：默认画幅预设',
      enum: preset.ids(),
    },
    delivery: {
      type: 'string',
      description: '可选：默认讲解形式（speech / beat / song / story）',
      enum: projectinit.deliveryFlows().map((f) => f.id),
    },
    narration: {
      type: 'string',
      description: '可选：默认叙事模式（solo / cast）',
      enum: projectinit.narrations().map((n) => n.id),
    },
    film_style: { type: 'string', description: '可选：默认整片风格（如 lemo-opuscar/impasto）' },
    brief: { type: 'string', description: '可选：专栏固定视觉与口播规范（brief.md 内容）', fileRef: true },
  },
  run: (p, { out }) => {
    const root = seriesRoot();
    let nextEpisode: number | undefined;
    if (isParamProvided(p, 'next_episode')) {
      const n = num(p.next_episode);
      if (!Number.isInteger(n) || n < 1) throw new ParamError('next_episode 必须是正整数');
      nextEpisode = n;
    }
    const defaults: series.SeriesDefaults = {
      ...(str(p.canvas) ? { canvas: str(p.canvas) } : {}),
      ...(str(p.delivery) ? { delivery: str(p.delivery) } : {}),
      ...(str(p.narration) ? { narration: str(p.narration) } : {}),
      ...(str(p.film_style) ? { film_style: str(p.film_style) } : {}),
    };
    const created = series.createSeries(root, {
      id: str(p.id) || undefined,
      name: str(p.name),
      description: str(p.description) || undefined,
      accent: str(p.accent) || undefined,
      parent_dir: str(p.parent_dir) || undefined,
      naming_pattern: str(p.naming_pattern) || undefined,
      next_episode: nextEpisode,
      defaults: Object.keys(defaults).length > 0 ? defaults : undefined,
      brief: str(p.brief) || undefined,
    });
    out.write(`已创建专栏「${created.name}」（${created.id}）→ ${series.seriesDir(root, created.id)}\n`);
    return { data: { series: created } };
  },
});

defineOp({
  name: 'series_bind',
  cli: ['series', 'bind'],
  summary: '把一个已有项目原地绑定到指定专栏（写入 onset.series.json）',
  description: `将项目根目录原地归入指定专栏（只写 onset.series.json，不移动项目文件夹），可选指定期号与同步专栏默认配置及跨期资产。`,
  examples: [
    'series_bind({"series_id": "tech-weekly", "episode": 1})',
    'series_bind({"series_id": "tech-weekly", "project_root": "./ep02", "sync_assets": true})',
  ],
  scopes: ['cli'],
  params: {
    series_id: { type: 'string', description: '目标专栏 ID', required: true, positional: 0 },
    episode: { type: 'integer', description: '可选：期号（正整数）' },
    apply_defaults: { type: 'boolean', description: '是否将专栏默认配音等配置应用到项目' },
    sync_assets: { type: 'boolean', description: '绑定后是否立即把专栏缺失的跨期资产同步到项目' },
    project_root: projectRoot,
  },
  run: (p, { out }) => {
    const root = seriesRoot();
    const proj = path.resolve(str(p.project_root) || '.');
    const id = str(p.series_id).trim();
    let episode: number | undefined;
    if (isParamProvided(p, 'episode')) {
      const n = num(p.episode);
      if (!Number.isInteger(n) || n < 1) throw new ParamError('episode 必须是正整数');
      episode = n;
    }
    const binding = series.bindProject(root, id, proj, episode !== undefined ? { episode } : {});
    const cfg = series.getSeries(root, id);
    if (bool(p.apply_defaults) && cfg) series.applySeriesDefaultsToProject(proj, cfg);
    const synced = bool(p.sync_assets) ? series.materializeSeriesIntoProject(root, proj) : [];
    const storySync = story.syncSeriesStoryOnBind(root, proj, binding);
    out.write(
      `已将项目 ${proj} 归入专栏「${binding.series_name}」（${binding.series_id}${binding.episode ? ` · 第 ${binding.episode} 期` : ''}）` +
        (synced.length > 0 ? `，并同步 ${synced.length} 项跨期资产` : '') +
        (storySync.synced_bible ? '，已继承专栏 Story Bible' : '') +
        '\n',
    );
    return { data: { binding, series: cfg, synced_assets: synced, story_sync: storySync } };
  },
});

defineOp({
  name: 'series_unbind',
  cli: ['series', 'unbind'],
  summary: '解除当前项目与专栏的绑定（只删 onset.series.json，不删项目文件）',
  description: `将项目从当前所属专栏移出，仅删除项目根目录下的 onset.series.json，保留项目内所有已同步资产与制作文件。`,
  examples: ['series_unbind({})', 'series_unbind({"project_root": "./ep02"})'],
  scopes: ['cli'],
  params: {
    project_root: projectRoot,
  },
  run: (p, { out }) => {
    const proj = path.resolve(str(p.project_root) || '.');
    const previous = series.readBinding(proj);
    if (!previous) {
      out.write(`项目 ${proj} 当前未绑定任何专栏。\n`);
      return { data: { unbound: false, previous: null } };
    }
    series.unbindProject(proj);
    const storyCleared = story.clearSeriesStoryOnUnbind(proj);
    out.write(
      `已解除项目 ${proj} 与专栏「${previous.series_name}」（${previous.series_id}）的绑定` +
        (storyCleared.updated_config ? '，并清除 story.yaml 的专栏归属（已保留本地 Story Bible）' : '') +
        '。\n',
    );
    return { data: { unbound: true, previous, story_cleared: storyCleared.updated_config } };
  },
});
