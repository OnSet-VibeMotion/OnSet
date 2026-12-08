/**
 * 讲故事赛道 Story Bible 读写与校验操作（story_bible_show / set / validate）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../../envutil';
import { bool, ParamError, projectRoot, str } from '../../opkit';
import type { PluginContext } from '../../plugin/types';
import * as series from '../../series';
import * as story from '../../story';

function currentSeriesRoot(): string {
  return series.defaultDir(envMap());
}

function parseJsonObjectParam(raw: string, paramName: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed === '') throw new ParamError(`${paramName} 不能为空`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new ParamError(`${paramName} 不是合法 JSON：${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ParamError(`${paramName} 必须是 JSON 对象`);
  }
  return parsed as Record<string, unknown>;
}

export function registerStoryBibleOps(ctx: PluginContext): void {
  ctx.opGroup({
    path: ['story', 'bible'],
    summary: '故事设定集（Story Bible：世界观、角色、常驻场景、关键道具）管理与校验',
    description:
      '管理讲故事赛道的统一设定集 story-bible.json（世界观与视觉基调、角色表与音色/角色包/体素皮肤提示、常驻场景与光影底噪/共享舞台关联、关键道具表），支持单集与连载专栏共享同步、局部合并与严格校验。',
  });

  ctx.op({
    name: 'story_bible_show',
    cli: ['story', 'bible', 'show'],
    verb: '查看故事设定集',
    summary: '读取当前项目的 Story Bible（连载模式下优先读取专栏共享版本）',
    description:
      '查看当前项目的 Story Bible（世界观、角色、常驻场景与关键道具）。连载模式下可传 sync: true 将专栏共享 story-bible.json 同步到本地 production/story/story-bible.json。',
    examples: ['story_bible_show({})', 'story_bible_show({"sync": true})'],
    params: {
      project_root: projectRoot,
      series_id: { type: 'string', description: '可选：显式指定连载专栏 ID' },
      sync: { type: 'boolean', description: '若来源为专栏且本地缺失或不同，同步到本地副本', default: false },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const sRoot = currentSeriesRoot();
      const seriesId = str(p.series_id).trim();
      let res = story.resolveStoryBible(root, sRoot, seriesId);
      let synced = false;
      if (bool(p.sync) && res.source === 'series' && res.series_id) {
        synced = story.syncSeriesBibleToProject(sRoot, root, res.series_id, true).synced;
        res = story.resolveStoryBible(root, sRoot, seriesId);
      }
      if (!res.bible) {
        out.write('当前尚未建立 Story Bible。请调用 story_bible_set({"bible_json": "..."}) 创建。\n');
        return { data: { exists: false, source: 'none', path: res.path, bible: null, synced } };
      }
      out.write(
        `Story Bible《${res.bible.title}》（${res.bible.mode}，来源 ${res.source}）：` +
          `${res.bible.characters.length} 角色、${res.bible.locations.length} 场景、${res.bible.props.length} 道具` +
          (synced ? '（已同步至项目副本）' : '') +
          '\n',
      );
      return {
        data: {
          exists: true,
          source: res.source,
          path: res.path,
          ...(res.series_id ? { series_id: res.series_id } : {}),
          ...(res.in_sync !== undefined ? { in_sync: res.in_sync } : {}),
          synced,
          warnings: res.warnings,
          bible: res.bible,
        },
      };
    },
  });

  ctx.op({
    name: 'story_bible_set',
    cli: ['story', 'bible', 'set'],
    verb: '保存故事设定集',
    summary: '校验并原子写入 Story Bible（连载模式自动同步专栏与项目副本）',
    description: `写入或局部合并 Story Bible JSON（包含 world、characters、locations、props）。
校验通过后原子落盘：单集写入 production/story/story-bible.json；已绑定专栏时（scope 为 auto 或 series）同时写入专栏共享 story-bible.json 与项目本地副本。`,
    examples: [
      'story_bible_set({"bible_json": "{\\"schema\\":1,\\"title\\":\\"雾夜灯塔\\",\\"mode\\":\\"single\\",\\"world\\":{\\"genre\\":\\"悬疑\\"},\\"characters\\":[],\\"locations\\":[],\\"props\\":[]}"})',
      'story_bible_set({"bible_json": "{\\"world\\":{\\"tone\\":\\"冷峻克制\\"}}", "merge": true})',
    ],
    params: {
      project_root: projectRoot,
      bible_json: {
        type: 'string',
        description: '完整的 Story Bible JSON 对象（或配合 merge: true 传入局部补丁）',
        required: true,
        fileRef: true,
      },
      scope: {
        type: 'string',
        description: '写入范围：auto（已绑专栏则同步专栏与项目）、project（仅本项目）、series（强制写专栏与项目）',
        default: 'auto',
        enum: ['auto', 'project', 'series'],
      },
      series_id: { type: 'string', description: '可选：显式指定目标连载专栏 ID' },
      merge: { type: 'boolean', description: '是否与现有 Story Bible 按 id 合并更新（默认整份替换）', default: false },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const sRoot = currentSeriesRoot();
      const seriesId = str(p.series_id).trim();
      const incoming = parseJsonObjectParam(str(p.bible_json), 'bible_json');
      const scope = (str(p.scope).trim() || 'auto') as 'auto' | 'project' | 'series';
      let payload: Record<string, unknown> = incoming;
      if (bool(p.merge)) {
        const existing =
          scope === 'project'
            ? (story.readProjectStoryBible(root)?.bible ?? story.resolveStoryBible(root, sRoot, seriesId).bible)
            : story.resolveStoryBible(root, sRoot, seriesId).bible;
        if (!existing) throw new ParamError('merge 为 true，但当前尚未存在可合并的 Story Bible');
        payload = story.mergeStoryBible(existing, incoming);
      }
      const saved = story.saveStoryBible(root, payload, {
        seriesRoot: sRoot,
        scope,
        seriesId: seriesId || undefined,
      });
      out.write(
        `已保存 Story Bible《${saved.bible.title}》（范围 ${saved.scope}，写入 ${saved.written_paths.length} 处；` +
          `${saved.bible.characters.length} 角色 / ${saved.bible.locations.length} 场景 / ${saved.bible.props.length} 道具）\n`,
      );
      for (const w of saved.validation.warnings) out.write(`警告：${w}\n`);
      return { data: saved };
    },
  });

  ctx.op({
    name: 'story_bible_validate',
    cli: ['story', 'bible', 'validate'],
    verb: '校验故事设定集',
    summary: '严格校验 Story Bible 结构、ID 唯一性及跨实体引用完整性',
    description:
      '校验当前项目（或指定文件路径）的 story-bible.json，核对必填字段、slug 规范、角色/场景/道具 ID 唯一性、道具归属引用，以及若存在 outline.json 时的跨文件引用一致性。',
    examples: ['story_bible_validate({})', 'story_bible_validate({"file": "production/story/story-bible.json"})'],
    params: {
      project_root: projectRoot,
      file: { type: 'string', description: '可选：显式指定待校验的 story-bible.json 路径' },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const explicitFile = str(p.file).trim();
      const targetFile = explicitFile ? path.resolve(root, explicitFile) : story.projectBiblePath(root);
      let raw: unknown;
      if (fs.existsSync(targetFile)) {
        raw = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
      } else if (!explicitFile) {
        const resolved = story.resolveStoryBible(root, currentSeriesRoot());
        if (!resolved.bible) throw new Error(`找不到 Story Bible：${targetFile}`);
        raw = resolved.bible;
      } else {
        throw new Error(`找不到 Story Bible：${targetFile}`);
      }
      const { bible, result } = story.validateStoryBible(raw);
      const warnings = [...result.warnings];
      if (bible) {
        try {
          const outlineCheck = story.readStoryOutline(root, bible);
          warnings.push(...outlineCheck.warnings);
        } catch (err) {
          warnings.push(`outline.json 未通过校验：${(err as Error).message}`);
        }
      }
      if (!result.ok || !bible) {
        throw new Error(`Story Bible 校验未通过：\n  - ${result.errors.join('\n  - ')}`);
      }
      out.write(
        `Story Bible 校验通过：《${bible.title}》（${bible.characters.length} 角色 / ${bible.locations.length} 场景 / ${bible.props.length} 道具，${warnings.length} 条提示）\n`,
      );
      for (const w of warnings) out.write(`提示：${w}\n`);
      return {
        data: {
          ok: true,
          file: targetFile,
          title: bible.title,
          mode: bible.mode,
          counts: {
            characters: bible.characters.length,
            locations: bible.locations.length,
            props: bible.props.length,
          },
          warnings,
        },
      };
    },
  });
}
