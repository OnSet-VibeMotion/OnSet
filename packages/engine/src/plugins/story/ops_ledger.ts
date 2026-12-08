/**
 * 讲故事赛道戏剧大纲与连载剧情账本操作（story_outline_* / story_episode_*）。
 */
import path from 'node:path';
import { envMap } from '../../envutil';
import { bool, isParamProvided, num, ParamError, projectRoot, str } from '../../opkit';
import type { PluginContext } from '../../plugin/types';
import * as series from '../../series';
import * as story from '../../story';

function currentSeriesRoot(): string {
  return series.defaultDir(envMap());
}

function parseJsonValue(raw: string, paramName: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new ParamError(`${paramName} 不是合法 JSON：${(err as Error).message}`);
  }
}

export function registerStoryLedgerOps(ctx: PluginContext): void {
  ctx.opGroup({
    path: ['story', 'outline'],
    summary: '单集戏剧结构大纲与节拍表（起承转合、情绪曲线、留白拍与镜头语言）',
    description:
      '查看和保存单集戏剧结构大纲（production/story/outline.json），按起承转合节拍组织情绪强度曲线、无声留白呼吸拍、镜头语言与声音编排，并同步生成可读 Markdown（outline.md）。',
  });
  ctx.opGroup({
    path: ['story', 'episode'],
    summary: '连载集数记忆与剧情账本（Story Ledger：前情提要、角色状态与伏笔追踪）',
    description:
      '管理连载剧情账本（story-ledger.json）：列出全部已记录集数并推导第 N 集开拍前的角色最新状态、未回收伏笔与上集悬念，以及在单集完成后原子登记本集摘要与伏笔变化。',
  });

  ctx.op({
    name: 'story_outline_show',
    cli: ['story', 'outline', 'show'],
    verb: '查看故事大纲与节拍表',
    summary: '读取当前项目的戏剧结构大纲（production/story/outline.json）',
    description: '读取并校验当前项目的戏剧结构大纲与节拍表，同时返回与 Story Bible 的交叉核对提示。',
    examples: ['story_outline_show({})'],
    params: {
      project_root: projectRoot,
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const bible = story.resolveStoryBible(root, currentSeriesRoot()).bible;
      const { outline, warnings } = story.readStoryOutline(root, bible);
      if (!outline) {
        out.write('当前尚未编写戏剧大纲。请调用 story_outline_set({"outline_json": "..."}) 保存。\n');
        return { data: { exists: false, outline: null, warnings: [] } };
      }
      out.write(`戏剧大纲《${outline.title}》：共 ${outline.beats.length} 个节拍（${outline.input_mode}）\n`);
      for (const b of outline.beats) {
        out.write(`  - ${b.id} [${b.act}] ${b.title}${b.silence_beat ? '（含留白拍）' : ''}\n`);
      }
      return { data: { exists: true, outline, warnings } };
    },
  });

  ctx.op({
    name: 'story_outline_set',
    cli: ['story', 'outline', 'set'],
    verb: '保存故事大纲与节拍表',
    summary: '校验并原子保存戏剧结构大纲（outline.json），同步生成可读 outline.md',
    description:
      '写入单集戏剧结构大纲与节拍表（支持起承转合 act、情绪强度曲线、无声留白拍、镜头语言与声音编排），校验通过后原子写出 production/story/outline.json 与 outline.md。',
    examples: [
      'story_outline_set({"outline_json": "{\\"schema\\":1,\\"title\\":\\"雾夜灯塔\\",\\"input_mode\\":\\"idea\\",\\"logline\\":\\"守塔人在雾夜发现时钟倒转\\",\\"beats\\":[{\\"id\\":\\"beat-01\\",\\"act\\":\\"hook\\",\\"title\\":\\"停摆的怀表\\",\\"summary\\":\\"雾笛响起，怀表指针逆行\\"}]}"})',
    ],
    params: {
      project_root: projectRoot,
      outline_json: {
        type: 'string',
        description: '完整的 Story Outline JSON 对象（含 title、logline、beats）',
        required: true,
        fileRef: true,
      },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const parsed = parseJsonValue(str(p.outline_json), 'outline_json');
      const bible = story.resolveStoryBible(root, currentSeriesRoot()).bible;
      const saved = story.saveStoryOutline(root, parsed, bible);
      out.write(
        `已保存戏剧大纲《${saved.outline.title}》（${saved.outline.beats.length} 个节拍）→ ${saved.json_path} 与 ${saved.md_path}\n`,
      );
      for (const w of saved.validation.warnings) out.write(`提示：${w}\n`);
      return { data: saved };
    },
  });

  ctx.op({
    name: 'story_episode_list',
    cli: ['story', 'episode', 'list'],
    verb: '查看连载剧情账本',
    summary: '列出连载全部已记录集数、角色最新状态、未回收伏笔与上集悬念',
    description:
      '读取连载剧情账本（story-ledger.json），返回全部已记录集数的摘要及推导出的连续性状态（角色位置/状态/持有道具、未回收伏笔、已回收伏笔、上集悬念）。可传 before_episode 预览第 N 集开拍时注入的前情上下文。',
    examples: ['story_episode_list({})', 'story_episode_list({"before_episode": 3})'],
    params: {
      project_root: projectRoot,
      series_id: { type: 'string', description: '可选：显式指定连载专栏 ID' },
      before_episode: {
        type: 'integer',
        description: '可选：只汇总早于该集数的前情连续性（如传 3 查看第 3 集开拍前状态）',
      },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const sRoot = currentSeriesRoot();
      const seriesId = str(p.series_id).trim();
      const bible = story.resolveStoryBible(root, sRoot, seriesId).bible;
      const resolved = story.resolveStoryLedger(root, sRoot, seriesId, bible);
      let before: number | undefined;
      if (isParamProvided(p, 'before_episode')) {
        const rawBefore = num(p.before_episode);
        if (!Number.isInteger(rawBefore) || rawBefore < 1) {
          throw new ParamError('before_episode 必须是正整数');
        }
        before = rawBefore;
      }
      const continuity = story.computeContinuity(resolved.ledger, before);
      out.write(
        `连载剧情账本（来源 ${resolved.source}）：已记录 ${resolved.ledger.episodes.length} 集，` +
          `未回收伏笔 ${continuity.open_foreshadowing.length} 条\n`,
      );
      for (const ep of continuity.prior_episodes) {
        out.write(`  - EP${String(ep.episode).padStart(2, '0')}《${ep.title}》：${ep.recap}\n`);
      }
      if (continuity.open_foreshadowing.length > 0) {
        out.write('未回收伏笔：\n');
        for (const f of continuity.open_foreshadowing) {
          out.write(`  - [${f.id}]（EP${f.planted_in_episode}）${f.summary}\n`);
        }
      }
      return {
        data: {
          source: resolved.source,
          path: resolved.path,
          ...(resolved.series_id ? { series_id: resolved.series_id } : {}),
          episodes: resolved.ledger.episodes,
          continuity,
          warnings: resolved.warnings,
        },
      };
    },
  });

  ctx.op({
    name: 'story_episode_record_recap',
    cli: ['story', 'episode', 'record-recap'],
    verb: '记录单集剧情记忆',
    summary: '将本集剧情摘要、角色状态变化、伏笔埋设/回收与片尾悬念记入连载账本',
    description: `向连载剧情账本（story-ledger.json）写入本集记忆。可传完整 entry_json，或使用 episode / title / recap / cliffhanger 与 JSON 数组参数分别传入。
若同集数记录已存在，需传 replace: true 覆盖更新。`,
    examples: [
      'story_episode_record_recap({"episode": 1, "title": "雾夜灯塔", "recap": "林川在灯塔发现逆行怀表", "cliffhanger": "地下室传来第二声雾笛"})',
      'story_episode_record_recap({"entry_json": "{\\"episode\\":2,\\"title\\":\\"潮汐密钥\\",\\"recap\\":\\"解锁海图室\\",\\"foreshadowing_resolved\\":[{\\"id\\":\\"pocket-watch\\",\\"resolution\\":\\"怀表是潮汐机关钥匙\\"}]}", "replace": true})',
    ],
    params: {
      project_root: projectRoot,
      series_id: { type: 'string', description: '可选：显式指定连载专栏 ID' },
      entry_json: {
        type: 'string',
        description: '可选：完整的单集记忆 JSON 对象（若提供则优先使用，其余单独参数可覆盖对应字段）',
        fileRef: true,
      },
      episode: { type: 'integer', description: '集数（正整数；省略时尝试从专栏绑定或 story.yaml 推断）' },
      title: { type: 'string', description: '本集标题' },
      recap: { type: 'string', description: '本集剧情摘要' },
      cliffhanger: { type: 'string', description: '可选：本集片尾悬念钩子' },
      character_states_json: {
        type: 'string',
        description: '可选：角色状态变化 JSON 数组',
        fileRef: true,
      },
      foreshadowing_planted_json: {
        type: 'string',
        description: '可选：本集新埋伏笔 JSON 数组',
        fileRef: true,
      },
      foreshadowing_resolved_json: {
        type: 'string',
        description: '可选：本集已回收伏笔 JSON 数组',
        fileRef: true,
      },
      replace: { type: 'boolean', description: '同集数记录已存在时是否覆盖更新', default: false },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const sRoot = currentSeriesRoot();
      const seriesId = str(p.series_id).trim();
      const rel = story.resolveStorySeriesId(root);

      let rawEntry: Record<string, unknown> = {};
      if (str(p.entry_json).trim() !== '') {
        const parsed = parseJsonValue(str(p.entry_json), 'entry_json');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new ParamError('entry_json 必须是 JSON 对象');
        }
        rawEntry = { ...(parsed as Record<string, unknown>) };
      }

      if (isParamProvided(p, 'episode')) {
        const ep = num(p.episode);
        if (!Number.isInteger(ep) || ep < 1) throw new ParamError('episode 必须是正整数');
        rawEntry.episode = ep;
      } else if (rawEntry.episode === undefined && rel.episode !== undefined) {
        rawEntry.episode = rel.episode;
      }
      if (str(p.title).trim() !== '') rawEntry.title = str(p.title).trim();
      if (str(p.recap).trim() !== '') rawEntry.recap = str(p.recap).trim();
      if (str(p.cliffhanger).trim() !== '') rawEntry.cliffhanger = str(p.cliffhanger).trim();
      if (str(p.character_states_json).trim() !== '') {
        rawEntry.character_states = parseJsonValue(str(p.character_states_json), 'character_states_json');
      }
      if (str(p.foreshadowing_planted_json).trim() !== '') {
        rawEntry.foreshadowing_planted = parseJsonValue(
          str(p.foreshadowing_planted_json),
          'foreshadowing_planted_json',
        );
      }
      if (str(p.foreshadowing_resolved_json).trim() !== '') {
        rawEntry.foreshadowing_resolved = parseJsonValue(
          str(p.foreshadowing_resolved_json),
          'foreshadowing_resolved_json',
        );
      }
      if (rawEntry.project_dir === undefined) {
        rawEntry.project_dir = path.basename(root);
      }

      const bible = story.resolveStoryBible(root, sRoot, seriesId).bible;
      const saved = story.recordEpisodeRecap(root, rawEntry, {
        seriesRoot: sRoot,
        seriesId: seriesId || undefined,
        replace: bool(p.replace),
        bible,
      });

      out.write(
        `${saved.replaced ? '已更新' : '已记录'}第 ${saved.entry.episode} 集《${saved.entry.title}》剧情记忆` +
          `（当前累计 ${saved.ledger.episodes.length} 集，未回收伏笔 ${saved.continuity.open_foreshadowing.length} 条）\n`,
      );
      for (const w of saved.validation.warnings) out.write(`提示：${w}\n`);
      return { data: saved };
    },
  });
}
