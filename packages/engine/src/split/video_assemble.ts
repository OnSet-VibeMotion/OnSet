import fs from 'node:fs';
import path from 'node:path';
import * as concat from '../concat';
import { goRound } from '../gofmt';
import { MixSampleRate, type Toolchain } from '../mediaprobe';
import { renderOutroCard } from './outro_card';
import type { SplitEpisodeSpec, SplitOptions } from './types';

export interface AssembleEpisodeVideoOptions {
  sourceRoot: string;
  sceneOutputPaths: string[];
  destSilentMaster: string;
  workDir: string;
  episode: SplitEpisodeSpec;
  isFirst: boolean;
  isLast: boolean;
  nextEpisode?: { episode: number; title: string };
  widthPx: number;
  heightPx: number;
  fps: number;
  options: SplitOptions;
  look?: Record<string, string>;
  env: Record<string, string>;
  toolchain: Toolchain;
  signal?: AbortSignal;
}

export interface AssembleEpisodeVideoResult {
  silentMaster: string;
  totalFrames: number;
  closingHoldFrames: number;
  outroCardFrames: number;
  reencodedBoundaryScenes: number;
}

async function probeStreamLayout(
  toolchain: Toolchain,
  file: string,
  fps: number,
  signal?: AbortSignal,
): Promise<{ bFrames: number; timescale: number }> {
  const fallbackTimescale = Math.max(1000, Math.round(fps) * 512);
  try {
    const res = await toolchain.runAsync(
      toolchain.ffprobe,
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=has_b_frames,time_base', '-of', 'json', file],
      { signal, captureStdout: true, captureStderr: true },
    );
    if (!res.error) {
      const parsed = JSON.parse(res.stdout.toString('utf8')) as {
        streams?: Array<{ has_b_frames?: number; time_base?: string }>;
      };
      const st = parsed.streams?.[0];
      const bFrames = typeof st?.has_b_frames === 'number' && st.has_b_frames >= 0 ? st.has_b_frames : 0;
      const tbMatch = /^1\/(\d+)$/.exec(st?.time_base ?? '');
      const timescale = tbMatch ? Number(tbMatch[1]) : fallbackTimescale;
      return { bFrames, timescale };
    }
  } catch {
    /* fallback below */
  }
  return { bFrames: 0, timescale: fallbackTimescale };
}

async function encodeBoundaryClip(
  toolchain: Toolchain,
  src: string,
  dest: string,
  opts: {
    fps: number;
    origFrames: number;
    fadeInFrames: number;
    fadeOutFrames: number;
    tailHoldFrames: number;
    bFrames: number;
    timescale: number;
    signal?: AbortSignal;
  },
): Promise<void> {
  const totalOutFrames = opts.origFrames + opts.tailHoldFrames;
  const filters: string[] = [];
  if (opts.tailHoldFrames > 0) {
    filters.push(`tpad=stop=${opts.tailHoldFrames}:stop_mode=clone`);
  }
  if (opts.fadeInFrames > 0) {
    const n = Math.min(opts.fadeInFrames, Math.max(1, Math.floor(totalOutFrames / 2)));
    filters.push(`fade=t=in:s=0:n=${n}`);
  }
  if (opts.fadeOutFrames > 0) {
    const n = Math.min(opts.fadeOutFrames, Math.max(1, Math.floor(totalOutFrames / 2)));
    const start = Math.max(0, totalOutFrames - n);
    filters.push(`fade=t=out:s=${start}:n=${n}`);
  }
  filters.push('format=yuv420p');

  const bfArgs = opts.bFrames === 0 ? ['-bf', '0'] : [];
  const res = await toolchain.runAsync(
    toolchain.ffmpegPath(),
    [
      '-v',
      'error',
      '-y',
      '-i',
      src,
      '-vf',
      filters.join(','),
      '-frames:v',
      String(totalOutFrames),
      '-r',
      String(opts.fps),
      '-fps_mode',
      'cfr',
      '-video_track_timescale',
      String(opts.timescale),
      '-c:v',
      'libx264',
      '-preset',
      'superfast',
      ...bfArgs,
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-colorspace',
      'bt709',
      '-an',
      '-movflags',
      '+faststart',
      dest,
    ],
    { signal: opts.signal },
  );
  if (res.error)
    throw new Error(`边界镜头视觉收敛编码失败：${src}（${res.stderr.toString('utf8').trim() || res.error}）`);
}

