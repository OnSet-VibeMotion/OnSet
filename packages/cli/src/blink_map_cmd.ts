/**
 * 纯 Node + FFmpeg 帧间频闪与亮度/色度突变探针操作（media_blink_map）。
 *
 * 不加入 CompactCoreOps（经 tool_search + tool_call 按需调用，+0 B 核心 MCP 预算），
 * 产物 blink-map.json 可被 review 自动识别并透出摘要。
 */
import path from 'node:path';
import { formatFixed } from '@onset/engine/gofmt';
import * as mediaprobe from '@onset/engine/mediaprobe';
import { currentEnvironment } from './cli';
import { num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

function parseKnownCuts(raw: string): number[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed.split(',').map((part) => {
    const n = Number(part.trim());
    if (!Number.isSafeInteger(n) || n < 1) throw new ParamError(`cut_frames 包含无效帧号：${part}`);
    return n;
  });
}

defineOp({
  name: 'media_blink_map',
  cli: ['media', 'blink-map'],
  summary: '纯 Node + FFmpeg 帧间亮度/色度突变与频闪探针（区分闪白/闪黑/频闪与正常切镜）',
  description: `以单遍 FFmpeg rawvideo RGB24 流扫描视频，检测单帧闪白/闪黑、2 帧脉冲、高频交替频闪与意外跳变，并自动豁免正常单次切镜。

返回结构化指标 maxDelta、flickerFrames、flickerScore、passed，可选输出 blink-map.json 与诊断联系条带 PNG。若输出到 review 目录（如 production/review/blink-map.json），后续 review() 会自动核对 SHA-256 并透出摘要。`,
  examples: [
    'media_blink_map({"video": "scenes/scene-001/out.mp4"})',
    'media_blink_map({"video": "final.mp4", "out": "production/review/blink-map.json", "contact_strip": "production/review/blink-strip.png"})',
  ],
  params: {
    video: { type: 'string', description: '要分析的视频文件路径', required: true, positional: 0 },
    out: { type: 'string', description: '可选：blink-map.json 输出路径或目录' },
    contact_strip: { type: 'string', description: '可选：检测到闪烁帧时写出带帧号徽章的诊断联系条带 PNG 路径' },
    cut_frames: { type: 'string', description: '可选：逗号分隔的已知正常切镜帧号列表' },
    fps: { type: 'number', description: '可选：帧率覆盖值，缺省自动探测' },
    width: { type: 'integer', description: '降采样扫描宽度（像素）', default: mediaprobe.DefaultBlinkScanWidth },
  },
  run: async (p, { out, signal }) => {
    const video = str(p.video);
    const toolchain = mediaprobe.newToolchain(currentEnvironment());
    const outArg = str(p.out);
    const outPath = !outArg ? undefined : outArg.endsWith('.json') ? outArg : path.join(outArg, 'blink-map.json');
    const contactStripPath = str(p.contact_strip) || undefined;
    const knownCutFrames = parseKnownCuts(str(p.cut_frames));
    const fps = num(p.fps);

    const report = await mediaprobe.analyzeBlinkMap(video, {
      toolchain,
      fps: fps > 0 ? fps : undefined,
      scanWidth: num(p.width) || mediaprobe.DefaultBlinkScanWidth,
      knownCutFrames,
      outPath,
      contactStripPath,
      signal,
    });
    out.write(
      `频闪探针完成：${report.total_frames} 帧（${report.scan_width}×${report.scan_height}），` +
        `passed=${report.passed}，flickerScore=${formatFixed(report.flickerScore, 2)}，` +
        `maxDelta=${formatFixed(report.maxDelta, 2)}，flickerFrames=${report.flickerFrames.length}\n`,
    );
    if (report.events.length > 0) {
      for (const ev of report.events.slice(0, 5)) out.write(`  - ${ev.message}\n`);
    }
    if (outPath) out.write(`报告：${outPath}\n`);
    if (report.contactStripPath) out.write(`诊断条带：${report.contactStripPath}\n`);
    return { data: report };
  },
});
