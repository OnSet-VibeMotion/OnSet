/**
 * 产品发布赛道五幕快切分镜与帧表操作（launch_storyboard_show / set / launch_cues）。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as launch from '../../launch';
import { bool, isParamProvided, num, projectRoot, str } from '../../opkit';
import type { PluginContext } from '../../plugin/types';
import { parseLaunchJsonParam } from './ops_init';

export function registerLaunchPlanOps(ctx: PluginContext): void {
  ctx.opGroup({
    path: ['launch', 'storyboard'],
    summary: '五幕快切分镜表（storyboard.json）管理与校验',
    description:
      '读写与校验 15–30 秒五幕快切分镜（Hook / Contrast / Reveal / Proof / CTA），支持纯音乐+节奏音效无旁白或精炼短口播。',
  });

  ctx.op({
    name: 'launch_storyboard_show',
    cli: ['launch', 'storyboard', 'show'],
    verb: '查看五幕快切分镜',
    summary: '读取当前项目的 production/launch/storyboard.json',
    description: '只读返回当前产品发布项目的五幕快切分镜表及其校验结果。',
    examples: ['launch_storyboard_show({})'],
    params: { project_root: projectRoot },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const brief = launch.readLaunchBrief(root).brief;
      const res = launch.readLaunchStoryboard(root, brief);
      if (!fs.existsSync(res.path)) {
        out.write(
          '尚未建立五幕快切分镜表。请先完成品牌简报审核后调用 launch_storyboard_set({"storyboard_json": "..."})。\n',
        );
        return { data: { exists: false, path: res.path, storyboard: null } };
      }
      if (!res.storyboard) {
        out.write(`storyboard.json 存在但未通过校验：${res.result.errors.join('；')}\n`);
        return {
          data: {
            exists: true,
            ok: false,
            path: res.path,
            storyboard: null,
            errors: res.result.errors,
            warnings: res.result.warnings,
          },
        };
      }
      out.write(
        `五幕快切分镜《${res.storyboard.title}》：${res.storyboard.shots.length} 镜 · ${res.storyboard.total_duration_seconds}s · ${res.storyboard.audio_mode}\n`,
      );
      return {
        data: { exists: true, ok: true, path: res.path, storyboard: res.storyboard, warnings: res.result.warnings },
      };
    },
  });

  ctx.op({
    name: 'launch_storyboard_set',
    cli: ['launch', 'storyboard', 'set'],
    verb: '保存五幕快切分镜',
    summary: '校验并原子写入 storyboard.json 与可读 storyboard.md',
    description:
      '写入 15–30 秒五幕快切分镜表（Hook / Contrast / Reveal / Proof / CTA），校验镜头 ID、总时长、素材 ID 引用、音效锚点与零 PPT 列表化节奏，并同步生成可读 storyboard.md。',
    examples: [
      'launch_storyboard_set({"storyboard_json": "{\\"schema\\":1,\\"title\\":\\"Acme Launch\\",\\"audio_mode\\":\\"music_sfx\\",\\"language\\":\\"en\\",\\"total_duration_seconds\\":18,\\"shots\\":[{\\"id\\":\\"scene-001\\",\\"act\\":\\"hook\\",\\"duration_seconds\\":3,\\"headline\\":\\"Ship in seconds\\",\\"visual_direction\\":\\"Bold kinetic headline on dark canvas\\"}]}"})',
    ],
    params: {
      project_root: projectRoot,
      storyboard_json: {
        type: 'string',
        description: '完整的五幕快切分镜表 JSON 对象',
        required: true,
        fileRef: true,
      },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const incoming = parseLaunchJsonParam(str(p.storyboard_json), 'storyboard_json');
      const brief = launch.readLaunchBrief(root).brief;
      const saved = launch.saveLaunchStoryboard(root, incoming, brief);
      out.write(
        `已保存五幕快切分镜《${saved.storyboard.title}》（${saved.storyboard.shots.length} 镜 · ${saved.storyboard.total_duration_seconds}s · ${saved.storyboard.audio_mode}）\n`,
      );
      for (const w of saved.validation.warnings) out.write(`提示：${w}\n`);
      return { data: saved };
    },
  });

  ctx.op({
    name: 'launch_cues',
    cli: ['launch', 'cues'],
    verb: '写入产品发布镜头帧时长',
    summary: '按 storyboard.json 换算整数帧并写入各镜头 scene.json 与 cues.json',
    description:
      '根据 production/launch/storyboard.json 换算精确整数帧时长，更新 scenes/<id>/scene.json 的 duration_seconds，在纯音乐无旁白模式（music_sfx）下自动确保合法空 transcription.srt 与精炼 text，并落盘 production/launch/cues.json（含全片总帧数与 SFX 全局帧表）。传 check: true 仅核对不改写。',
    examples: ['launch_cues({"scenes": "scenes/"})', 'launch_cues({"scenes": "scenes/", "check": true})'],
    params: {
      scenes: { type: 'string', description: '镜头目录的上级目录（缺省 scenes/）', default: 'scenes/', positional: 0 },
      check: { type: 'boolean', description: '只核对时长与字幕文件，不写文件', default: false },
      fps: { type: 'integer', description: '可选：帧率覆盖值（缺省读 frame.md）' },
      project_root: projectRoot,
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const scenesArg = str(p.scenes).trim() || 'scenes/';
      const fpsVal = isParamProvided(p, 'fps') ? num(p.fps) : undefined;
      const res = launch.applyLaunchCues(root, scenesArg, { check: bool(p.check), fps: fpsVal });
      out.write(
        bool(p.check)
          ? `产品发布帧表核对通过：${res.summary.scenes.length} 镜，合计 ${res.summary.total_frames} 帧（${res.summary.total_duration_seconds}s @ ${res.summary.fps}fps）\n`
          : `已写入产品发布帧表：${res.summary.scenes.length} 镜（更新 ${res.updated_scenes} 个 scene.json），合计 ${res.summary.total_frames} 帧（${res.summary.total_duration_seconds}s @ ${res.summary.fps}fps）\n`,
      );
      return { data: res };
    },
  });
}