/**
 * 拼装单集无声母版：
 * - 中间所有镜头 100% `-c copy` 零重编码；
 * - 仅在开启切口淡入淡出或尾垫定格时轻编边界 1–2 个单镜副本；
 * - 可选追加 1.5s 静态「下集预告」引导卡（零 HyperFrames 渲染）。
 */
export async function assembleEpisodeVideo(opts: AssembleEpisodeVideoOptions): Promise<AssembleEpisodeVideoResult> {
  const {
    sourceRoot,
    sceneOutputPaths,
    destSilentMaster,
    workDir,
    episode,
    isFirst,
    isLast,
    nextEpisode,
    widthPx,
    heightPx,
    fps,
    options,
    look,
    env,
    toolchain,
    signal,
  } = opts;
  if (sceneOutputPaths.length === 0) throw new Error(`第 ${episode.episode} 集没有可拼接的镜头`);
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(path.dirname(destSilentMaster), { recursive: true });

  const fadeFrames = Math.max(0, Math.round(options.boundary_visual_fade_frames));
  const closingHoldFrames = !isLast ? Math.max(0, Math.round(options.closing_hold_frames)) : 0;
  const outroEnabled = !isLast && options.outro_card?.enabled === true && nextEpisode !== undefined;
  const outroCardFrames = outroEnabled ? Math.max(1, Math.round(options.outro_card?.duration_frames ?? 45)) : 0;

  const concatInputs = [...sceneOutputPaths];
  const baseFrames = episode.end_frame_exclusive - episode.start_frame;
  let reencoded = 0;

  const needHeadFade = !isFirst && fadeFrames > 0;
  const needTailProcess = !isLast && (fadeFrames > 0 || closingHoldFrames > 0);
  const layout =
    needHeadFade || needTailProcess || outroEnabled
      ? await probeStreamLayout(toolchain, concatInputs[0], fps, signal)
      : { bFrames: 0, timescale: Math.max(1000, Math.round(fps) * 512) };

  if (concatInputs.length === 1 && (needHeadFade || needTailProcess)) {
    const dest = path.join(workDir, `boundary-only-ep${episode.episode}.mp4`);
    const origFrames = toolchain.countFrames(concatInputs[0]);
    await encodeBoundaryClip(toolchain, concatInputs[0], dest, {
      fps,
      origFrames,
      fadeInFrames: needHeadFade ? fadeFrames : 0,
      fadeOutFrames: !isLast ? fadeFrames : 0,
      tailHoldFrames: closingHoldFrames,
      bFrames: layout.bFrames,
      timescale: layout.timescale,
      signal,
    });
    concatInputs[0] = dest;
    reencoded++;
  } else {
    if (needHeadFade) {
      const dest = path.join(workDir, `boundary-head-ep${episode.episode}.mp4`);
      const origFrames = toolchain.countFrames(concatInputs[0]);
      await encodeBoundaryClip(toolchain, concatInputs[0], dest, {
        fps,
        origFrames,
        fadeInFrames: fadeFrames,
        fadeOutFrames: 0,
        tailHoldFrames: 0,
        bFrames: layout.bFrames,
        timescale: layout.timescale,
        signal,
      });
      concatInputs[0] = dest;
      reencoded++;
    }
    if (needTailProcess) {
      const lastIdx = concatInputs.length - 1;
      const dest = path.join(workDir, `boundary-tail-ep${episode.episode}.mp4`);
      const origFrames = toolchain.countFrames(concatInputs[lastIdx]);
      await encodeBoundaryClip(toolchain, concatInputs[lastIdx], dest, {
        fps,
        origFrames,
        fadeInFrames: 0,
        fadeOutFrames: fadeFrames,
        tailHoldFrames: closingHoldFrames,
        bFrames: layout.bFrames,
        timescale: layout.timescale,
        signal,
      });
      concatInputs[lastIdx] = dest;
      reencoded++;
    }
  }

  if (outroEnabled && nextEpisode) {
    const cardPath = path.join(workDir, `outro-card-ep${episode.episode}.mp4`);
    await renderOutroCard({
      projectRoot: sourceRoot,
      destVideo: cardPath,
      widthPx,
      heightPx,
      fps,
      durationFrames: outroCardFrames,
      bFrames: layout.bFrames,
      timescale: layout.timescale,
      nextEpisodeNumber: nextEpisode.episode,
      nextEpisodeTitle: nextEpisode.title,
      subtitle: options.outro_card?.subtitle,
      look,
      toolchain,
      signal,
    });
    concatInputs.push(cardPath);
  }

  const runner = concat.newRunner(env, toolchain);
  if (concatInputs.length === 1) {
    fs.copyFileSync(concatInputs[0], destSilentMaster);
  } else {
    await runner.concat(concatInputs, destSilentMaster, signal);
  }

  return {
    silentMaster: destSilentMaster,
    totalFrames: baseFrames + closingHoldFrames + outroCardFrames,
    closingHoldFrames,
    outroCardFrames,
    reencodedBoundaryScenes: reencoded,
  };
}

