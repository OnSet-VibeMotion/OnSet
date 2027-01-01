/** CLI-only zero-GPU 2.5D story compiler. Stays out of the compact MCP core. */
import fs from 'node:fs';
import path from 'node:path';
import * as story25d from '@onset/engine/story25d';
import { defineGroup } from './ops/cli';
import { bool, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

defineGroup({
  path: ['story25d'],
  summary: '零 GPU 的 2.5D 预计算关节故事编译',
  description:
    '把预计算的 2D/2.5D 关节、视线、姿态、视差背景层和多轨拟音/环境声编成确定性的 Canvas2D HyperFrames 场景包。不生成程序化 3D 网格，也不调用 GPU。compile 落盘，validate 检查源文档或已编译目录。',
});

function readJson(file: string): unknown {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile())
    throw new ParamError('输入必须是 JSON 文件或已编译目录');
  const body = fs.readFileSync(resolved, 'utf8');
  if (Buffer.byteLength(body) > 8 * 1024 * 1024) throw new ParamError('输入不能超过 8 MiB');
  try {
    return JSON.parse(body) as unknown;
  } catch (error) {
    throw new ParamError(`输入不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
}

defineOp({
  name: 'story_compile',
  cli: ['story25d', 'compile'],
  summary: '把预计算关节故事编译成 Canvas2D HyperFrames 场景包',
  description:
    '读取角色关节、手势、视线、姿态、视差层和 foley/ambience 多轨提示，写出 index.html、scene.json、joint-tracks.json 与 audio-cues.json。--blender-bones 额外写出骨骼 JSON。相同输入逐字节相同，且不使用 GPU。',
  examples: ['story_compile({"input": "story.json", "out": "story25d", "blender_bones": true})'],
  scopes: ['cli'],
  params: {
    input: { type: 'string', description: 'story25d 源 JSON', required: true, positional: 0 },
    out: { type: 'string', description: '场景包输出目录', required: true },
    blender_bones: { type: 'boolean', description: '额外写出 blender-bones.json', default: false },
  },
  run: (p, { out }) => {
    try {
      const result = story25d.compileStory25d(readJson(str(p.input)), {
        outDir: path.resolve(str(p.out)),
        blenderBones: bool(p.blender_bones),
      });
      out.write(
        `场景：${result.htmlPath}\n关节：${result.jointsPath}\n音轨：${result.audioTracks.join(', ') || '无'}\n`,
      );
      if (result.blenderPath) out.write(`骨骼：${result.blenderPath}\n`);
      out.write(`帧数 ${result.frameCount}，zero_gpu=true\n`);
      return { data: result };
    } catch (error) {
      if (error instanceof ParamError) throw error;
      throw new ParamError(error instanceof Error ? error.message : String(error));
    }
  },
});

defineOp({
  name: 'story_validate',
  cli: ['story25d', 'validate'],
  summary: '校验 story25d 源文档或已编译场景包',
  description:
    '传入 JSON 时检查 fps、时长、角色关节、视差层和多轨提示是否能编译。传入目录时检查 index.html 的 HyperFrames 根节点、scene.json、joint-tracks.json 与 audio-cues.json 是否成套。失败时退出码为 1，并列出问题。',
  examples: ['story_validate({"input": "story.json"})', 'story_validate({"input": "story25d"})'],
  scopes: ['cli'],
  params: {
    input: { type: 'string', description: '源 JSON 文件，或 compile 写出的目录', required: true, positional: 0 },
  },
  run: (p, { out }) => {
    const resolved = path.resolve(str(p.input));
    if (!fs.existsSync(resolved)) throw new ParamError(`找不到输入：${resolved}`);
    if (fs.statSync(resolved).isDirectory()) {
      const result = story25d.validateStory25dBundle(resolved);
      if (!result.ok) throw new ParamError(result.errors.join('\n'));
      out.write(`story25d 场景包通过：${resolved}\n`);
      return { data: { ok: true, kind: 'bundle', errors: [] } };
    }
    const parsed = story25d.validateStory25d(readJson(resolved));
    if (!parsed.ok) throw new ParamError(parsed.errors.join('\n'));
    out.write(
      `story25d 文档通过：${parsed.document.characters.length} 个角色，${parsed.document.layers.length} 层，${parsed.document.audio.length} 条声音\n`,
    );
    return {
      data: {
        ok: true,
        kind: 'document',
        characters: parsed.document.characters.map((character) => character.id),
        layers: parsed.document.layers.map((layer) => layer.id),
        audioTracks: [...new Set(parsed.document.audio.map((cue) => cue.track))].sort(),
        errors: [],
      },
    };
  },
});
