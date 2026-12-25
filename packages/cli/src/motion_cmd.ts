/**
 * 动效库查询（motion_effect_list / motion_effect_show）：
 * 让编排工具在编写分镜与镜头 prompt.md 时直接检索内置 Motion Prompt（96 条动态图形/运镜/转场）
 * 与已安装第三方插件提供的动效目录，并获取精确参数规范。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as flow from '@onset/engine/flow';
import { atomicWrite } from '@onset/engine/fsutil';
import { encodeLine } from '@onset/engine/gojson';
import { generateMotionClip, listMotionPresets, serializeBVH, serializeMotionClip } from '@onset/engine/motion';
import { currentEnvironment } from './cli';
import { defineGroup } from './ops/cli';
import { bool, num, str } from './ops/common';
import { defineOp } from './ops/op';

defineGroup({
  path: ['motion-effect'],
  summary: '动效库：检索内置与插件动效目录并查看参数规范',
  description: `内置 Motion Prompt 提供 96 条动态图形、运镜与转场参考，已安装的第三方插件也可以补充动效条目。
编写镜头画面描述（prompt.md）需要具体动效手法与节奏参数时，先用 motion_effect_list 按分类或关键词筛选，
再用 motion_effect_show 取回详细规范并按本镜头文案与画面改写；条目声明 renderer_skill 时，一并写入该镜头的 plugin_skills。
全部本地查询、不联网。`,
});

defineOp({
  name: 'motion_effect_list',
  cli: ['motion-effect', 'list'],
  summary: '列出或按关键词检索内置与插件动效库',
  description: `按来源、分类或关键词检索动效目录，默认输出每行一条的精简清单（标识、名称、分类与一句说明）。
支持同时用 source、category、query 组合筛选（query 按空格分词，须全部命中名称、别名、摘要或编号）；"json": true 输出完整结构化列表。不联网。`,
  examples: [
    'motion_effect_list()',
    'motion_effect_list({"query": "遮罩"})',
    'motion_effect_list({"category": "动态图形"})',
    'motion_effect_list({"source": "motion-prompt", "query": "counter"})',
    'motion_effect_list({"json": true})',
  ],
  params: {
    query: { type: 'string', description: '按关键词筛选（匹配标识、名称、英文别名、分类与说明）' },
    category: { type: 'string', description: '按分类筛选（子串匹配，如「动态图形」「运镜与转场」）' },
    source: { type: 'string', description: '只列指定来源（内置为 motion-prompt，或第三方插件 id）' },
    json: { type: 'boolean', description: '以 JSON 输出' },
  },
  run: (p, { out }) => {
    const sources = flow.listMotionSources(currentEnvironment());
    const sourceFilter = str(p.source).trim();
    if (sourceFilter && !sources.some((s) => s.id.toLowerCase() === sourceFilter.toLowerCase())) {
      const known = sources.map((s) => `${s.id}（${s.name}）`).join('、');
      throw new Error(`没有动效来源 "${sourceFilter}"。可用来源：${known}`);
    }
    const hits = flow.filterMotionEffects(sources, {
      source: sourceFilter,
      category: str(p.category),
      query: str(p.query),
    });
    const items = hits.map(({ ref, source, effect }) => ({
      ref,
      id: effect.id,
      name: effect.name,
      category: effect.category,
      summary: effect.summary,
      source: source.id,
      source_name: source.name,
      version: source.version,
      ...(effect.renderer_skill ? { renderer_skill: `${source.id}/${effect.renderer_skill}` } : {}),
    }));
    if (bool(p.json)) {
      out.write(encodeLine(items, { indent: '  ' }));
      return { data: { count: items.length, effects: items } };
    }
    if (items.length === 0) {
      out.write('没有匹配的动效条目。\n');
      return { data: { count: 0, effects: [] } };
    }
    out.write(`共 ${items.length} 条动效（用 motion_effect_show({"ref": "<标识>"}) 查看参数规范）：\n`);
    for (const item of items) {
      const skill = item.renderer_skill ? ` [技能: ${item.renderer_skill}]` : '';
      out.write(`- ${item.ref} | ${item.name}（${item.category}）— ${item.summary}${skill}\n`);
    }
    return { data: { count: items.length, effects: items } };
  },
});

defineOp({
  name: 'motion_effect_show',
  cli: ['motion-effect', 'show'],
  summary: '查看某条动效的详细说明、用法示例与参数规范',
  description: `按完整标识（如 motion-prompt:005）、唯一编号（如 005）、中文名（如 遮罩显现）或别名查看一条动效的完整规范（summary、example、spec 与可选的 renderer_skill）。
适合在编写某镜头 prompt.md 前取回具体节奏、曲线与构造细节并替换成该镜头的内容。不联网。`,
  examples: [
    'motion_effect_show({"ref": "motion-prompt:005"})',
    'motion_effect_show({"ref": "遮罩显现"})',
    'motion_effect_show({"ref": "007", "json": true})',
  ],
  params: {
    ref: {
      type: 'string',
      description: '动效标识（如 motion-prompt:005）、编号、中文名或别名',
      required: true,
      positional: 0,
    },
    json: { type: 'boolean', description: '以 JSON 输出' },
  },
  run: (p, { out }) => {
    const sources = flow.listMotionSources(currentEnvironment());
    const hit = flow.lookupMotionEffect(str(p.ref), sources);
    const skill = hit.effect.renderer_skill ? `${hit.source.id}/${hit.effect.renderer_skill}` : '';
    const data = {
      ref: hit.ref,
      source: hit.source.id,
      source_name: hit.source.name,
      version: hit.source.version,
      ...hit.effect,
      ...(skill ? { plugin_skill: skill } : {}),
    };
    if (bool(p.json)) {
      out.write(encodeLine(data, { indent: '  ' }));
      return { data };
    }
    out.write(`${hit.effect.name}（${hit.ref}，来源 ${hit.source.name} / 版本 ${hit.source.version}）\n`);
    out.write(`分类：${hit.effect.category}\n`);
    out.write(`简介：${hit.effect.summary}\n`);
    if (hit.effect.example) out.write(`示例：${hit.effect.example}\n`);
    if (skill) out.write(`配套渲染技能：${skill}（使用该动效时写入镜头 plugin_skills）\n`);
    if (hit.effect.example_url) out.write(`在线示例：${hit.effect.example_url}\n`);
    if (hit.effect.spec && hit.effect.spec.length > 0) {
      out.write('参考规范（写入镜头 prompt.md 时将示例元素替换成本镜头内容）：\n');
      for (const line of hit.effect.spec) out.write(`- ${line}\n`);
    }
    return { data };
  },
});

/**
 * Clean-room procedural humanoid motion inspired by Ajian-Motion/ajian-motion (MIT).
 * These operations are intentionally outside CompactCoreOps (+0 B eager MCP schema).
 */
