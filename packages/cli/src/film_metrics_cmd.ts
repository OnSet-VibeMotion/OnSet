/**
 * 纯 Node + FFmpeg rawvideo 单遍渲染后视觉指标探针操作（media_film_metrics）。
 *
 * 不加入 CompactCoreOps（经 tool_search + tool_call 按需调用，+0 B 核心 MCP 预算），
 * 产物 film-metrics.json 可被 review 自动识别并透出摘要。
 */
import fs from 'node:fs';
import path from 'node:path';
import { formatFixed } from '@onset/engine/gofmt';
import * as mediaprobe from '@onset/engine/mediaprobe';
import * as review from '@onset/engine/review';
import * as scene from '@onset/engine/scene';
import * as schedule from '@onset/engine/schedule';
import { currentEnvironment } from './cli';
import { inProject } from './deliverables';
import { num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

function parseCutFrames(raw: string): mediaprobe.CutBoundaryInput[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) throw new ParamError('cut_frames JSON 必须是数组');
    return parsed.map((item, idx) => {
      if (typeof item === 'number' && Number.isSafeInteger(item) && item > 0) return { frame: item };
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const obj = item as Record<string, unknown>;
        if (typeof obj.frame !== 'number' || !Number.isSafeInteger(obj.frame) || obj.frame < 1) {
          throw new ParamError(`cut_frames[${idx}].frame 必须是正整数`);
        }
        return {
          frame: obj.frame,
          ...(typeof obj.from === 'string' ? { from: obj.from } : {}),
          ...(typeof obj.to === 'string' ? { to: obj.to } : {}),
        };
      }
      throw new ParamError(`cut_frames[${idx}] 必须是正整数或含 frame 字段的对象`);
    });
  }
  return trimmed.split(',').map((part) => {
    const n = Number(part.trim());
    if (!Number.isSafeInteger(n) || n < 1) throw new ParamError(`cut_frames 包含无效帧号：${part}`);
    return { frame: n };
  });
}

function parseAttentionHolds(raw: string): mediaprobe.AttentionHoldRange[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) throw new ParamError('attention_holds JSON 必须是区间数组');
    return parsed.map((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new ParamError(`attention_holds[${idx}] 必须是对象`);
      }
      const obj = item as Record<string, unknown>;
      const start = obj.start_frame;
      const end = obj.end_frame;
      if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0) {
        throw new ParamError(`attention_holds[${idx}].start_frame 必须是非负整数`);
      }
      if (typeof end !== 'number' || !Number.isSafeInteger(end) || end < start) {
        throw new ParamError(`attention_holds[${idx}].end_frame 必须是 ≥ start_frame 的整数`);
      }
      return {
        start_frame: start,
        end_frame: end,
        ...(typeof obj.scene_id === 'string' ? { scene_id: obj.scene_id } : {}),
        ...(typeof obj.reason === 'string' ? { reason: obj.reason } : {}),
      };
    });
  }
  return trimmed.split(',').map((token) => {
    const [a, b] = token.trim().split(':').map(Number);
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < a) {
      throw new ParamError(`attention_holds 区间格式应为 start:end（如 30:45），收到 ${token}`);
    }
    return { start_frame: a, end_frame: b };
  });
}

function cutsFromScenesDir(sceneDir: string, rootDir: string, fps: number): mediaprobe.CutBoundaryInput[] {
  const planned = schedule.plan(sceneDir, inProject(rootDir) ? rootDir : undefined);
  const segments = review.reviewSegments(planned, fps);
  const cuts: mediaprobe.CutBoundaryInput[] = [];
  let cursor = 0;
  for (let i = 0; i + 1 < segments.length; i++) {
    cursor += segments[i]!.frames;
    cuts.push({ frame: cursor, from: segments[i]!.id, to: segments[i + 1]!.id });
  }
  return cuts;
}

