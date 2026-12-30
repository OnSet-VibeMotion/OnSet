/** 配音的宿主边界：模型只给创作参数，工具参数、音色引用、转换与产物由 OnSet 管理。 */
import fs from 'node:fs';
import path from 'node:path';
import { TTSProviders } from '../config/providers';
import { marshalIndent } from '../gojson';
import { newToolchain } from '../mediaprobe';
import { MissingError } from '../prereq';
import { modelReady } from '../toolinstall';
import { generateTake } from './adapters';
import { normalizeBreezeText } from './breeze_text';
import {
  computeChunkCacheKey,
  parseChunkIndexSelection,
  planSynthesisChunks,
  readCachedChunk,
  sha256File,
  writeCachedChunk,
} from './chunk_cache';
import { designStatus } from './design';
import { defaultDir } from './dir';
import { defaultName, get } from './library';
import type { PronunciationDictionary } from './pronunciation';
import { preparePauseWavs, validateSynthesisOptions } from './synthesis_helpers';
import { normalizeSegmentAudio, SegmentTailFadeSeconds, type TailInspection } from './tail';
import { canStitchAsPcm16, DefaultStitchFadeMs, stitchPcm16Wavs } from './wav_stitch';

export { SegmentTailFadeSeconds };

/** 多段配音（单换行分段）默认在段落之间插入的静音停顿（毫秒）。 */
export const DefaultParagraphPauseMs = 650;
/** 章节（空行 `\n\n` 分隔）之间默认插入的静音停顿（毫秒）。 */
export const DefaultChapterPauseMs = 1300;
/** 段间静音停顿上限（毫秒）。 */
export const MaxParagraphPauseMs = 3000;
/** 章间静音停顿上限（毫秒）。 */
export const MaxChapterPauseMs = 5000;

export interface SynthesisOptions {
  provider: string;
  text: string;
  /** Breeze 为库里的名字；其他服务为 voice ID。Breeze 留空使用默认音色。 */
  voice?: string;
  output: string;
  /** 倍率；腾讯使用自己的 -2..6 刻度。两个本地模型通过 instruction 指导语速。 */
  speed?: number;
  instruction?: string;
  pronunciation?: string[];
  /** 可选发音词典（仅改送入 TTS 的朗读文本，报告与字幕保留 display 原文）。 */
  pronunciationDict?: PronunciationDictionary | null;
  ssml?: boolean;
  /** 段落（单换行）之间插入的静音停顿毫秒数；缺省为 DefaultParagraphPauseMs（650），0 表示关闭分段补静音。 */
  paragraphPauseMs?: number;
  /** 章节（空行 `\n\n`）之间插入的静音停顿毫秒数；缺省为 DefaultChapterPauseMs（1300，paragraphPauseMs=0 且未显式指定时跟随关闭）。 */
  chapterPauseMs?: number;
  /** 单块字符上限（Breeze 默认 180；0 关闭段内切分）。 */
  maxChunkChars?: number;
  /** 可选分块缓存目录，用于中断后断点续传。 */
  cacheDir?: string;
  /** true 时跳过读取缓存（仍可写入缓存供后续续传）。 */
  noCache?: boolean;
  /** 指定仅重合成的 1-based 分块编号，其余分块命中缓存时直接复用。 */
  reSynthChunks?: number[];
  env: Record<string, string>;
  signal?: AbortSignal;
  progress?: (message: string) => void;
}

export interface SynthesisResult {
  provider: string;
  voice: string;
  audio: string;
  report: string;
  sources: string;
  duration_seconds: number;
  alignment?: string;
  warnings?: string[];
  chunks_total?: number;
  chunks_cached?: number;
  chunks_synthesized?: number;
  pronunciation_rules_applied?: number;
}