defineGroup({
  path: ['motion'],
  summary: '程序人形动作：18 种确定性预设、JSON 片段与标准 BVH 导出',
  description: '离线生成 21 骨骼人形动作；支持 Three.js Skeleton、Mixamo / Rigify / VRM 命名，不联网。',
});

function motionOutputPath(raw: string, extension: '.json' | '.bvh', required: boolean): string {
  const value = raw.trim();
  if (!value) {
    if (required) throw new Error(`必须用 --out 指定 ${extension} 输出路径`);
    return '';
  }
  if (value.includes('\0')) throw new Error('输出路径不能包含 NUL 字符');
  const resolved = path.resolve(value);
  if (path.extname(resolved).toLowerCase() !== extension) throw new Error(`输出路径必须使用 ${extension} 扩展名`);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) throw new Error('输出路径不能是目录');
  return resolved;
}

const motionGenerateParams = {
  preset: { type: 'string' as const, description: '动作预设名称', required: true },
  duration: { type: 'number' as const, description: '动作时长（秒）', required: true },
  fps: { type: 'integer' as const, description: '采样帧率（1..240）', default: 30 },
  stride: { type: 'number' as const, description: '每个位移周期前进的世界单位', default: 1 },
  cadence: { type: 'number' as const, description: '步频（周期/秒）；0 使用预设缺省值', default: 0 },
  seed: { type: 'integer' as const, description: '确定性相位种子', default: 0 },
};

