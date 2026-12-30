/**
 * synthesize() 的参数校验、静音片准备与参数辅助函数。
 */
import path from 'node:path';
import { TTSProviders } from '../config/providers';
import type { newToolchain } from '../mediaprobe';
import { parseChunkIndexSelection } from './chunk_cache';
import type { SynthesisOptions } from './synthesis';

export function validateSynthesisOptions(
  opts: SynthesisOptions,
  limits: { maxParagraphPauseMs: number; maxChapterPauseMs: number },
): void {
  if (!TTSProviders.some((p) => p.id === opts.provider))
    throw new Error(`配音服务 ${opts.provider} 不由内置合成器处理，请调用该插件登记的配音工具`);
  if (!opts.text.trim()) throw new Error('配音文稿不能为空');
  if (opts.text.includes('\0')) throw new Error('配音文稿不能包含 NUL');
  if (path.extname(opts.output).toLowerCase() !== '.wav') throw new Error('output 必须是 .wav 文件');
  if (opts.speed !== undefined) {
    let min = 0.5,
      max = 2;
    if (opts.provider === 'tencent') {
      min = -2;
      max = 6;
    } else if (opts.provider === 'elevenlabs') {
      min = 0.7;
      max = 1.2;
    }
    if (!Number.isFinite(opts.speed) || opts.speed < min || opts.speed > max)
      throw new Error(`speed 必须在 ${min}..${max} 之间`);
    if (opts.provider === 'breeze' || opts.provider === 'mlx')
      throw new Error('本地配音模型不支持 speed，请用 instruction 指导语速');
  }
  if (opts.paragraphPauseMs !== undefined) {
    if (
      !Number.isFinite(opts.paragraphPauseMs) ||
      opts.paragraphPauseMs < 0 ||
      opts.paragraphPauseMs > limits.maxParagraphPauseMs
    ) {
      throw new Error(`paragraph_pause_ms 必须在 0..${limits.maxParagraphPauseMs} 之间`);
    }
  }
  if (opts.chapterPauseMs !== undefined) {
    if (
      !Number.isFinite(opts.chapterPauseMs) ||
      opts.chapterPauseMs < 0 ||
      opts.chapterPauseMs > limits.maxChapterPauseMs
    ) {
      throw new Error(`chapter_pause_ms 必须在 0..${limits.maxChapterPauseMs} 之间`);
    }
  }
  if (opts.maxChunkChars !== undefined && (!Number.isInteger(opts.maxChunkChars) || opts.maxChunkChars < 0))
    throw new Error('maxChunkChars 必须是非负整数');
  if (opts.reSynthChunks !== undefined) parseChunkIndexSelection(opts.reSynthChunks);
  if (opts.instruction && !['breeze', 'bailian', 'mlx'].includes(opts.provider))
    throw new Error(`${opts.provider} 不支持 instruction`);
  if (opts.pronunciation?.length && opts.provider !== 'minimax')
    throw new Error('pronunciation 只适用于 MiniMax；其他服务请用终稿的朗读标记');
  if (opts.ssml && opts.provider !== 'bailian') throw new Error('ssml 只适用于百炼');
}

export async function preparePauseWavs(
  tc: ReturnType<typeof newToolchain>,
  work: string,
  chunks: readonly { pauseAfterMs: number }[],
  signal?: AbortSignal,
): Promise<Map<number, { rel: string; duration: number }>> {
  const pauseCache = new Map<number, { rel: string; duration: number }>();
  for (const chunk of chunks) {
    if (chunk.pauseAfterMs <= 0 || pauseCache.has(chunk.pauseAfterMs)) continue;
    const pauseSamples = Math.max(1, Math.round((chunk.pauseAfterMs / 1000) * 48000));
    const rel = `pause-${chunk.pauseAfterMs}ms.wav`;
    await tc.transcode(
      path.join(work, rel),
      [
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=48000:cl=stereo',
        '-af',
        `atrim=end_sample=${pauseSamples}`,
        '-vn',
        '-ac',
        '2',
        '-ar',
        '48000',
        '-c:a',
        'pcm_s16le',
      ],
      signal,
    );
    pauseCache.set(chunk.pauseAfterMs, { rel, duration: pauseSamples / 48000 });
  }
  return pauseCache;
}