/** 为桌面端 `[▶ 试听切口]` 渲染切点前后 2.5s 的小体积音画试听片段（模拟切口微淡出/淡入）。 */
export async function renderBoundaryPreviewClip(opts: {
  sourceRoot: string;
  cutSeconds: number;
  microFadeMs: number;
  destPath: string;
  toolchain: Toolchain;
  signal?: AbortSignal;
}): Promise<string> {
  const { sourceRoot, cutSeconds, microFadeMs, destPath, toolchain, signal } = opts;
  const candidate = ['final.mp4', 'production/audio/candidate.mp4']
    .map((rel) => path.join(sourceRoot, rel))
    .find((p) => fs.existsSync(p));
  const voice = path.join(sourceRoot, 'production/audio/voice.wav');
  const start = Math.max(0, cutSeconds - 2.5);
  const preDur = Math.max(0.05, cutSeconds - start);
  const postDur = 2.5;
  const totalDur = preDur + postDur;
  const fadeOutSec = Math.max(0.005, Math.min(0.05, microFadeMs / 1000, preDur / 2));
  const fadeInSec = Math.min(0.005, postDur / 4);
  const splitAudioFilter =
    `[0:a]asplit=2[a1][a2];` +
    `[a1]atrim=start=0:end=${preDur.toFixed(4)},asetpts=PTS-STARTPTS,afade=t=out:st=${Math.max(0, preDur - fadeOutSec).toFixed(4)}:d=${fadeOutSec.toFixed(4)}:curve=qsin[pre];` +
    `[a2]atrim=start=${preDur.toFixed(4)}:end=${totalDur.toFixed(4)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${fadeInSec.toFixed(4)}:curve=qsin[post];` +
    `[pre][post]concat=n=2:v=0:a=1[aout]`;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  if (candidate) {
    const res = await toolchain.runAsync(
      toolchain.ffmpegPath(),
      [
        '-v',
        'error',
        '-y',
        '-ss',
        start.toFixed(3),
        '-t',
        totalDur.toFixed(3),
        '-i',
        candidate,
        '-filter_complex',
        `[0:v]scale=640:-2,format=yuv420p[vout];${splitAudioFilter}`,
        '-map',
        '[vout]',
        '-map',
        '[aout]',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '28',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        destPath,
      ],
      { signal, captureStderr: true },
    );
    if (res.error) throw new Error(`切口试听渲染失败：${res.stderr.toString('utf8').trim() || res.error}`);
    return destPath;
  }

  if (fs.existsSync(voice)) {
    const startSample = goRound(start * MixSampleRate);
    const cutSample = goRound(cutSeconds * MixSampleRate);
    const endSample = goRound((cutSeconds + postDur) * MixSampleRate);
    const wavFilter =
      `[0:a]asplit=2[a1][a2];` +
      `[a1]atrim=start_sample=${startSample}:end_sample=${Math.max(startSample + 1, cutSample)},asetpts=PTS-STARTPTS,afade=t=out:st=${Math.max(0, preDur - fadeOutSec).toFixed(4)}:d=${fadeOutSec.toFixed(4)}:curve=qsin[pre];` +
      `[a2]atrim=start_sample=${Math.max(startSample + 1, cutSample)}:end_sample=${Math.max(cutSample + 1, endSample)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${fadeInSec.toFixed(4)}:curve=qsin[post];` +
      `[pre][post]concat=n=2:v=0:a=1[aout]`;
    const res = await toolchain.runAsync(
      toolchain.ffmpegPath(),
      [
        '-v',
        'error',
        '-y',
        '-i',
        voice,
        '-filter_complex',
        wavFilter,
        '-map',
        '[aout]',
        '-vn',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        destPath,
      ],
      { signal, captureStderr: true },
    );
    if (res.error) throw new Error(`切口音频试听渲染失败：${res.stderr.toString('utf8').trim() || res.error}`);
    return destPath;
  }

  throw new Error('找不到可用于切口试听的成片或配音文件');
}
