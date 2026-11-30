/**
 * 长视频拆分成多集（Split into Episodes）的操作登记：
 * split_analyze / split_suggest / split_export / split_to_series。
 *
 * 严守紧凑 MCP 预算：全部经 tool_search + tool_call 路由，不加入 CompactCoreOps。
 */
import * as config from '@onset/engine/config';
import { parsePassthrough } from '@onset/engine/envutil';
import { marshalIndent } from '@onset/engine/gojson';
import * as split from '@onset/engine/split';
import { currentEnvironment } from './cli';
import { defineGroup } from './ops/cli';
import { bool, num, projectRoot, str } from './ops/common';
import { defineOp } from './ops/op';

defineGroup({
  path: ['split'],
  summary: '长视频零重渲拆分成多集（极速无损导出或一键升格原生专栏 Series）',
  description: '基于统一 production/split-plan.json 切点规划，复用已有镜头 MP4 与配音，实现零重渲、零重配音秒级拆集。',
});

defineOp({
  name: 'split_analyze',
  cli: ['split', 'analyze'],
  summary: '只读分析长视频全部镜头边界三色安全等级，并生成默认分集切点方案',
  description: `扫描项目镜头边界、align.json 词元跨越、voice.wav 静音谷与视觉/共享舞台耦合，输出 clean（绿灯）/ tight_safe（黄灯）/ blocked（红灯）三色分级与默认 DP 分集方案。`,
  examples: ['split_analyze({})', 'split_analyze({"episodes": 4, "json": true})'],
  params: {
    project_root: projectRoot,
    episodes: { type: 'integer', description: '可选期望拆分的集数（≥2）' },
    target_minutes: { type: 'number', description: '可选期望单集时长（分钟）' },
    save_default: { type: 'boolean', description: '是否将默认方案写入 production/split-plan.json' },
    json: { type: 'boolean', description: '以 JSON 格式输出完整分析结果' },
  },
  run: (p, { out }) => {
    const root = str(p.project_root) || '.';
    const analysis = split.analyzeSplitCandidates(root);
    const episodes = num(p.episodes);
    const targetMinutes = num(p.target_minutes);
    if (episodes >= 2 || targetMinutes > 0) {
      analysis.default_plan = split.buildDefaultSplitPlan(analysis, {
        ...(episodes >= 2 ? { episodes } : {}),
        ...(targetMinutes > 0 ? { targetMinutes } : {}),
      });
    }
    if (bool(p.save_default)) {
      split.saveSplitPlan(root, analysis.default_plan);
    }
    if (bool(p.json)) {
      out.write(marshalIndent(analysis) + '\n');
      return { data: analysis };
    }
    const clean = analysis.boundaries.filter((b) => b.grade === 'clean').length;
    const tight = analysis.boundaries.filter((b) => b.grade === 'tight_safe').length;
    const blocked = analysis.boundaries.filter((b) => b.grade === 'blocked').length;
    out.write(
      `项目「${analysis.project_title}」共 ${analysis.scenes.length} 镜（${analysis.duration_seconds.toFixed(1)}s），边界分级：绿灯 ${clean} / 黄灯 ${tight} / 红灯 ${blocked}\n`,
    );
    for (const ep of analysis.default_plan.episodes) {
      const dur = ((ep.end_frame_exclusive - ep.start_frame) / analysis.fps).toFixed(1);
      out.write(
        `  EP${String(ep.episode).padStart(2, '0')}《${ep.title}》：${ep.scene_ids[0]}..${ep.scene_ids[ep.scene_ids.length - 1]}（${ep.scene_ids.length} 镜，${dur}s）\n`,
      );
    }
    return { data: analysis };
  },
});

