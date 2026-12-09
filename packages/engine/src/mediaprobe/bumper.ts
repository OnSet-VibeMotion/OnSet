/**
 * 品牌片头/片尾（Brand Bumper）的 FFmpeg / ffprobe 底层操作。
 * 遵循 docs/dev/media-checks.md：所有 ffmpeg/ffprobe 命令集中于 mediaprobe 包内。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { formatFixed } from './gofmt';
import { videoFPS } from './mediaprobe';
import type { Toolchain } from './toolchain';

export { alignMainAudioToVideoDuration, type ConcatBumperPartsOptions, concatBumperParts } from './bumper_concat';

export interface MediaChapter {
  startSeconds: number;
  endSeconds: number;
  title: string;
}

export interface BumperStreamLayout {
  widthPx: number;
  heightPx: number;
  fps: number;
  codec: string;
  pixelFormat: string;
  timescale: number;
  bFrames: number;
  durationSeconds: number;
  videoDurationSeconds: number;
  audioDurationSeconds: number;
  containerDurationSeconds: number;
  hasAudio: boolean;
  audioCodec: string;
  sampleRate: number;
  channels: number;
  hasSubtitles: boolean;
  chapters: MediaChapter[];
}

function uniqueTempPath(dest: string, prefix: string, ext = path.extname(dest) || '.mp4'): string {
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `.${prefix}-${process.pid}-${crypto.randomBytes(6).toString('hex')}${ext}`);
}

/** 探测视频的流规格、时间基、B 帧、音频、字幕流与章节元数据。 */
export async function probeBumperStreamLayout(
  t: Toolchain,
  file: string,
  signal?: AbortSignal,
): Promise<BumperStreamLayout> {
  const media = t.probe(file);
  if (!media.video) throw new Error(`媒体文件缺少视频流：${file}`);
  const fps = videoFPS(media.video);
  const fallbackTimescale = Math.max(1000, Math.round(fps || 30) * 512);
  let timescale = fallbackTimescale;
  let bFrames = 0;
  let hasSubtitles = false;
  const chapters: MediaChapter[] = [];

  const ran = await t.runAsync(
    t.ffprobe,
    ['-v', 'error', '-show_streams', '-show_chapters', '-print_format', 'json', file],
    { signal, captureStdout: true, captureStderr: true },
  );
  if (!ran.error) {
    try {
      const parsed = JSON.parse(ran.stdout.toString('utf8')) as {
        streams?: Array<{ codec_type?: string; has_b_frames?: number; time_base?: string }>;
        chapters?: Array<{ start_time?: string; end_time?: string; tags?: { title?: string } }>;
      };
      for (const st of parsed.streams ?? []) {
        if (st.codec_type === 'video') {
          if (typeof st.has_b_frames === 'number' && st.has_b_frames >= 0) bFrames = st.has_b_frames;
          const m = /^1\/(\d+)$/.exec(st.time_base ?? '');
          if (m) timescale = Number(m[1]);
        } else if (st.codec_type === 'subtitle') {
          hasSubtitles = true;
        }
      }
      for (const ch of parsed.chapters ?? []) {
        const start = Number(ch.start_time);
        const end = Number(ch.end_time);
        if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
          chapters.push({ startSeconds: start, endSeconds: end, title: ch.tags?.title ?? '' });
        }
      }
    } catch {
      // 章节/流明细解析失败时使用已探测到的基础流信息兜底
    }
  }

  const videoDurationSeconds = media.video.duration_seconds > 0 ? media.video.duration_seconds : media.duration_seconds;
  const audioDurationSeconds = media.audio
    ? media.audio.duration_seconds > 0
      ? media.audio.duration_seconds
      : media.duration_seconds
    : 0;
  return {
    widthPx: media.video.width_px,
    heightPx: media.video.height_px,
    fps,
    codec: media.video.codec,
    pixelFormat: media.video.pixel_format,
    timescale,
    bFrames,
    durationSeconds: videoDurationSeconds,
    videoDurationSeconds,
    audioDurationSeconds,
    containerDurationSeconds: media.duration_seconds > 0 ? media.duration_seconds : videoDurationSeconds,
    hasAudio: media.audio !== null,
    audioCodec: media.audio?.codec ?? '',
    sampleRate: media.audio?.sample_rate ?? 48_000,
    channels: media.audio?.channels ?? 2,
    hasSubtitles,
    chapters,
  };
}

