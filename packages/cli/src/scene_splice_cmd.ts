/**
 * CLI-only incremental MP4 frame-range splice command (`onset scene splice`).
 * Scopes: ['cli'] only (+0 B compact MCP core delta).
 */
import path from 'node:path';
import { formatFixed } from '@onset/engine/gofmt';
import { parseFrameRange, spliceMp4Range } from '@onset/engine/scene';
import { currentEnvironment } from './cli';
import { str } from './ops/common';
import { defineOp } from './ops/op';

/** Called once from scene_repair.ts; preserves +0 B compact MCP core delta. */
export function registerSceneSpliceCommands(): void {
  defineOp({
    name: 'scene_splice',
    cli: ['scene', 'splice'],
    scopes: ['cli'],
    summary: '无损替换已有 MP4 中指定帧区间 [startFrame:endFrame) 并校验总帧数与音画对齐',
    description:
      '基于 FFmpeg 分段裁剪与无损 concat demuxer，仅替换底片 base.mp4 中左闭右开帧区间 [startFrame, endFrame) 对应的画面，' +
      '绝不使用 -shortest 或 apad 掩盖漂移。拼接前核验分辨率、帧率与补丁帧数精确匹配，落盘前对临时产物复验总帧数、帧率、音轨时长与完整解码。',
    examples: ['scene_splice({"base": "base.mp4", "patch": "patch.mp4", "range": "30:60", "out": "out.mp4"})'],
    params: {
      base: { type: 'string', description: '原始底片 MP4 路径', required: true, positional: 0 },
      patch: { type: 'string', description: '仅包含修改帧区间的补丁 MP4 路径', required: true },
      range: {
        type: 'string',
        description: '要替换的左闭右开帧区间 startFrame:endFrame（例如 30:60）',
        required: true,
      },
      out: { type: 'string', description: '拼接后输出 MP4 路径', required: true },
    },
    run: async (p, { out, signal }) => {
      const range = parseFrameRange(str(p.range));
      const basePath = path.resolve(str(p.base));
      const patchPath = path.resolve(str(p.patch));
      const outPath = path.resolve(str(p.out));
      const result = await spliceMp4Range({
        basePath,
        patchPath,
        range,
        outPath,
        env: currentEnvironment(),
        signal,
      });
      out.write(
        `无损帧区间拼接完成：${result.outPath} | 帧数 ${result.totalFrames} | FPS ${formatFixed(result.fps, 3)} | ` +
          `替换 [${range.startFrame}, ${range.endFrame}) (${result.plan.changedFrameCount}f) | ` +
          `音画偏差 ${formatFixed(result.avDeltaSec, 4)}s\n`,
      );
      return { data: result };
    },
  });
}