const json = (file: string, value: unknown) => fs.writeFileSync(file, marshalIndent(value) + '\n');
const roundSec = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/** 不覆盖任何已有 take；原始音频、服务响应、文本与参数保存在同名 .tts 目录。 */
export async function synthesize(opts: SynthesisOptions): Promise<SynthesisResult> {
  validateSynthesisOptions(opts, {
    maxParagraphPauseMs: MaxParagraphPauseMs,
    maxChapterPauseMs: MaxChapterPauseMs,
  });
  opts.signal?.throwIfAborted();
  const provider = TTSProviders.find((p) => p.id === opts.provider)!;
  const output = path.resolve(opts.output);
  const sources = output.slice(0, -4) + '.tts';
  if (fs.existsSync(output) || fs.existsSync(sources))
    throw new Error('配音产物已存在，请使用新的版本文件名：' + output);
  let voice = opts.voice?.trim() ?? '';
  let reference: ReturnType<typeof get> | undefined;
  if (provider.id === 'breeze') {
    const root = defaultDir(opts.env);
    if (!root) throw new Error('无法确定音色库目录');
    voice ||= defaultName(root);
    if (!voice) throw new Error('还没有默认音色，请在音色页设计或保存一个声音，再用 voice_list() 选择');
    reference = get(root, voice);
    const status = designStatus(opts.env);
    if (!status.ready) throw new MissingError('Breeze TTS 2', status.problem);
  } else if (!voice) throw new Error('请用 voice_catalog() 选择音色后填写 voice');
  if (provider.id === 'tencent' && !/^\d+$/.test(voice)) throw new Error('腾讯音色 voice 必须是数字 VoiceType');
  if (provider.model && !modelReady(provider.model, opts.env)) throw new MissingError(provider.name + ' 模型');

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const lock = sources + '.lock';
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error('这个配音输出正在生成，请等原任务结束：' + output);
    throw error;
  }
  let work = '';
  let publishedSources = false;
  try {
    work = fs.mkdtempSync(path.join(path.dirname(output), '.tts-'));
    fs.writeFileSync(path.join(work, 'text.txt'), opts.text);
    const env = { ...opts.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' };
    const tc = newToolchain(env);
    const paragraphPauseMs = Math.round(opts.paragraphPauseMs ?? DefaultParagraphPauseMs);
    const chapterPauseMs = Math.round(
      opts.chapterPauseMs !== undefined ? opts.chapterPauseMs : paragraphPauseMs === 0 ? 0 : DefaultChapterPauseMs,
    );
    const chunks = planSynthesisChunks(provider.id, opts.text, {
      paragraphPauseMs,
      chapterPauseMs,
      ssml: opts.ssml === true,
      maxChunkChars: opts.maxChunkChars,
      dict: opts.pronunciationDict,
    });
    const reSynthSet = parseChunkIndexSelection(opts.reSynthChunks);
    const refAudioSha256 = reference?.audio && fs.existsSync(reference.audio) ? sha256File(reference.audio) : undefined;
    const providerModel = provider.model
      ? `${provider.model.repo}@${provider.model.files[0]?.sha256.slice(0, 12) ?? ''}`
      : provider.id;
    const pauseCache = await preparePauseWavs(tc, work, chunks, opts.signal);
    const segments: {
      audio: string;
      text: string;
      spoken_text?: string;
      start_seconds: number;
      duration_seconds: number;
      pause_after_ms?: number;
      cached?: boolean;
      abrupt_tail?: boolean;
      tail_silence_ms?: number;
      tail_50ms_db?: number;
    }[] = [];
    const segWavPaths: string[] = [];
    const stitchInputs: { wavPath: string; pauseAfterMs: number }[] = [];
    const abruptSegments: number[] = [];
    const concatEntries: string[] = [];
    const mergedAlignment: { text: string; start: number; end: number }[] = [];
    let hasAlignment = false;
    let chunksCached = 0;
    let chunksSynthesized = 0;
    let rulesAppliedCount = 0;
    let elapsed = 0;
    let alignment: string | undefined;

    for (const chunk of chunks) {
      opts.signal?.throwIfAborted();
      rulesAppliedCount += chunk.applied.reduce((acc, item) => acc + item.count, 0);
      const dir = path.join(work, String(chunk.index).padStart(3, '0'));
      fs.mkdirSync(dir);
      const audio = path.join(dir, 'audio.wav');
      const effectiveSpoken = provider.id === 'breeze' ? normalizeBreezeText(chunk.spokenText) : chunk.spokenText;
      const cacheKey = opts.cacheDir
        ? computeChunkCacheKey({
            provider: provider.id,
            model: providerModel,
            voice,
            refAudioSha256,
            refText: reference?.text,
            spokenText: effectiveSpoken,
            speed: opts.speed,
            instruction: opts.instruction,
            pronunciation: opts.pronunciation,
            ssml: opts.ssml,
            fadeMs: DefaultStitchFadeMs,
          })
        : '';
      const cacheHit =
        opts.cacheDir && !opts.noCache && !reSynthSet.has(chunk.index)
          ? readCachedChunk(opts.cacheDir, cacheKey)
          : null;

      let duration: number;
      let tail: TailInspection | undefined;
      let segAlignment: { text: string; start: number; end: number }[] | undefined;

      if (cacheHit) {
        chunksCached++;
        opts.progress?.(`复用配音缓存（${provider.name}，${chunk.index}/${chunks.length}）`);
        fs.writeFileSync(path.join(dir, 'text.txt'), chunk.displayText);
        if (chunk.spokenText !== chunk.displayText) fs.writeFileSync(path.join(dir, 'spoken.txt'), chunk.spokenText);
        fs.copyFileSync(cacheHit.wavPath, audio);
        duration = cacheHit.meta.duration_seconds;
        tail = cacheHit.meta.tail;
        segAlignment = cacheHit.meta.alignment;
      } else {
        chunksSynthesized++;
        opts.progress?.(`正在生成配音（${provider.name}，${chunk.index}/${chunks.length}）`);
        const take = await generateTake(
          { ...opts, env },
          provider,
          voice,
          reference,
          dir,
          chunk.spokenText,
          chunk.displayText,
        );
        segAlignment = take.alignment;
        const normalized = await normalizeSegmentAudio(tc, take.raw, audio, opts.signal);
        duration = normalized.duration;
        tail = normalized.tail;
        if (opts.cacheDir && cacheKey) {
          writeCachedChunk(opts.cacheDir, cacheKey, audio, {
            duration_seconds: duration,
            tail,
            alignment: segAlignment,
          });
        }
      }

      if (segAlignment) {
        hasAlignment = true;
        for (const item of segAlignment) {
          mergedAlignment.push({
            text: item.text,
            start: roundSec(elapsed + item.start),
            end: roundSec(elapsed + item.end),
          });
        }
      }
      if (tail?.abrupt) abruptSegments.push(chunk.index);
      const relAudio = path.relative(work, audio).split(path.sep).join('/');
      segWavPaths.push(audio);
      stitchInputs.push({ wavPath: audio, pauseAfterMs: chunk.pauseAfterMs });
      segments.push({
        audio: relAudio,
        text: chunk.displayText,
        ...(chunk.spokenText !== chunk.displayText ? { spoken_text: chunk.spokenText } : {}),
        start_seconds: roundSec(elapsed),
        duration_seconds: duration,
        ...(chunk.pauseAfterMs > 0 ? { pause_after_ms: chunk.pauseAfterMs } : {}),
        ...(cacheHit ? { cached: true } : {}),
        ...(tail?.abrupt
          ? { abrupt_tail: true, tail_silence_ms: tail.tailSilenceMs, tail_50ms_db: tail.tail50msDb }
          : {}),
      });
      concatEntries.push(`file '${relAudio}'`);
      elapsed = roundSec(elapsed + duration);
      if (chunk.pauseAfterMs > 0) {
        const pause = pauseCache.get(chunk.pauseAfterMs)!;
        concatEntries.push(`file '${pause.rel}'`);
        elapsed = roundSec(elapsed + pause.duration);
      }
    }
    if (hasAlignment) {
      json(path.join(work, 'align.json'), mergedAlignment);
      alignment = path.join(sources, 'align.json');
    }
    const warnings: string[] = [];
    if (abruptSegments.length > 0) {
      const warning = `检测到 ${abruptSegments.length} 个分段结尾疑似高能量硬截断（第 ${abruptSegments.join('、')} 段），建议复核尾音并确认配音工具版本`;
      warnings.push(warning);
      opts.progress?.(`警告：${warning}`);
    }
    opts.progress?.('正在整理配音产物');
    const final = path.join(work, 'audio.wav');
    if (concatEntries.length > 1) fs.writeFileSync(path.join(work, 'concat.txt'), concatEntries.join('\n') + '\n');
    if (segments.length === 1) fs.copyFileSync(segWavPaths[0], final);
    else if (canStitchAsPcm16(segWavPaths)) {
      stitchPcm16Wavs(stitchInputs, final, { fadeMs: DefaultStitchFadeMs });
    } else {
      await tc.transcode(
        final,
        ['-f', 'concat', '-safe', '1', '-i', path.join(work, 'concat.txt'), '-c:a', 'pcm_s16le'],
        opts.signal,
      );
    }
    const duration = tc.probe(final).duration_seconds;
    const hasParaPause = chunks.some((c) => c.kind === 'paragraph');
    const hasChapterPause = chunks.some((c) => c.kind === 'chapter');
    const result: SynthesisResult = {
      provider: provider.id,
      voice,
      audio: output,
      report: path.join(sources, 'report.json'),
      sources,
      duration_seconds: duration,
      ...(alignment ? { alignment } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(chunks.length > 1 || opts.cacheDir
        ? { chunks_total: chunks.length, chunks_cached: chunksCached, chunks_synthesized: chunksSynthesized }
        : {}),
      ...(rulesAppliedCount > 0 ? { pronunciation_rules_applied: rulesAppliedCount } : {}),
    };
    json(path.join(work, 'report.json'), {
      ...result,
      schema: 1,
      sample_rate: 48000,
      channels: 2,
      speed: opts.speed,
      instruction: opts.instruction,
      pronunciation: opts.pronunciation,
      ...(opts.pronunciationDict?.source ? { pronunciation_dict: opts.pronunciationDict.source } : {}),
      ssml: opts.ssml,
      paragraph_pause_ms: hasParaPause ? paragraphPauseMs : 0,
      chapter_pause_ms: hasChapterPause ? chapterPauseMs : 0,
      segments,
    });
    opts.signal?.throwIfAborted();
    if (fs.existsSync(sources)) throw new Error('配音产物已存在：' + sources);
    fs.renameSync(work, sources);
    publishedSources = true;
    fs.copyFileSync(path.join(sources, 'audio.wav'), output, fs.constants.COPYFILE_EXCL);
    return result;
  } catch (error) {
    if (publishedSources) fs.rmSync(sources, { recursive: true, force: true });
    throw error;
  } finally {
    if (work) fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(lock, { recursive: true, force: true });
  }
}
