/**
 * 纯 Node + FFmpeg 方向运动拖影验证探针操作（media_smear_probe）。
 *
 * 不加入 CompactCoreOps（经 tool_search + tool_call 按需调用，+0 B 顶层 MCP Schema 预算）。
 */
import path from 'node:path';
import { formatFixed } from '@onset/engine/gofmt';
import * as mediaprobe from '@onset/engine/mediaprobe';
import { currentEnvironment } from './cli';
import { bool, num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

defineOp({
  name: 'media_smear_probe',
  cli: ['media', 'smear-probe'],
  summary: '纯 Node + FFmpeg 高速运动方向拖影探针（区分锐利频闪与真实方向运动模糊）',
  description: `以单遍 FFmpeg rawvideo 灰度流分析高速运动帧：通过块匹配与双角方向张量估算帧间主导光流方向，并在变化像素区域量测沿运动方向与垂直运动方向的 Sobel 梯度能量比（smear_ratio = along_motion / cross_motion）。

高速帧 smear_ratio >= 0.85 判为锐利频闪（strobing），< 0.78 判为真实方向运动模糊（blurred）。可配合 scene_encode() 的 motion_blur 参数做渲染前后对比验收。`,
  examples: [
    'media_smear_probe({"video": "scenes/scene-001/out.mp4"})',
    'media_smear_probe({"video": "scenes/scene-001/out.mp4", "out": "production/review/smear-probe.json", "strict": true})',
  ],
  params: {
    video: { type: 'string', description: '要分析的视频文件路径', required: true, positional: 0 },
    out: { type: 'string', description: '可选：smear-probe.json 输出路径或目录' },
    fps: { type: 'number', description: '可选：帧率覆盖值，缺省自动探测' },
    width: { type: 'integer', description: '降采样扫描宽度（像素）', default: mediaprobe.DefaultSmearScanWidth },
    strobing_threshold: {
      type: 'number',
      description: '判定高速锐利频闪的 smear_ratio 下限（默认 0.85）',
      default: mediaprobe.DefaultSmearStrobingThreshold,
    },
    blurred_threshold: {
      type: 'number',
      description: '判定真实方向运动模糊的 smear_ratio 上限（默认 0.78）',
      default: mediaprobe.DefaultSmearBlurredThreshold,
    },
    strict: { type: 'boolean', description: '检测到高速频闪（passed=false）时以非零退出码失败', default: false },
  },
  run: async (p, { out, signal }) => {
    const video = str(p.video);
    const strobingThreshold =
      p.strobing_threshold === undefined ? mediaprobe.DefaultSmearStrobingThreshold : num(p.strobing_threshold);
    const blurredThreshold =
      p.blurred_threshold === undefined ? mediaprobe.DefaultSmearBlurredThreshold : num(p.blurred_threshold);
    if (!(blurredThreshold > 0 && strobingThreshold > blurredThreshold)) {
      throw new ParamError('参数无效：必须满足 0 < blurred_threshold < strobing_threshold');
    }
    const toolchain = mediaprobe.newToolchain(currentEnvironment());
    const outArg = str(p.out);
    const outPath = !outArg ? undefined : outArg.endsWith('.json') ? outArg : path.join(outArg, 'smear-probe.json');
    const fps = num(p.fps);

    const report = await mediaprobe.analyzeDirectionalSmear(toolchain, {
      video,
      fps: fps > 0 ? fps : undefined,
      scanWidth: num(p.width) || mediaprobe.DefaultSmearScanWidth,
      strobingThreshold,
      blurredThreshold,
      outPath,
      signal,
    });
    const s = report.summary;
    const medianText = s.median_smear_ratio !== null ? formatFixed(s.median_smear_ratio, 3) : 'n/a';
    const meanText = s.mean_smear_ratio !== null ? formatFixed(s.mean_smear_ratio, 3) : 'n/a';
    out.write(
      `方向拖影探针完成：${s.total_frames} 帧（高速帧 ${s.high_motion_frames}），verdict=${s.verdict}，` +
        `passed=${report.passed}，median_smear_ratio=${medianText}，mean_smear_ratio=${meanText}，` +
        `blurred=${s.blurred_frames}/strobing=${s.strobing_frames}\n`,
    );
    if (outPath) out.write(`报告：${outPath}\n`);
    if (bool(p.strict) && !report.passed) {
      const reasons: string[] = [];
      if (s.median_smear_ratio !== null && s.median_smear_ratio >= strobingThreshold) {
        reasons.push(`median_smear_ratio=${medianText} >= ${strobingThreshold}`);
      }
      if (s.strobing_ratio >= 0.5) {
        reasons.push(`strobing_ratio=${formatFixed(s.strobing_ratio, 3)} >= 0.500`);
      }
      const detail = reasons.length > 0 ? reasons.join('，') : `verdict=${s.verdict}`;
      throw new Error(`方向拖影探针未通过：高速运动帧呈现锐利频闪（${detail}）`);
    }
    return { data: report };
  },
});
