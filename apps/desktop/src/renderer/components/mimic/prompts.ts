import type { MimicProbeResult } from './types';

export type MimicPromptMode = 'clone' | 'rewrite';

export function mimicPrompt(result: MimicProbeResult, mode: MimicPromptMode): string {
  const task =
    mode === 'clone'
      ? '请按下面的分层拉片文档 1:1 复刻参考视频的视觉语言、镜头节奏、版式与动效。保留原文案结构；不要复制参考片里的人脸、商标、水印或原始图像素材。'
      : '请按下面的分层拉片文档换词重拍：保持视觉语言、镜头节奏、版式与动效，把文案替换为我接下来提供的新内容。先问我新文案，不要复制参考片里的人脸、商标、水印或原始图像素材。';
  return `${task}\n\nMimic 分析 ID：${result.runId}\n参考文件：${result.dna.source.filename}\n\n以下是 VIDEO.md：\n\n${result.videoMd}`;
}
