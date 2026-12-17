/**
 * 纯 Node + FFmpeg 切点三联幽灵叠影检查表（review_seams / onset review seams）。
 *
 * 不加入 CompactCoreOps（经 tool_search + tool_call 按需调用，+0 B 顶层 MCP Schema 增量）。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as beat from '@onset/engine/beat';
import { formatFixed } from '@onset/engine/gofmt';
import * as mediaprobe from '@onset/engine/mediaprobe';
import * as review from '@onset/engine/review';
import * as scene from '@onset/engine/scene';
import * as schedule from '@onset/engine/schedule';
import { currentEnvironment } from './cli';
import { inProject } from './deliverables';
import { bool, num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

function parseFrameList(raw: string): number[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed.split(',').map((part) => {
    const token = part.trim();
    const n = Number(token);
    if (!token || !Number.isSafeInteger(n) || n < 0) {
      throw new ParamError(`frames 包含无效帧号：${part}`);
    }
    return n;
  });
}

/** 未显式传 --frames 时，尝试从项目内镜头目录或卡点计划自动推导切点帧号。 */
function autoDetectProjectCuts(root: string, explicitScenes: string, fps: number): number[] {
  const project = inProject(root);
  const candidateScenes = explicitScenes.trim() || path.join(root, 'scenes');
  if (candidateScenes && fs.existsSync(candidateScenes) && fs.statSync(candidateScenes).isDirectory()) {
    const planned = schedule.plan(candidateScenes, project ? root : undefined);
    const segments = review.reviewSegments(planned, fps);
    if (segments.length >= 2) {
      const cuts: number[] = [];
      let cursor = 0;
      for (let i = 0; i < segments.length - 1; i++) {
        cursor += segments[i]!.frames;
        if (cursor > 0) cuts.push(cursor);
      }
      if (cuts.length > 0) return cuts;
    }
  }
  if (beat.enabled(root)) {
    try {
      const grid = beat.loadGrid(root);
      const plan = beat.loadPlan(root);
      const segments = beat.layout(grid, plan, fps);
      const cuts = segments
        .slice(1)
        .map((s) => s.startFrame)
        .filter((f) => f > 0);
      if (cuts.length > 0) return cuts;
    } catch {
      // 未生成确认网格或分镜计划时交给下方提示
    }
  }
  return [];
}

function defaultOutPath(root: string, video: string, isBoard: boolean): string {
  const filename = isBoard ? 'overview-board.png' : 'seam-sheet.png';
  if (inProject(root)) {
    return path.join(root, 'production', 'review', filename);
  }
  const parsed = path.parse(video);
  return path.join(parsed.dir || '.', `${parsed.name}-${isBoard ? 'board' : 'seams'}.png`);
}

defineOp({
  name: 'review_seams',
  cli: ['review', 'seams'],
  summary: '切点三联幽灵叠影表（k-1 | 50% 叠影 | k）与时间轴总览联系表',
  description: `使用纯 Node + FFmpeg（零 Python / 零 Pillow）对视频切点逐一生成 3 列带标签联系表 PNG：
  [切点前尾帧 k-1 | 50% 幽灵叠影 (blend=all_mode=average) | 切点后首帧 k]
并输出每处切点的 RGB 均值差、RMS 差与变化像素占比，供肉眼与视觉验收快速核对对位硬切、动量续切与遮挡划切。

开启 "board": true 时改为生成时间轴总览联系表 PNG（最多 4 列），可显式指定帧号或省略 frames 自动均匀采样。
在项目目录内省略 frames 时会自动从 scenes/ 镜头计划或卡点分镜推导切点帧号。`,
  examples: [
    'review_seams({"video": "production/audio/candidate.mp4", "frames": "120,240,360", "out": "production/review/seam-sheet.png"})',
    'review_seams({"video": "production/audio/candidate.mp4", "board": true, "out": "production/review/overview-board.png"})',
  ],
  params: {
    video: { type: 'string', description: '要检查的视频路径', required: true, positional: 0 },
    frames: {
      type: 'string',
      description: '逗号分隔的切点帧号（seam 模式）或采样帧号（board 模式）；项目内省略时自动推导切点',
    },
    board: { type: 'boolean', description: '输出时间轴总览联系表（最多 4 列）而非切点三联叠影表', default: false },
    out: { type: 'string', description: '输出 PNG 路径；省略时写到 production/review/ 或视频同目录' },
    columns: { type: 'integer', description: 'board 模式列数（1–4，0 表示自动）', default: 0 },
    sample_count: {
      type: 'integer',
      description: 'board 模式未传 frames 时的自动采样帧数',
      default: mediaprobe.DefaultBoardSampleCount,
    },
    tile_width: {
      type: 'integer',
      description: '单格缩略图宽度（像素）',
      default: mediaprobe.DefaultSeamTileWidth,
    },
    fps: { type: 'number', description: '可选帧率覆盖值；省略时从视频流或 frame.md 读取', default: 0 },
    scenes: { type: 'string', description: '可选镜头目录，用于自动推导项目切点（缺省为项目 scenes/）' },
    project_root: { type: 'string', description: '项目根目录', default: '.' },
  },
  run: (p, { out }) => {
    const video = str(p.video);
    const root = str(p.project_root) || '.';
    const isBoard = bool(p.board);
    const toolchain = mediaprobe.newToolchain(currentEnvironment());

    let fps = num(p.fps);
    if (fps <= 0) {
      try {
        fps = scene.canvasOf(root, 'frame.md').fps;
      } catch {
        fps = 0;
      }
    }

    let frames = parseFrameList(str(p.frames));
    if (!isBoard && frames.length === 0) {
      const probed = toolchain.probe(video);
      const probeFps = fps > 0 ? fps : probed.video ? mediaprobe.videoFPS(probed.video) : 0;
      frames = autoDetectProjectCuts(root, str(p.scenes), probeFps);
      if (frames.length === 0) {
        throw new ParamError(
          '未提供 frames 且当前目录未检测到多镜头切点：请传入逗号分隔的 frames（如 "120,240"），或传 board: true 生成总览表',
        );
      }
    }

    const explicitOut = str(p.out).trim();
    const outPath = explicitOut || defaultOutPath(root, video, isBoard);
    const allowedRoot = !explicitOut && inProject(root) ? root : undefined;
    const cols = num(p.columns);

    const report = mediaprobe.buildSeamSheet(video, {
      frames: frames.length > 0 ? frames : undefined,
      board: isBoard,
      outPath,
      allowedRoot,
      tileWidth: num(p.tile_width) || mediaprobe.DefaultSeamTileWidth,
      columns: cols > 0 ? cols : undefined,
      sampleCount: num(p.sample_count) || mediaprobe.DefaultBoardSampleCount,
      fps: fps > 0 ? fps : undefined,
      toolchain,
    });

    if (report.mode === 'board') {
      out.write(
        `时间轴总览表已生成：${report.outPath}（${report.width}×${report.height}，${report.columns} 列 × ${report.rows} 行，共 ${report.frames.length} 帧）\n`,
      );
    } else {
      out.write(
        `切点三联叠影表已生成：${report.outPath}（${report.width}×${report.height}，${report.seams.length} 处切点）\n`,
      );
      for (const s of report.seams) {
        out.write(
          `  切点 F${s.cutFrame}（${formatFixed(s.cutSeconds, 3)}s）：k-1=F${s.prevFrame} | k=F${s.nextFrame}，均值差 ${formatFixed(s.meanAbsDiff, 1)}（变化像素 ${formatFixed(s.changedPixelRatio * 100, 1)}%）\n`,
        );
      }
    }
    return { data: report };
  },
});
