/**
 * 品牌片头/片尾无痕拼接与项目幂等切换（零重渲正片镜头、零重复嵌套）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import {
  addSilentAudioTrack,
  concatBumperParts,
  conformBumperClip,
  newToolchain,
  probeBumperStreamLayout,
  type Toolchain,
} from '../mediaprobe';
import { type EnsureBumperOptions, ensureBrandBumper } from './render';
import {
  type BumperCacheEntry,
  type BumperReceipt,
  BumperReceiptRelPath,
  BumperSampleRate,
  BumperVersion,
} from './types';

function sha256FileSync(file: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (let n = 0; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0; ) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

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
  /** true 时强制只输出纯画面无音轨（如静音母版场景）；默认 false（有声输出，保留或补齐 48kHz 立体声音轨）。 */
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
 * - 自动匹配主视频分辨率、帧率、时间基与音轨参数，仅对齐轻量的 ~2s 标识片段，正片画面零重编码；
 * - 主视频无音轨且 silentOutput !== true 时，为正片零视频重编码补齐静音音轨，保留片头/片尾电影音效；
 * - 自动保留并平移内封字幕轨与章节时间戳（+introDurationSeconds）。
 */
export async function stitchVideoWithBumpers(opts: StitchBumpersOptions): Promise<StitchBumpersResult> {
  const env = opts.env ?? envMap();
  const toolchain = opts.toolchain ?? newToolchain(env);
  const layout = await probeBumperStreamLayout(toolchain, opts.mainVideo, opts.signal);
  const mainFrames = toolchain.countFrames(opts.mainVideo);

  if (!opts.brandIntro && !opts.brandOutro) {
    if (path.resolve(opts.mainVideo) !== path.resolve(opts.dest)) {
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
      hasAudio: layout.hasAudio,
      cacheHits: {},
    };
  }

  const withAudio = !opts.silentOutput;
  const targetSampleRate = layout.hasAudio && layout.sampleRate > 0 ? layout.sampleRate : BumperSampleRate;
  const targetChannels = layout.hasAudio && layout.channels > 0 ? layout.channels : 2;
  const cacheHits: { intro?: boolean; outro?: boolean } = {};
  let introEntry: BumperCacheEntry | null = null;
  let outroEntry: BumperCacheEntry | null = null;

  if (opts.brandIntro) {
    introEntry = await ensureBrandBumper({
      spec: { kind: 'intro', widthPx: layout.widthPx, heightPx: layout.heightPx, fps: layout.fps, audio: withAudio },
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
      spec: { kind: 'outro', widthPx: layout.widthPx, heightPx: layout.heightPx, fps: layout.fps, audio: withAudio },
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
    // 若主视频本身无音轨但需要带片头/片尾电影音效输出，为主视频零重编码补齐等长静音音轨
    if (withAudio && !layout.hasAudio) {
      mainPart = path.join(workDir, 'main-with-silence.mp4');
      await addSilentAudioTrack(
        toolchain,
        opts.mainVideo,
        mainPart,
        layout.durationSeconds,
        targetSampleRate,
        targetChannels,
        opts.signal,
      );
    } else if (withAudio && layout.hasAudio && layout.audioCodec.toLowerCase() !== 'aac') {
      mainPart = path.join(workDir, 'main-aac.mp4');
      await toolchain.transcode(
        mainPart,
        [
          '-i',
          opts.mainVideo,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0',
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '384k',
          '-ar',
          String(targetSampleRate),
          '-ac',
          String(targetChannels),
          '-movflags',
          '+faststart',
        ],
        opts.signal,
      );
    }

    const conformIfNeeded = async (entry: BumperCacheEntry, label: string): Promise<string> => {
      const bLayout = await probeBumperStreamLayout(toolchain, entry.path, opts.signal);
      const videoAligned = bLayout.timescale === layout.timescale && bLayout.bFrames === layout.bFrames;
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

/** 读取项目内的品牌片头/片尾拼装回执（不存在或损坏时返回 null）。 */
export function readBumperReceipt(root: string): BumperReceipt | null {
  const file = path.join(root, BumperReceiptRelPath);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<BumperReceipt>;
    if (raw.schema !== 1 || typeof raw.target !== 'string' || typeof raw.output_sha256 !== 'string') return null;
    return raw as BumperReceipt;
  } catch {
    return null;
  }
}

/** 原子写出项目品牌片头/片尾拼装回执。 */
export function writeBumperReceipt(root: string, receipt: BumperReceipt): void {
  const file = path.join(root, BumperReceiptRelPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWrite(file, marshalIndent(receipt) + '\n', 0o644);
}

/** 查询某个成片视频是否命中当前记录的品牌片头/片尾回执（按 SHA-256 精确核对）。 */
export function matchingBumperReceipt(root: string, videoPath: string): BumperReceipt | null {
  const receipt = readBumperReceipt(root);
  if (!receipt) return null;
  if (!receipt.brand_intro && !receipt.brand_outro) return null;
  try {
    const actualSha = sha256FileSync(videoPath);
    return actualSha === receipt.output_sha256 ? receipt : null;
  } catch {
    return null;
  }
}

export interface ApplyProjectBumpersOptions {
  root: string;
  /** 相对于项目根的目标视频路径（如 final.mp4 或 production/audio/candidate.mp4）。 */
  targetRel: string;
  brandIntro: boolean;
  brandOutro: boolean;
  env?: Record<string, string>;
  toolchain?: Toolchain;
  browserPath?: string;
  signal?: AbortSignal;
  renderFrames?: EnsureBumperOptions['renderFrames'];
}

/**
 * 在已有项目成片上幂等应用/切换品牌片头与片尾：
 * - 首次应用时以 CoW（COPYFILE_FICLONE）保留干净正片副本，记录 SHA-256 回执；
 * - 再次切换任意组合（仅片头 / 仅片尾 / 双开 / 双关）始终从干净正片重建，绝不重复嵌套、绝不重渲镜头；
 * - 双关时原样恢复干净正片字节并清理回执。
 */
export async function applyProjectBrandBumpers(opts: ApplyProjectBumpersOptions): Promise<StitchBumpersResult> {
  const targetAbs = path.resolve(opts.root, opts.targetRel);
  if (!fs.existsSync(targetAbs)) throw new Error(`找不到目标成片：${opts.targetRel}`);
  const normRel = opts.targetRel.split(path.sep).join('/');
  const cleanDir = path.join(opts.root, 'production', '.brand-bumper-source');
  const cleanName = normRel.replace(/[\\/]/g, '__');
  const cleanRel = `production/.brand-bumper-source/${cleanName}`;
  const cleanAbs = path.join(cleanDir, cleanName);

  const currentSha = sha256FileSync(targetAbs);
  const prev = readBumperReceipt(opts.root);
  let cleanSha = currentSha;

  // 若当前目标文件正是上一次品牌拼装的产物且干净源仍在，继续以干净源为基准；否则刷新干净源。
  if (
    prev &&
    prev.target === normRel &&
    prev.output_sha256 === currentSha &&
    fs.existsSync(cleanAbs) &&
    sha256FileSync(cleanAbs) === prev.clean_sha256
  ) {
    cleanSha = prev.clean_sha256;
  } else {
    fs.mkdirSync(cleanDir, { recursive: true });
    const tmpClean = path.join(cleanDir, `.tmp-${crypto.randomBytes(6).toString('hex')}.mp4`);
    fs.copyFileSync(targetAbs, tmpClean, fs.constants.COPYFILE_FICLONE);
    fs.renameSync(tmpClean, cleanAbs);
    cleanSha = currentSha;
  }

  const tmpOut = path.join(path.dirname(targetAbs), `.bumper-apply-${crypto.randomBytes(6).toString('hex')}.mp4`);
  const env = opts.env ?? envMap();
  const toolchain = opts.toolchain ?? newToolchain(env);
  const silentOutput = normRel === 'production/silent-master.mp4';
  try {
    const result = await stitchVideoWithBumpers({
      mainVideo: cleanAbs,
      dest: tmpOut,
      brandIntro: opts.brandIntro,
      brandOutro: opts.brandOutro,
      silentOutput,
      env,
      toolchain,
      browserPath: opts.browserPath,
      signal: opts.signal,
      renderFrames: opts.renderFrames,
    });
    fs.renameSync(tmpOut, targetAbs);
    const outSha = sha256FileSync(targetAbs);
    const layout = await probeBumperStreamLayout(toolchain, cleanAbs, opts.signal);
    if (opts.brandIntro || opts.brandOutro) {
      writeBumperReceipt(opts.root, {
        schema: 1,
        version: BumperVersion,
        target: normRel,
        clean_source: cleanRel,
        clean_sha256: cleanSha,
        output_sha256: outSha,
        brand_intro: opts.brandIntro,
        brand_outro: opts.brandOutro,
        intro_frames: result.introFrames,
        outro_frames: result.outroFrames,
        main_frames: result.mainFrames,
        fps: layout.fps,
        width_px: layout.widthPx,
        height_px: layout.heightPx,
      });
    } else {
      fs.rmSync(path.join(opts.root, BumperReceiptRelPath), { force: true });
    }
    return { ...result, dest: targetAbs };
  } finally {
    fs.rmSync(tmpOut, { force: true });
  }
}