defineOp({
  name: 'motion_presets',
  cli: ['motion', 'presets'],
  summary: '列出 18 种确定性程序人形动作预设',
  description: '列出预设标识、说明、缺省步频与是否包含根骨骼位移。纯本地数学计算。',
  examples: ['motion_presets()'],
  params: {},
  run: (_p, { out }) => {
    const presets = listMotionPresets();
    for (const preset of presets) {
      out.write(
        `- ${preset.name} | ${preset.summary} | cadence=${preset.defaultCadence} | locomotion=${preset.locomotion}\n`,
      );
    }
    return { data: { count: presets.length, presets } };
  },
});

defineOp({
  name: 'motion_generate',
  cli: ['motion', 'generate'],
  summary: '生成确定性 21 骨骼人形动作 JSON 片段',
  description: '按预设、时长、帧率、步幅、步频与种子生成帧采样。旋转在 JSON 中使用弧度；可用 --out 原子写入文件。',
  examples: ['motion_generate({"preset": "walk", "duration": 2, "fps": 30, "out": "walk.json"})'],
  params: {
    ...motionGenerateParams,
    out: { type: 'string', description: '可选 .json 输出路径' },
  },
  run: (p, { out }) => {
    const clip = generateMotionClip({
      preset: str(p.preset),
      durationSec: num(p.duration),
      fps: num(p.fps),
      stride: num(p.stride),
      cadence: num(p.cadence),
      seed: num(p.seed),
    });
    const target = motionOutputPath(str(p.out), '.json', false);
    if (target) atomicWrite(target, serializeMotionClip(clip));
    out.write(`动作片段：${clip.preset} | ${clip.frames.length} 帧 | ${clip.bones.length} 骨骼 | ${clip.fps} fps\n`);
    if (target) out.write(`JSON：${target}\n`);
    return {
      data: {
        preset: clip.preset,
        duration_sec: clip.duration_sec,
        fps: clip.fps,
        frame_count: clip.frames.length,
        bone_count: clip.bones.length,
        ...(target ? { out_path: target } : {}),
        clip,
      },
    };
  },
});

defineOp({
  name: 'motion_export_bvh',
  cli: ['motion', 'export-bvh'],
  summary: '生成程序人形动作并导出标准 HIERARCHY + MOTION BVH',
  description: '使用与 motion_generate 相同的确定性采样，将弧度转换为 BVH 标准角度并原子写入 .bvh 文件。',
  examples: ['motion_export_bvh({"preset": "wave-hello", "duration": 2, "out": "wave.bvh"})'],
  params: {
    ...motionGenerateParams,
    out: { type: 'string', description: '必填 .bvh 输出路径', required: true },
  },
  run: (p, { out }) => {
    const clip = generateMotionClip({
      preset: str(p.preset),
      durationSec: num(p.duration),
      fps: num(p.fps),
      stride: num(p.stride),
      cadence: num(p.cadence),
      seed: num(p.seed),
    });
    const target = motionOutputPath(str(p.out), '.bvh', true);
    atomicWrite(target, serializeBVH(clip));
    out.write(
      `BVH：${target}\n${clip.frames.length} 帧，${clip.bones.length} 骨骼，Frame Time ${clip.frames[1]?.time_sec ?? 1 / clip.fps}s\n`,
    );
    return {
      data: {
        preset: clip.preset,
        duration_sec: clip.duration_sec,
        fps: clip.fps,
        frame_count: clip.frames.length,
        bone_count: clip.bones.length,
        out_path: target,
      },
    };
  },
});
