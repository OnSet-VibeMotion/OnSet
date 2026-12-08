/**
 * 讲故事赛道初始化与状态总览操作（story_init / story_status）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../../envutil';
import * as filmstyle from '../../filmstyle';
import * as flow from '../../flow';
import { bool, isParamProvided, num, ParamError, projectRoot, str } from '../../opkit';
import type { PluginContext } from '../../plugin/types';
import * as series from '../../series';
import * as story from '../../story';

function currentSeriesRoot(): string {
  return series.defaultDir(envMap());
}

export function registerStoryInitOps(ctx: PluginContext): void {
  ctx.opGroup({
    path: ['story'],
    summary: '讲故事创作赛道（单集与连载设定集、戏剧大纲与跨集剧情账本）',
    description:
      '管理讲故事赛道的项目配置（story.yaml）、统一故事设定集（story-bible.json）、戏剧节拍表（outline.json）与连载剧情账本（story-ledger.json）。',
  });

  ctx.op({
    name: 'story_init',
    cli: ['story', 'init'],
    verb: '配置讲故事项目',
    summary: '配置讲故事模式（单集/连载、现成故事/灵感扩写），可选绑定连载专栏并初始化 Story Bible 骨架',
    description: `在已有项目中写入或更新 story.yaml（支持单集 single 与连载 series，以及现成故事 source 与创意灵感扩写 idea 两种输入方式）。
传入 series_id 时可自动绑定到已有专栏（或配合 create_series: true 创建新故事连载专栏）并同步专栏共享的 story-bible.json；
传入 title 且项目尚未有 Story Bible 时自动生成一份合法的初始 story-bible.json 骨架。若项目当前为 speech 流程，自动将流程记录切换为 story。`,
    examples: [
      'story_init({"mode": "single", "input_mode": "idea", "title": "雾夜灯塔"})',
      'story_init({"mode": "series", "series_id": "midnight-tales", "create_series": true, "series_name": "午夜怪谈", "episode": 1, "cliffhanger_ending": true})',
    ],
    params: {
      project_root: projectRoot,
      mode: { type: 'string', description: '创作形态：single（单集）或 series（连载）', enum: ['single', 'series'] },
      input_mode: {
        type: 'string',
        description: '故事输入方式：source（现成故事正文）或 idea（一句创意灵感扩写大纲）',
        enum: ['source', 'idea'],
      },
      series_id: { type: 'string', description: '可选：连载专栏 ID（传入时自动设为 series 模式并绑定）' },
      create_series: { type: 'boolean', description: '专栏不存在时自动创建该连载专栏（默认 delivery 为 story）' },
      series_name: { type: 'string', description: '配合 create_series 使用的专栏显示名称' },
      episode: { type: 'integer', description: '可选：连载集数（正整数；省略时取专栏 next_episode）' },
      recap_opening: { type: 'boolean', description: '连载模式是否开启「上集回顾」开场' },
      cliffhanger_ending: { type: 'boolean', description: '连载模式是否开启「下集悬念」片尾钩子' },
      title: { type: 'string', description: '可选：故事/系列标题（尚无 Story Bible 时自动生成初始骨架）' },
      premise: { type: 'string', description: '可选：一句话故事前提（写入初始 Story Bible）' },
      visual_style: {
        type: 'string',
        description: '可选：视觉风格偏好（任意已注册 film-style 标识或描述，不锁定来源）',
      },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      if (!fs.existsSync(path.join(root, 'onset.conf'))) {
        throw new Error(`${root} 不是已初始化的片场项目（缺少 onset.conf）`);
      }
      const rec = flow.flowRecord(root);
      const allFlows = flow.allFlows();
      const storyFlowDef = allFlows.find((f) => f.id === story.StoryFlow);
      const excludedFlows = storyFlowDef?.excludes?.flows ?? [];
      const hasExcludedFlow =
        (rec !== null && excludedFlows.includes(rec.id)) ||
        excludedFlows.some((id) => {
          const m = allFlows.find((f) => f.id === id)?.marker;
          return Boolean(m && fs.existsSync(path.join(root, m.file)));
        });
      if (hasExcludedFlow) {
        throw new Error(storyFlowDef?.excludes?.message ?? '讲故事模式不能与卡点或歌曲讲解同时启用');
      }

      const sRoot = currentSeriesRoot();
      const existingCfg = story.readStoryConfig(root);
      const existingBinding = series.readBinding(root);
      const explicitSeriesId = str(p.series_id).trim();
      const rawMode = str(p.mode).trim();
      const mode: story.StoryMode =
        rawMode === 'series' || rawMode === 'single'
          ? rawMode
          : explicitSeriesId !== '' || existingBinding
            ? 'series'
            : (existingCfg?.mode ?? 'single');
      const rawInput = str(p.input_mode).trim();
      const inputMode: story.StoryInputMode =
        rawInput === 'idea' || rawInput === 'source' ? rawInput : (existingCfg?.input_mode ?? 'source');

      let explicitEpisode: number | undefined;
      if (isParamProvided(p, 'episode')) {
        const ep = num(p.episode);
        if (!Number.isInteger(ep) || ep < 1) throw new ParamError('episode 必须是正整数');
        explicitEpisode = ep;
      }

      const currentSeriesId = existingBinding?.series_id || existingCfg?.series_id || '';
      let targetSeriesId = explicitSeriesId || currentSeriesId;
      const changingSeries = explicitSeriesId !== '' && explicitSeriesId !== currentSeriesId;
      let episode: number | undefined =
        explicitEpisode !== undefined
          ? explicitEpisode
          : changingSeries
            ? undefined
            : (existingBinding?.episode ?? existingCfg?.episode);
      let binding: series.ProjectSeriesBinding | null = existingBinding;
      let createdSeries: series.SeriesConfig | null = null;

      if (mode === 'series' && targetSeriesId !== '') {
        let cfg = series.getSeries(sRoot, targetSeriesId);
        if (!cfg) {
          if (!bool(p.create_series)) {
            throw new Error(`找不到连载专栏：${targetSeriesId}（如需同时新建，请传 create_series: true）`);
          }
          const sName = str(p.series_name).trim() || str(p.title).trim() || targetSeriesId;
          const rawStyle = str(p.visual_style).trim();
          let resolvedSeriesStyle: string | undefined;
          if (rawStyle) {
            try {
              resolvedSeriesStyle = filmstyle.styleKey(filmstyle.lookup(rawStyle));
            } catch {
              // visual_style 保持开放解耦：未在本机安装的外部/未来风格仅记入 Story Bible，不阻断专栏 init。
            }
          }
          cfg = series.createSeries(sRoot, {
            id: targetSeriesId,
            name: sName,
            defaults: {
              delivery: story.StoryFlow,
              ...(rec?.canvas ? { canvas: rec.canvas } : {}),
              ...(resolvedSeriesStyle ? { film_style: resolvedSeriesStyle } : {}),
            },
          });
          createdSeries = cfg;
        }
        targetSeriesId = cfg.id;
        const ep = episode ?? cfg.next_episode;
        episode = ep;
        binding = series.bindProject(sRoot, cfg.id, root, { episode: ep });
        series.applySeriesDefaultsToProject(root, cfg);
        series.materializeSeriesIntoProject(sRoot, root);
      }

      const recapOpening = isParamProvided(p, 'recap_opening')
        ? bool(p.recap_opening)
        : existingCfg?.recap_opening !== undefined
          ? existingCfg.recap_opening
          : mode === 'series' && (episode ?? 1) > 1;
      const cliffhangerEnding = isParamProvided(p, 'cliffhanger_ending')
        ? bool(p.cliffhanger_ending)
        : existingCfg?.cliffhanger_ending !== undefined
          ? existingCfg.cliffhanger_ending
          : mode === 'series';

      const savedCfg = story.writeStoryConfig(root, {
        schema: 1,
        mode,
        input_mode: inputMode,
        ...(targetSeriesId ? { series_id: targetSeriesId } : {}),
        ...(episode !== undefined ? { episode } : {}),
        recap_opening: recapOpening,
        cliffhanger_ending: cliffhangerEnding,
      });

      if (rec && rec.id === 'speech') {
        flow.recordFlow(root, { ...rec, id: story.StoryFlow });
      }

      let syncedBible = false;
      if (binding) {
        syncedBible = story.syncSeriesBibleToProject(sRoot, root, binding.series_id, false).synced;
      }

      let initializedBible: story.StoryBible | null = null;
      const title = str(p.title).trim();
      const currentBible = story.resolveStoryBible(root, sRoot, targetSeriesId);
      if (!currentBible.bible && title !== '') {
        const res = story.saveStoryBible(
          root,
          {
            schema: 1,
            title,
            mode,
            ...(str(p.premise).trim() ? { premise: str(p.premise).trim() } : {}),
            world: {
              ...(str(p.visual_style).trim() ? { visual_style: str(p.visual_style).trim() } : {}),
              ...(rec?.canvas ? { default_canvas: rec.canvas } : {}),
            },
            characters: [],
            locations: [],
            props: [],
          },
          { seriesRoot: sRoot, scope: 'auto', seriesId: targetSeriesId || undefined },
        );
        initializedBible = res.bible;
      }

      out.write(
        `已配置讲故事项目：模式 ${savedCfg.mode}（输入 ${savedCfg.input_mode}）` +
          (savedCfg.series_id
            ? `，连载专栏 ${savedCfg.series_id}${savedCfg.episode ? ` 第 ${savedCfg.episode} 集` : ''}`
            : '') +
          (syncedBible ? '，已继承专栏 Story Bible' : '') +
          (initializedBible ? `，已初始化 Story Bible《${initializedBible.title}》` : '') +
          '\n',
      );
      return {
        data: {
          config: savedCfg,
          series_created: Boolean(createdSeries),
          binding,
          synced_bible: syncedBible,
          initialized_bible: initializedBible,
        },
      };
    },
  });

  ctx.op({
    name: 'story_status',
    cli: ['story', 'status'],
    verb: '查看讲故事项目状态',
    summary: '汇总查看讲故事配置、Story Bible、戏剧大纲与连载剧情账本状态',
    description:
      '只读返回当前讲故事项目的 story.yaml、专栏绑定、Story Bible 同步状态与校验告警、outline.json 节拍概况及连载前情/未回收伏笔统计。',
    examples: ['story_status({})', 'story_status({"project_root": "."})'],
    params: {
      project_root: projectRoot,
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const sRoot = currentSeriesRoot();
      const cfg = story.readStoryConfig(root);
      const binding = series.readBinding(root);
      const bibleRes = story.resolveStoryBible(root, sRoot);
      const outlineRes = story.readStoryOutline(root, bibleRes.bible);
      const ledgerRes = story.resolveStoryLedger(root, sRoot, '', bibleRes.bible);
      const episode = binding?.episode ?? cfg?.episode;
      const continuity = story.computeContinuity(ledgerRes.ledger, episode);

      const data = {
        project_root: root,
        config: cfg,
        binding,
        bible: {
          exists: Boolean(bibleRes.bible),
          source: bibleRes.source,
          path: bibleRes.path,
          ...(bibleRes.in_sync !== undefined ? { in_sync: bibleRes.in_sync } : {}),
          title: bibleRes.bible?.title ?? '',
          characters: bibleRes.bible?.characters.length ?? 0,
          locations: bibleRes.bible?.locations.length ?? 0,
          props: bibleRes.bible?.props.length ?? 0,
          visual_style: bibleRes.bible?.world.visual_style ?? '',
          warnings: bibleRes.warnings,
        },
        outline: {
          exists: Boolean(outlineRes.outline),
          title: outlineRes.outline?.title ?? '',
          beats: outlineRes.outline?.beats.length ?? 0,
          warnings: outlineRes.warnings,
        },
        ledger: {
          source: ledgerRes.source,
          path: ledgerRes.path,
          recorded_episodes: ledgerRes.ledger.episodes.length,
          prior_episodes: continuity.prior_episodes.length,
          open_foreshadowing: continuity.open_foreshadowing.length,
          previous_cliffhanger: continuity.previous_cliffhanger ?? null,
        },
      };
      out.write(
        `讲故事状态：${cfg ? `${cfg.mode}/${cfg.input_mode}` : '未写 story.yaml'}` +
          (binding ? ` | 专栏 ${binding.series_id}${binding.episode ? ` EP${binding.episode}` : ''}` : '') +
          `\nStory Bible：${bibleRes.bible ? `《${bibleRes.bible.title}》（${data.bible.characters} 角色 / ${data.bible.locations} 场景 / ${data.bible.props} 道具，来源 ${bibleRes.source}）` : '尚未建立'}\n` +
          `大纲节拍：${outlineRes.outline ? `${outlineRes.outline.beats.length} 拍` : '尚未建立'} | 连载已录集数：${ledgerRes.ledger.episodes.length}（未回收伏笔 ${continuity.open_foreshadowing.length}）\n`,
      );
      return { data };
    },
  });
}
