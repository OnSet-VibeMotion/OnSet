/**
 * 品牌片头/片尾无痕拼接（零重渲正片镜头、编码兼容性校验、字幕与章节时间轴偏移）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envMap } from '../envutil';
import {
  addSilentAudioTrack,
  alignMainAudioToVideoDuration,
  concatBumperParts,
  conformBumperClip,
  newToolchain,
  probeBumperStreamLayout,
  stripBumperAudio,
  type Toolchain,
} from '../mediaprobe';
import type { CustomBrandAsset } from './logo_analyze';
import { type EnsureBumperOptions, ensureBrandBumper } from './render';
import { type BumperCacheEntry, BumperCodec, BumperPixelFormat, BumperSampleRate } from './types';

function parseSrtTimeMs(ts: string): number | null {
  const m = /^(\d{2,}):(\d{2}):(\d{2})[,.](\d{3})$/.exec(ts.trim());
  if (!m) return null;
  return Number(m[1]) * 3_600_000 + Number(m[2]) * 60_000 + Number(m[3]) * 1_000 + Number(m[4]);
}

function formatSrtTimeMs(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const mins = Math.floor((clamped % 3_600_000) / 60_000);
  const secs = Math.floor((clamped % 60_000) / 1_000);
  const rem = clamped % 1_000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
}

/** 将 SRT 字幕文本的所有时间轴整体平移 offsetSeconds 秒（用于片头拼接后保持外挂字幕同步）。 */
export function shiftSrtTimestamps(srtContent: string, offsetSeconds: number): string {
  if (!Number.isFinite(offsetSeconds) || offsetSeconds === 0) return srtContent;
  const deltaMs = Math.round(offsetSeconds * 1000);
  return srtContent.replace(
    /^(\d{2,}:\d{2}:\d{2}[,.]\d{3})(\s*-->\s*)(\d{2,}:\d{2}:\d{2}[,.]\d{3})(.*)$/gm,
    (full, start, arrow, end, tail) => {
      const s = parseSrtTimeMs(start);
      const e = parseSrtTimeMs(end);
      if (s === null || e === null) return full;
      return `${formatSrtTimeMs(s + deltaMs)}${arrow}${formatSrtTimeMs(e + deltaMs)}${tail}`;
    },
  );
}

export interface StitchBumpersOptions {
  mainVideo: string;
  dest: string;
  brandIntro: boolean;
  brandOutro: boolean;
  /** 可选自定义品牌素材（缺省走片场官方方案 C 标识）。 */
  customBrand?: CustomBrandAsset;
  /** true 时强制只输出纯画面无音轨；默认 false（有声输出，保留或补齐 48kHz 立体声音轨）。 */
  silentOutput?: boolean;
  env?: Record<string, string>;
  toolchain?: Toolchain;
  browserPath?: string;
  signal?: AbortSignal;
  renderFrames?: EnsureBumperOptions['renderFrames'];
}

export interface StitchBumpersResult {
  dest: string;
  brandIntro: boolean;
  brandOutro: boolean;
  introFrames: number;
  outroFrames: number;
  mainFrames: number;
  totalFrames: number;
  introDurationSeconds: number;
  outroDurationSeconds: number;
  hasAudio: boolean;
  cacheHits: { intro?: boolean; outro?: boolean };
}

/**
 * 将已缓存的方案 C 片头/片尾无痕拼接到主视频前后：
 * - 校验主视频编码与像素格式兼容性（要求 h264/yuv420p），拒绝不兼容编码并保留原视频；
 * - 仅对齐轻量的 ~2s 标识片段的时间基/B 帧/音频参数，正片画面零重编码；
 * - 主视频无音轨且 silentOutput !== true 时，零视频重编码补齐静音音轨，保留片头/片尾电影音效；
 * - 自动保留并平移内封字幕轨与章节时间戳（+introDurationSeconds）。
 */
