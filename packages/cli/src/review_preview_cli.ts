/**
 * 轻量复查预览（--preview / --preview-height / --preview-out）的共享 CLI 参数与调用封装。
 * 全部标记 cliOnly: true，对 MCP Tool Schema 严格保持 +0 B 增量。
 */
import * as mediaprobe from '@onset/engine/mediaprobe';
import type { Out } from './cobra';
import { bool, num, str } from './ops/common';
import type { ParamSpec, ParamValues } from './ops/op';

export const ReviewPreviewCliParams: Record<string, ParamSpec> = {
  preview: {
    type: 'boolean',
    cliOnly: true,
    default: false,
    description: '同时导出轻量复查预览 MP4（默认 540p，H.264 / yuv420p / +faststart）',
  },
  preview_height: {
    type: 'integer',
    cliOnly: true,
    default: mediaprobe.DefaultReviewPreviewHeight,
    description: '复查预览分辨率档位：540（默认）或 720',
  },
  preview_out: {
    type: 'string',
    cliOnly: true,
    description: '复查预览 MP4 输出路径（省略时自动生成 <stem>-preview.mp4）',
  },
};

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 若启用了 --preview，则对 srcVideo 导出轻量复查预览并写入日志。 */
export async function maybeExportReviewPreview(
  toolchain: mediaprobe.Toolchain,
  srcVideo: string,
  p: ParamValues,
  out: Out,
  opts: { defaultOutDir?: string; signal?: AbortSignal } = {},
): Promise<mediaprobe.ReviewPreviewResult | null> {
  if (!bool(p.preview)) return null;
  const height = num(p.preview_height) || mediaprobe.DefaultReviewPreviewHeight;
  const explicitOut = str(p.preview_out).trim();
  const outPath = explicitOut || mediaprobe.defaultReviewPreviewPath(srcVideo, opts.defaultOutDir);
  const preview = await mediaprobe.exportReviewPreview(toolchain, srcVideo, {
    outPath,
    height,
    signal: opts.signal,
  });
  out.write(
    `复查预览：${preview.path}（${preview.width_px}x${preview.height_px}，${formatMB(preview.preview_bytes)} / 源 ${formatMB(preview.source_bytes)}）\n`,
  );
  return preview;
}