defineOp({
  name: 'split_suggest',
  cli: ['split', 'suggest'],
  summary: '调用 AI 按章节与叙事节奏智能推荐多集切分方案与每集标题',
  description:
    '复用项目已配置的润色/编排工具（零新增 API Key），结合三色边界安全约束生成推荐分集方案，强白名单防幻觉并禁止红灯切点。',
  examples: ['split_suggest({"target_episodes": 4})', 'split_suggest({"target_minutes": 8, "save": true})'],
  params: {
    project_root: projectRoot,
    target_episodes: { type: 'integer', description: '可选期望集数（≥2）' },
    target_minutes: { type: 'number', description: '可选期望单集时长（分钟）' },
    instruction: { type: 'string', description: '可选补充要求（如偏好平台节奏或标题风格）' },
    save: { type: 'boolean', description: '是否将 AI 推荐方案保存为 production/split-plan.json' },
    json: { type: 'boolean', description: '以 JSON 格式输出' },
  },
  run: async (p, { out, signal, unsafe }) => {
    const root = str(p.project_root) || '.';
    const analysis = split.analyzeSplitCandidates(root);
    const cfg = config.load(root, null);
    const hostEnv = currentEnvironment();
    const env = config.childEnvironment(cfg, hostEnv, unsafe, parsePassthrough(hostEnv.ONSET_PASSTHROUGH_ENV ?? ''));
    const result = await split.suggestSplitPlan(
      {
        analysis,
        ...(num(p.target_episodes) >= 2 ? { targetEpisodes: num(p.target_episodes) } : {}),
        ...(num(p.target_minutes) > 0 ? { targetMinutes: num(p.target_minutes) } : {}),
        ...(str(p.instruction) ? { instruction: str(p.instruction) } : {}),
      },
      { cfg, env, unsafe, signal },
    );
    if (bool(p.save)) split.saveSplitPlan(root, result.plan);
    if (bool(p.json)) {
      out.write(marshalIndent(result) + '\n');
      return { data: result };
    }
    out.write(`AI 推荐拆分为 ${result.plan.episodes.length} 集（工具：${result.tool}）：${result.rationale}\n`);
    for (const ep of result.plan.episodes) {
      const dur = ((ep.end_frame_exclusive - ep.start_frame) / analysis.fps).toFixed(1);
      out.write(
        `  EP${String(ep.episode).padStart(2, '0')}《${ep.title}》：${ep.scene_ids[0]}..${ep.scene_ids[ep.scene_ids.length - 1]}（${dur}s）\n`,
      );
    }
    return { data: result };
  },
});

defineOp({
  name: 'split_export',
  cli: ['split', 'export'],
  summary: '形态 A：零重渲极速无损分集导出（多集独立归零字幕与响度混音）',
  description: `按 production/split-plan.json（或自动默认方案）极速导出多集成片至 exports/episodes/<plan_id>/，全程只读原项目、零 HyperFrames 重渲、零重配音，并逐集独立执行 audio_mix 响度校验。`,
  examples: ['split_export({})', 'split_export({"episodes": 4, "dest": "exports/episodes/v1", "overwrite": true})'],
  params: {
    project_root: projectRoot,
    dest: { type: 'string', description: '导出目录路径；留空默认 <project>/exports/episodes/<plan_id>/' },
    episodes: { type: 'integer', description: '无已保存方案时可选指定拆分成几集（≥2）' },
    boundary_fade_frames: {
      type: 'integer',
      description: '切口视觉淡入淡出帧数（默认 10；传 0 回退纯 -c copy 硬切）',
      default: 10,
    },
    closing_hold_frames: { type: 'integer', description: '非末集尾垫定格帧数（默认 15；传 0 关闭）', default: 15 },
    outro_card: { type: 'boolean', description: '是否在非末集末尾附加 1.5s 静态「下集预告」引导卡（默认关闭）' },
    remix_audio: {
      type: 'boolean',
      description: '是否每集独立执行 audio_mix 混音与响度达标校验（默认开启）',
      default: true,
    },
    overwrite: { type: 'boolean', description: '目标目录已存在且非空时是否覆盖' },
  },
  run: async (p, { out, signal }) => {
    const root = str(p.project_root) || '.';
    const analysis = split.analyzeSplitCandidates(root);
    const epCount = num(p.episodes);
    const basePlan =
      epCount >= 2
        ? split.buildDefaultSplitPlan(analysis, { episodes: epCount })
        : (analysis.saved_plan ?? analysis.default_plan);
    const plan: split.SplitPlan = {
      ...basePlan,
      options: split.defaultSplitOptions({
        ...basePlan.options,
        boundary_visual_fade_frames: num(p.boundary_fade_frames),
        closing_hold_frames: num(p.closing_hold_frames),
        remix_audio: p.remix_audio !== false,
        outro_card: { enabled: bool(p.outro_card), duration_frames: split.DefaultOutroCardFrames },
      }),
    };
    const res = await split.exportSplitEpisodes(root, {
      plan,
      dest: str(p.dest) || undefined,
      overwrite: bool(p.overwrite),
      env: currentEnvironment(),
      signal,
      progress: (msg) => out.write(`${msg}\n`),
    });
    out.write(
      `已完成极速多集导出：${res.episodes.length} 集（复用 ${res.reused_scenes} 镜，耗时 ${(res.elapsed_ms / 1000).toFixed(1)}s）→ ${res.output_dir}\n`,
    );
    return { data: res };
  },
});