export interface EncodeBumperMp4Options {
  dest: string;
  fps: number;
  totalFrames: number;
  wavPath?: string;
  timescale?: number;
  signal?: AbortSignal;
  writeFrames: (writePng: (png: Buffer) => Promise<void>, signal: AbortSignal) => Promise<void>;
}

/** 将 PNG 帧流（可选配 48kHz 立体声 WAV）编码为 H.264 yuv420p MP4 并原子落盘。 */
export async function encodeBumperVideoFromPngPipe(t: Toolchain, opts: EncodeBumperMp4Options): Promise<void> {
  const ffmpeg = t.ffmpegPath();
  const timescale = opts.timescale ?? Math.max(1000, Math.round(opts.fps) * 512);
  const tmp = uniqueTempPath(opts.dest, 'bumper-enc', '.mp4');
  const args = [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    '-framerate',
    String(opts.fps),
    '-i',
    'pipe:0',
    ...(opts.wavPath ? ['-i', opts.wavPath, '-map', '0:v:0', '-map', '1:a:0'] : ['-map', '0:v:0']),
    '-frames:v',
    String(opts.totalFrames),
    '-r',
    String(opts.fps),
    '-fps_mode',
    'cfr',
    '-video_track_timescale',
    String(timescale),
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '17',
    '-bf',
    '0',
    '-pix_fmt',
    'yuv420p',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-colorspace',
    'bt709',
    ...(opts.wavPath ? ['-c:a', 'aac', '-b:a', '384k', '-ar', '48000', '-ac', '2', '-shortest'] : ['-an']),
    '-movflags',
    '+faststart',
    tmp,
  ];

  try {
    const child = spawn(ffmpeg, args, {
      env: t.env,
      signal: opts.signal,
      killSignal: 'SIGKILL',
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    const stderrChunks: Buffer[] = [];
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    const stdin = child.stdin!;
    const encoderAbort = new AbortController();
    const onParentAbort = () => encoderAbort.abort(opts.signal?.reason ?? new Error('编码已取消'));
    if (opts.signal) {
      if (opts.signal.aborted) onParentAbort();
      else opts.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    let pipeDone = false;
    let pipeError: Error | null = null;
    const pipeWaiters = new Set<(err: Error) => void>();
    const failPipe = (err: Error) => {
      if (pipeDone) return;
      pipeDone = true;
      pipeError = err;
      if (!encoderAbort.signal.aborted) encoderAbort.abort(err);
      for (const wake of pipeWaiters) wake(err);
      pipeWaiters.clear();
    };
    const exitPromise = new Promise<{ code: number | null; err?: Error }>((resolve) => {
      child.once('error', (err) => {
        failPipe(err);
        resolve({ code: null, err });
      });
      child.once('close', (code) => {
        const msg = Buffer.concat(stderrChunks).toString('utf8').trim() || `exit ${code}`;
        failPipe(new Error(`FFmpeg 编码进程提前退出：${msg}`));
        resolve({ code });
      });
    });
    stdin.once('error', (err) => failPipe(err));
    stdin.once('close', () => failPipe(new Error('FFmpeg 输入管道提前关闭')));

    const writePng = async (png: Buffer): Promise<void> => {
      opts.signal?.throwIfAborted();
      if (pipeDone || stdin.destroyed || stdin.writableEnded) {
        throw pipeError ?? new Error('FFmpeg 输入管道已关闭');
      }
      if (!stdin.write(png)) {
        await new Promise<void>((resolve, reject) => {
          if (pipeDone) {
            reject(pipeError ?? new Error('FFmpeg 输入管道已关闭'));
            return;
          }
          const onDrain = () => {
            cleanup();
            resolve();
          };
          const onFail = (err: Error) => {
            cleanup();
            reject(err);
          };
          const cleanup = () => {
            stdin.off('drain', onDrain);
            pipeWaiters.delete(onFail);
          };
          stdin.once('drain', onDrain);
          pipeWaiters.add(onFail);
        });
      }
    };

    let writeErr: unknown = null;
    try {
      // 当 FFmpeg 提前退出时立即通过 encoderAbort 唤醒并中止帧生产方，防止卡死在浏览器 CDP 调用。
      const abortPromise = new Promise<never>((_, reject) => {
        if (encoderAbort.signal.aborted) {
          reject(pipeError ?? encoderAbort.signal.reason ?? new Error('FFmpeg 编码进程提前退出'));
          return;
        }
        encoderAbort.signal.addEventListener(
          'abort',
          () => reject(pipeError ?? encoderAbort.signal.reason ?? new Error('FFmpeg 编码进程提前退出')),
          { once: true },
        );
      });
      const producerPromise = Promise.resolve().then(() => opts.writeFrames(writePng, encoderAbort.signal));
      // 防止 abort 先胜出后 producerPromise 延迟 reject 触发 unhandledRejection
      producerPromise.catch(() => {});
      await Promise.race([producerPromise, abortPromise]);
    } catch (e) {
      writeErr = e;
    } finally {
      opts.signal?.removeEventListener('abort', onParentAbort);
      if (!stdin.destroyed && !stdin.writableEnded) stdin.end();
    }
    const { code, err } = await exitPromise;
    if (err || code !== 0) {
      const msg = Buffer.concat(stderrChunks).toString('utf8').trim() || err?.message || `exit ${code}`;
      throw new Error(`编码品牌片头/片尾失败：${msg}`);
    }
    if (writeErr) throw writeErr;
    fs.renameSync(tmp, opts.dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** 零重编码剥离音轨，从有声缓存版派生纯画面版本。 */
export async function stripBumperAudio(
  t: Toolchain,
  srcAvMp4: string,
  destSilentMp4: string,
  signal?: AbortSignal,
): Promise<void> {
  await t.transcode(destSilentMp4, ['-i', srcAvMp4, '-c:v', 'copy', '-an', '-movflags', '+faststart'], signal);
}

/** 为静音视频补齐精确时长的静音 AAC 音轨（视频流 -c:v copy 零重编码）。 */
export async function addSilentAudioTrack(
  t: Toolchain,
  srcVideo: string,
  dest: string,
  durationSeconds: number,
  sampleRate: number,
  channels: number,
  signal?: AbortSignal,
): Promise<void> {
  const layout = channels === 1 ? 'mono' : 'stereo';
  const filter = `atrim=duration=${formatFixed(Math.max(0.01, durationSeconds), 6)},asetpts=PTS-STARTPTS`;
  await t.transcode(
    dest,
    [
      '-i',
      srcVideo,
      '-f',
      'lavfi',
      '-i',
      `anullsrc=r=${sampleRate}:cl=${layout}`,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'copy',
      '-af',
      filter,
      '-c:a',
      'aac',
      '-b:a',
      '384k',
      '-ar',
      String(sampleRate),
      '-ac',
      String(channels),
      '-shortest',
      '-movflags',
      '+faststart',
    ],
    signal,
  );
}

/** 仅对齐轻量的片头/片尾片段的时间基、B 帧或音频参数，确保正片零重编码无痕拼接。 */
export async function conformBumperClip(
  t: Toolchain,
  srcBumper: string,
  dest: string,
  opts: {
    fps: number;
    timescale: number;
    bFrames: number;
    withAudio: boolean;
    sampleRate: number;
    channels: number;
    signal?: AbortSignal;
  },
): Promise<void> {
  const bfArgs = opts.bFrames === 0 ? ['-bf', '0'] : [];
  const audioArgs = opts.withAudio
    ? ['-c:a', 'aac', '-b:a', '384k', '-ar', String(opts.sampleRate), '-ac', String(opts.channels)]
    : ['-an'];
  await t.transcode(
    dest,
    [
      '-i',
      srcBumper,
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
      '-crf',
      '17',
      ...bfArgs,
      '-pix_fmt',
      'yuv420p',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-colorspace',
      'bt709',
      ...audioArgs,
      '-movflags',
      '+faststart',
    ],
    opts.signal,
  );
}