export async function stitchVideoWithBumpers(opts: StitchBumpersOptions): Promise<StitchBumpersResult> {
  const env = opts.env ?? envMap();
  const toolchain = opts.toolchain ?? newToolchain(env);
  const layout = await probeBumperStreamLayout(toolchain, opts.mainVideo, opts.signal);
  const mainFrames = toolchain.countFrames(opts.mainVideo);

  if (!opts.brandIntro && !opts.brandOutro) {
    if (opts.silentOutput && layout.hasAudio) {
      fs.mkdirSync(path.dirname(opts.dest), { recursive: true });
      await stripBumperAudio(toolchain, opts.mainVideo, opts.dest, opts.signal);
    } else if (path.resolve(opts.mainVideo) !== path.resolve(opts.dest)) {
      fs.mkdirSync(path.dirname(opts.dest), { recursive: true });
      fs.copyFileSync(opts.mainVideo, opts.dest, fs.constants.COPYFILE_FICLONE);
    }
    return {
      dest: opts.dest,
      brandIntro: false,
      brandOutro: false,
      introFrames: 0,
      outroFrames: 0,
      mainFrames,
      totalFrames: mainFrames,
      introDurationSeconds: 0,
      outroDurationSeconds: 0,
      hasAudio: opts.silentOutput ? false : layout.hasAudio,
      cacheHits: {},
    };
  }

  // concat demuxer 无损拼接要求主视频与 H.264/yuv420p 品牌标识编码一致，不兼容时明确拒收并保留原视频。
  if (layout.codec.toLowerCase() !== BumperCodec || layout.pixelFormat.toLowerCase() !== BumperPixelFormat) {
    throw new Error(
      `品牌片头/片尾无损拼接要求主视频为 ${BumperCodec}/${BumperPixelFormat}，收到 ${layout.codec || '未知'}/${layout.pixelFormat || '未知'}（已保留原视频未改动）`,
    );
  }

  const withAudio = !opts.silentOutput;
  const targetSampleRate = layout.hasAudio && layout.sampleRate > 0 ? layout.sampleRate : BumperSampleRate;
  const targetChannels = layout.hasAudio && layout.channels > 0 ? layout.channels : 2;
  const cacheHits: { intro?: boolean; outro?: boolean } = {};
  let introEntry: BumperCacheEntry | null = null;
  let outroEntry: BumperCacheEntry | null = null;

  if (opts.brandIntro) {
    introEntry = await ensureBrandBumper({
      spec: {
        kind: 'intro',
        widthPx: layout.widthPx,
        heightPx: layout.heightPx,
        fps: layout.fps,
        audio: withAudio,
        ...(opts.customBrand ? { customBrand: opts.customBrand } : {}),
      },
      env,
      toolchain,
      browserPath: opts.browserPath,
      signal: opts.signal,
      renderFrames: opts.renderFrames,
    });
    cacheHits.intro = introEntry.cacheHit;
  }
  if (opts.brandOutro) {
    outroEntry = await ensureBrandBumper({
      spec: {
        kind: 'outro',
        widthPx: layout.widthPx,
        heightPx: layout.heightPx,
        fps: layout.fps,
        audio: withAudio,
        ...(opts.customBrand ? { customBrand: opts.customBrand } : {}),
      },
      env,
      toolchain,
      browserPath: opts.browserPath,
      signal: opts.signal,
      renderFrames: opts.renderFrames,
    });
    cacheHits.outro = outroEntry.cacheHit;
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-bumper-stitch-'));
  try {
    let mainPart = opts.mainVideo;
    const durationTolerance = Math.max(0.1, 2 / Math.max(1, layout.fps));
    const avBoundaryMismatch =
      layout.hasAudio &&
      (Math.abs(layout.audioDurationSeconds - layout.videoDurationSeconds) > durationTolerance ||
        Math.abs(layout.containerDurationSeconds - layout.videoDurationSeconds) > durationTolerance);
    if (withAudio && !layout.hasAudio) {
      mainPart = path.join(workDir, 'main-with-silence.mp4');
      await addSilentAudioTrack(
        toolchain,
        opts.mainVideo,
        mainPart,
        layout.videoDurationSeconds,
        targetSampleRate,
        targetChannels,
        opts.signal,
      );
    } else if (withAudio && layout.hasAudio && (layout.audioCodec.toLowerCase() !== 'aac' || avBoundaryMismatch)) {
      mainPart = path.join(workDir, 'main-aligned.mp4');
      await alignMainAudioToVideoDuration(
        toolchain,
        opts.mainVideo,
        mainPart,
        layout.videoDurationSeconds,
        targetSampleRate,
        targetChannels,
        opts.signal,
      );
    }

    const conformIfNeeded = async (entry: BumperCacheEntry, label: string): Promise<string> => {
      const bLayout = await probeBumperStreamLayout(toolchain, entry.path, opts.signal);
      const videoAligned =
        bLayout.codec.toLowerCase() === layout.codec.toLowerCase() &&
        bLayout.pixelFormat.toLowerCase() === layout.pixelFormat.toLowerCase() &&
        bLayout.timescale === layout.timescale &&
        bLayout.bFrames === layout.bFrames;
      const audioAligned =
        !withAudio ||
        (bLayout.hasAudio &&
          bLayout.audioCodec.toLowerCase() === 'aac' &&
          bLayout.sampleRate === targetSampleRate &&
          bLayout.channels === targetChannels);
      if (videoAligned && audioAligned) return entry.path;
      const conformed = path.join(workDir, `${label}-conformed.mp4`);
      await conformBumperClip(toolchain, entry.path, conformed, {
        fps: layout.fps,
        timescale: layout.timescale,
        bFrames: layout.bFrames,
        withAudio,
        sampleRate: targetSampleRate,
        channels: targetChannels,
        signal: opts.signal,
      });
      return conformed;
    };

    const parts: string[] = [];
    if (introEntry) parts.push(await conformIfNeeded(introEntry, 'intro'));
    parts.push(mainPart);
    if (outroEntry) parts.push(await conformIfNeeded(outroEntry, 'outro'));

    await concatBumperParts(toolchain, {
      parts,
      dest: opts.dest,
      withAudio,
      subtitleSource: layout.hasSubtitles ? opts.mainVideo : undefined,
      introOffsetSeconds: introEntry ? introEntry.durationSeconds : 0,
      chapters: layout.chapters,
      signal: opts.signal,
    });

    const introFrames = introEntry?.frames ?? 0;
    const outroFrames = outroEntry?.frames ?? 0;
    return {
      dest: opts.dest,
      brandIntro: opts.brandIntro,
      brandOutro: opts.brandOutro,
      introFrames,
      outroFrames,
      mainFrames,
      totalFrames: introFrames + mainFrames + outroFrames,
      introDurationSeconds: introEntry?.durationSeconds ?? 0,
      outroDurationSeconds: outroEntry?.durationSeconds ?? 0,
      hasAudio: withAudio,
      cacheHits,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
