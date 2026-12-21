/**
 * 产品发布赛道一镜到底（One-Take Continuous Stage）节拍表操作（launch_onetake_show / set / validate）。
 * 不加入 CompactCoreOps，保证紧凑 MCP 顶层声明字节增量严格为 +0 B。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as launch from '../../launch';
import { bool, projectRoot, str } from '../../opkit';
import type { PluginContext } from '../../plugin/types';
import { parseLaunchJsonParam } from './ops_init';

export function registerLaunchOneTakeOps(ctx: PluginContext): void {
  ctx.opGroup({
    path: ['launch', 'onetake'],
    summary: '一镜到底单舞台节拍表（onetake-beats.json）管理与校验',
    description:
      '读写与严格校验 one_take 连续单舞台节拍表：3 条互异单句概念（选定 1 条）、节拍时长 CV >= 0.25、全边界 carry_anchor 声明与有意 hold_ms 静止停顿拍。',
  });

  ctx.op({
    name: 'launch_onetake_show',
    cli: ['launch', 'onetake', 'show'],
    verb: '查看一镜到底节拍表',
    summary: '读取当前项目的 production/launch/onetake-beats.json 及其校验指标',
    description: '只读返回当前产品发布项目的一镜到底节拍表、CV 节奏方差、carry_anchor 覆盖度与 hold_ms 静止拍统计。',
    examples: ['launch_onetake_show({})'],
    params: { project_root: projectRoot },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const brief = launch.readLaunchBrief(root).brief;
      const res = launch.readOneTakeBeatSheet(root, brief);
      if (!fs.existsSync(res.path)) {
        out.write('尚未建立一镜到底节拍表。请先完成品牌简报并调用 launch_onetake_set({"beats_json": "..."})。\n');
        return { data: { exists: false, path: res.path, beatSheet: null, metrics: res.metrics } };
      }
      if (!res.beatSheet) {
        out.write(`onetake-beats.json 存在但未通过校验：${res.result.errors.join('；')}\n`);
        return {
          data: {
            exists: true,
            ok: false,
            path: res.path,
            beatSheet: null,
            metrics: res.metrics,
            errors: res.result.errors,
            warnings: res.result.warnings,
          },
        };
      }
      out.write(
        `一镜到底节拍表《${res.beatSheet.title}》：${res.beatSheet.beats.length} 拍 · ${res.beatSheet.total_duration_seconds}s · CV=${res.metrics.duration_cv.toFixed(3)} · ${res.metrics.rest_beat_count} 处静止拍\n`,
      );
      return {
        data: {
          exists: true,
          ok: true,
          path: res.path,
          beatSheet: res.beatSheet,
          metrics: res.metrics,
          warnings: res.result.warnings,
        },
      };
    },
  });

  ctx.op({
    name: 'launch_onetake_set',
    cli: ['launch', 'onetake', 'set'],
    verb: '保存一镜到底节拍表',
    summary: '校验并原子写入 onetake-beats.json 与可读 onetake-beats.md',
    description:
      '写入一镜到底单舞台节拍表：强制校验 3 条互异单句概念 + selected_concept_id、时长变异系数 CV >= 0.25、所有相邻拍边界的 carry_anchor 与有意 hold_ms 静止停顿拍；可选 sync_storyboard: true 同步映射为单镜头 storyboard.json。',
    examples: ['launch_onetake_set({"beats_json": "@onetake-beats.json", "sync_storyboard": true})'],
    params: {
      project_root: projectRoot,
      beats_json: {
        type: 'string',
        description: '完整的 onetake-beats.json 对象',
        required: true,
        fileRef: true,
      },
      sync_storyboard: {
        type: 'boolean',
        description: '校验通过后同时生成单舞台 storyboard.json 以衔接 launch_cues',
        default: false,
      },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const incoming = parseLaunchJsonParam(str(p.beats_json), 'beats_json');
      const brief = launch.readLaunchBrief(root).brief;
      const saved = launch.saveOneTakeBeatSheet(root, incoming, brief);
      let storyboardSynced: string | undefined;
      if (bool(p.sync_storyboard)) {
        const sb = launch.oneTakeToStoryboard(saved.beatSheet);
        const sbSaved = launch.saveLaunchStoryboard(root, sb, brief);
        storyboardSynced = sbSaved.json_path;
      }
      out.write(
        `已保存一镜到底节拍表《${saved.beatSheet.title}》（${saved.beatSheet.beats.length} 拍 · ${saved.beatSheet.total_duration_seconds}s · CV=${saved.metrics.duration_cv.toFixed(3)} · ${saved.metrics.rest_beat_count} 处静止拍）\n`,
      );
      for (const w of saved.validation.warnings) out.write(`提示：${w}\n`);
      return { data: { ...saved, ...(storyboardSynced ? { storyboard_path: storyboardSynced } : {}) } };
    },
  });

  ctx.op({
    name: 'launch_onetake_validate',
    cli: ['launch', 'onetake', 'validate'],
    verb: '校验一镜到底节拍表',
    summary: '严格校验 onetake-beats.json 的三概念、CV >= 0.25、carry_anchor 与 hold_ms 契约',
    description: '校验当前项目或指定路径的 onetake-beats.json，不通过时返回具体错误清单与节奏指标。',
    examples: [
      'launch_onetake_validate({})',
      'launch_onetake_validate({"file": "production/launch/onetake-beats.json"})',
    ],
    params: {
      project_root: projectRoot,
      file: { type: 'string', description: '可选：显式指定待校验的 onetake-beats.json 路径' },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const explicit = str(p.file).trim();
      const target = explicit ? path.resolve(root, explicit) : launch.launchOneTakePath(root);
      if (!fs.existsSync(target)) throw new Error(`找不到 onetake-beats.json：${target}`);
      const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
      const brief = launch.readLaunchBrief(root).brief;
      const checked = launch.validateOneTakeBeatSheet(raw, { brief });
      if (!checked.result.ok || !checked.beatSheet) {
        throw new Error(`onetake 节拍表校验未通过：\n  - ${checked.result.errors.join('\n  - ')}`);
      }
      out.write(
        `一镜到底节拍表校验通过：《${checked.beatSheet.title}》（${checked.metrics.beat_count} 拍 · CV=${checked.metrics.duration_cv.toFixed(3)} · ${checked.metrics.carried_boundaries}/${checked.metrics.boundary_count} 边界含 carry_anchor · ${checked.metrics.rest_beat_count} 处静止拍）\n`,
      );
      for (const w of checked.result.warnings) out.write(`提示：${w}\n`);
      return { data: { ok: true, file: target, metrics: checked.metrics, warnings: checked.result.warnings } };
    },
  });
}