defineOp({
  name: 'media_film_metrics',
  cli: ['media', 'film-metrics'],
  summary: '纯 Node + FFmpeg 单遍成片视觉指标探针（静止帧、闪白/黑场、暗角、清晰度、切点运动连续性）',
  description: `以单遍 FFmpeg rawvideo 灰度流分析视频视觉指标并落盘为 film-metrics.json（零 Python/OpenCV 依赖）：

  静止帧占比     相邻帧灰度 MAD < 0.35，支持通过 attention_holds 区分刻意停留与意外卡顿
  闪白与黑场占比 帧均亮度 > 230（闪白）与 < 8（黑场）占比
  四角暗角比     四角 12%×12% 区域均值 / 中心 30%×30% 区域均值
  边缘与中心聚焦 轻量 Sobel 边缘密度、Laplacian 梯度方差与中心聚焦比
  切点运动连续性 内部切点前 2 帧与后 2 帧平均帧差比值（传入 scenes 或 cut_frames 时计算）

若输出到 review 目录（如 production/review/film-metrics.json），后续 review() 会自动核对 SHA-256 并透出摘要。`,
  examples: [
    'media_film_metrics({"video": "production/audio/candidate.mp4", "scenes": "scenes/", "out": "production/review/film-metrics.json"})',
    'media_film_metrics({"video": "final.mp4", "cut_frames": "30,90", "attention_holds": "45:60"})',
  ],
  params: {
    video: { type: 'string', description: '要分析的视频文件路径', required: true, positional: 0 },
    project_root: { type: 'string', description: '项目根目录，缺省为当前目录' },
    scenes: { type: 'string', description: '镜头目录（如 scenes/），自动推导内部切点列表' },
    cut_frames: { type: 'string', description: '手动指定内部切点帧号（逗号分隔或 JSON 数组）' },
    attention_holds: {
      type: 'string',
      description: '有意停留区间（start:end 逗号分隔或 JSON 数组），用于区分刻意 attention_hold',
    },
    out: { type: 'string', description: 'film-metrics.json 输出路径或目录；缺省写到视频同目录' },
    fps: { type: 'number', description: '帧率覆盖值；缺省自动探测或从 frame.md 读取' },
    width: { type: 'integer', description: '降采样扫描宽度（像素）', default: mediaprobe.DefaultFilmMetricsWidth },
  },
  run: async (p, { out, signal }) => {
    const video = str(p.video);
    const rootDir = str(p.project_root) || '.';
    const toolchain = mediaprobe.newToolchain(currentEnvironment());
    let fps = num(p.fps);
    if (!(fps > 0) && fs.existsSync(path.join(rootDir, 'frame.md'))) {
      try {
        fps = scene.canvasOf(rootDir, 'frame.md').fps;
      } catch {
        // 退回由视频流自身探测帧率
      }
    }
    let cuts = parseCutFrames(str(p.cut_frames));
    const sceneDir = str(p.scenes);
    if (cuts.length === 0 && sceneDir) {
      let resolvedFps = fps;
      if (!(resolvedFps > 0)) {
        const media = toolchain.probe(video);
        if (media.video) resolvedFps = mediaprobe.videoFPS(media.video);
      }
      if (!(resolvedFps > 0)) throw new Error('解析 scenes 目录需要有效帧率，请传 fps 或提供 frame.md');
      cuts = cutsFromScenesDir(sceneDir, rootDir, resolvedFps);
    }
    const attentionHolds = parseAttentionHolds(str(p.attention_holds));
    const outArg = str(p.out);
    const outPath = !outArg
      ? path.join(path.dirname(path.resolve(video)), 'film-metrics.json')
      : outArg.endsWith('.json')
        ? outArg
        : path.join(outArg, 'film-metrics.json');

    const report = await mediaprobe.runFilmMetrics(toolchain, {
      video,
      fps: fps > 0 ? fps : undefined,
      scanWidth: num(p.width) || mediaprobe.DefaultFilmMetricsWidth,
      cuts,
      attentionHolds,
      outPath,
      signal,
    });
    const s = report.summary;
    out.write(
      `视觉指标完成：${report.total_frames} 帧（${report.scan_width}×${report.scan_height}），` +
        `静止 ${formatFixed(s.held_frame_ratio * 100, 1)}%（非刻意 ${formatFixed(s.unintentional_held_ratio * 100, 1)}%），` +
        `闪白 ${formatFixed(s.flash_ratio * 100, 1)}%，黑场 ${formatFixed(s.blackout_ratio * 100, 1)}%，` +
        `暗角比 ${formatFixed(s.vignette_ratio, 3)}，边缘密度 ${formatFixed(s.edge_density, 3)}，中心聚焦 ${formatFixed(s.center_focus_ratio, 2)}\n`,
    );
    if (report.cut_continuity.length > 0) {
      out.write(
        `切点运动连续性：${report.cut_continuity.length} 处（突兀 ${s.abrupt_cut_count ?? 0} 处，平均连续性 ${formatFixed(s.mean_cut_continuity ?? 1, 3)}）\n`,
      );
    }
    out.write(`报告：${outPath}\n`);
    return { data: { ...report, report_path: outPath } };
  },
});
