/**
 * align_run 的自动分段规划辅助：
 * - 优先使用与当前音频 SHA-256、时长与朗读文本严格匹配的 TTS 段落报告（tts-report）
 * - 否则回退到纯 Node WAV PCM 静音谷值扫描（pcm-silence，目标 22s，15–28s）
 */
import * as align from '@onset/engine/align';
import type * as mediaprobe from '@onset/engine/mediaprobe';
import {
  type AutoChunk,
  AutoChunkMaxSeconds,
  normalizeWindowsAlignmentText,
  planTTSAutoChunks,
} from './align_run_chunks';

export interface ResolvedAlignChunkPlan {
  source: 'tts-report' | 'pcm-silence';
  reportFile?: string;
  reportSHA?: string;
  chunks: AutoChunk[];
}

export interface ResolveAlignPlanOptions {
  audio: string;
  audioSHA: string;
  scriptAlignText: string;
  modelText: string;
  actualDuration: number;
  provider: 'funasr' | 'mlx';
  chunkModeRaw: string;
  chunkSecondsRaw: number;
  chunkSecondsProvided: boolean;
  maxChunkRaw: number;
  maxChunkProvided: boolean;
  thresholdEnvRaw: string;
  chain: ReturnType<typeof mediaprobe.newToolchain>;
  signal: AbortSignal;
}

export function validateChunkOptions(opts: { chunkModeRaw: string; chunkSecondsRaw: number; maxChunkRaw: number }): {
  mode: align.ChunkMode;
  chunkSeconds: number;
  maxChunkRaw: number;
} {
  const mode = (opts.chunkModeRaw.trim() || 'auto') as align.ChunkMode;
  if (mode !== 'auto' && mode !== 'on' && mode !== 'off') {
    throw Error(`chunk 参数必须是 auto | on | off，收到 ${JSON.stringify(opts.chunkModeRaw)}`);
  }
  const chunkSeconds = opts.chunkSecondsRaw || align.DefaultChunkTargetSeconds;
  if (!Number.isFinite(chunkSeconds) || chunkSeconds < 5 || chunkSeconds > 300) {
    throw Error('chunk_seconds 必须在 5..300 秒之间');
  }
  if (
    !Number.isFinite(opts.maxChunkRaw) ||
    (opts.maxChunkRaw !== 0 && (opts.maxChunkRaw < 1 || opts.maxChunkRaw > 600))
  ) {
    throw Error('max_chunk_seconds 必须是 0 或 1..600 秒之间');
  }
  return { mode, chunkSeconds, maxChunkRaw: opts.maxChunkRaw };
}

/** 根据模式、阈值、TTS 段落报告与纯 Node PCM 静音扫描决策本次对齐的分段计划。 */
export async function resolveAlignChunkPlan(opts: ResolveAlignPlanOptions): Promise<ResolvedAlignChunkPlan | null> {
  const { mode, chunkSeconds, maxChunkRaw } = validateChunkOptions(opts);
  if (mode === 'off' || (opts.maxChunkProvided && maxChunkRaw === 0)) return null;

  const targetSeconds = opts.chunkSecondsProvided
    ? chunkSeconds
    : opts.maxChunkProvided
      ? maxChunkRaw
      : align.DefaultChunkTargetSeconds;
  const envThreshold = Number(opts.thresholdEnvRaw);
  const triggerSeconds =
    mode === 'on'
      ? 0
      : Number.isFinite(envThreshold) && envThreshold > 0
        ? envThreshold
        : align.DefaultChunkTriggerSeconds;

  if (!Number.isFinite(opts.actualDuration) || opts.actualDuration <= triggerSeconds) return null;

  const ttsMaxSeconds = opts.maxChunkProvided
    ? maxChunkRaw
    : opts.chunkSecondsProvided
      ? chunkSeconds
      : AutoChunkMaxSeconds;
  const ttsPlan = planTTSAutoChunks(
    opts.audio,
    opts.audioSHA,
    opts.scriptAlignText,
    opts.actualDuration,
    opts.provider,
    ttsMaxSeconds,
    triggerSeconds,
  );
  if (ttsPlan) {
    const withinTarget =
      opts.maxChunkProvided || ttsPlan.chunks.every((chunk) => chunk.end - chunk.start <= targetSeconds * 1.5);
    if (withinTarget) {
      return {
        source: 'tts-report',
        reportFile: ttsPlan.reportFile,
        reportSHA: ttsPlan.reportSHA,
        chunks: ttsPlan.chunks,
      };
    }
  }

  const silencePlan = await align.planSilenceChunks(opts.audio, opts.scriptAlignText, {
    mode,
    targetSeconds,
    triggerSeconds,
    decodeToWav: (src, dest) => opts.chain.decodeAnalysisWAV(src, dest, 16000, opts.signal),
  });
  if (!silencePlan) return null;

  return {
    source: 'pcm-silence',
    chunks: silencePlan.chunks.map((chunk) => ({
      index: chunk.index,
      start: chunk.startSeconds,
      end: chunk.endSeconds,
      startSample: chunk.startSample,
      endSample: chunk.endSample,
      sampleRate: chunk.sampleRate,
      text: opts.provider === 'funasr' ? normalizeWindowsAlignmentText(chunk.text) : chunk.text,
    })),
  };
}