defineOp({
  name: 'split_to_series',
  cli: ['split', 'to-series'],
  summary: '形态 B：一键升格为原生专栏（Series）多集独立子项目（原项目只读留档）',
  description: `按分集方案新建或复用专栏 Series，并在父目录下派生 EP01..EP0N 独立 OnSet 子项目（APFS Clone/硬链零重渲复用镜头、0 symlink、全绿 stale:false、自动解耦跨集 Shared Stage），原长视频 100% 保持只读留档作完整合订本。`,
  examples: [
    'split_to_series({"series_name": "目标检测75年精讲", "episodes": 4})',
    'split_to_series({"parent_dir": "/path/to/videos", "overwrite": true})',
  ],
  params: {
    project_root: projectRoot,
    series_id: { type: 'string', description: '可选复用已有专栏 ID；留空按名称自动新建专栏' },
    series_name: { type: 'string', description: '专栏显示名称；留空取原项目标题' },
    parent_dir: { type: 'string', description: '派生子项目保存父目录；留空默认原项目同级父目录' },
    episodes: { type: 'integer', description: '无已保存方案时可选指定拆分成几集（≥2）' },
    boundary_fade_frames: { type: 'integer', description: '切口视觉淡入淡出帧数（默认 10；传 0 纯硬切）', default: 10 },
    closing_hold_frames: { type: 'integer', description: '非末集尾垫定格帧数（默认 15）', default: 15 },
    outro_card: { type: 'boolean', description: '是否在非末集末尾附加 1.5s 静态下集引导卡' },
    build_final: {
      type: 'boolean',
      description: '派生后是否立即拼装并混音生成各集 final.mp4（默认开启）',
      default: true,
    },
    overwrite: { type: 'boolean', description: '目标子项目目录已存在时是否覆盖' },
  },
  run: async (p, { out, signal }) => {
    const root = str(p.project_root) || '.';
    const analysis = split.analyzeSplitCandidates(root);
    const epCount = num(p.episodes);
    const basePlan =
      epCount >= 2
        ? split.buildDefaultSplitPlan(analysis, { episodes: epCount })
        : (analysis.saved_plan ?? analysis.default_plan);
    const plan: split.SplitPlan = {
      ...basePlan,
      options: split.defaultSplitOptions({
        ...basePlan.options,
        boundary_visual_fade_frames: num(p.boundary_fade_frames),
        closing_hold_frames: num(p.closing_hold_frames),
        outro_card: { enabled: bool(p.outro_card), duration_frames: split.DefaultOutroCardFrames },
      }),
    };
    const res = await split.promoteSplitToSeries(root, {
      plan,
      seriesId: str(p.series_id) || undefined,
      seriesName: str(p.series_name) || undefined,
      parentDir: str(p.parent_dir) || undefined,
      overwrite: bool(p.overwrite),
      buildFinal: p.build_final !== false,
      env: currentEnvironment(),
      signal,
      progress: (msg) => out.write(`${msg}\n`),
    });
    out.write(
      `已升格为专栏「${res.series_name}」（${res.series_id}），派生 ${res.episodes.length} 集独立子项目（耗时 ${(res.elapsed_ms / 1000).toFixed(1)}s），原项目保持只读留档。\n`,
    );
    return { data: res };
  },
});
