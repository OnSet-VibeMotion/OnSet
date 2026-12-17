/**
 * 纯 Node + FFmpeg 切点三联幽灵叠影检查表（Seam Triplet Overlay Inspector）与时间轴总览联系表。
 *
 * 零 Python、零 Pillow、零外部原生依赖：
 * - Seam 模式（默认）：对每个切点帧 k，精确抽取 k-1（出镜尾帧）、50% 幽灵叠影（FFmpeg blend=all_mode=average）、
 *   k（入镜首帧），计算帧间差异统计，并拼成带位图徽章的 3 列联系表 PNG，供 VLM 与导演肉眼验收 Match Cut / Momentum Cut / Occlusion Wipe。
 * - Board 模式（board: true）：按指定帧或均匀自动采样生成最多 4 列的时间轴总览联系表 PNG。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envMap } from '../envutil';
import { resolveExisting } from '../validate';
import { type ContactSheetTileInput, writeLabeledContactSheet } from './contact_sheet';
import { formatFixed, goRound } from './gofmt';
import { videoFPS } from './mediaprobe';
import { decodePngRgb, type RgbImage } from './png_codec';
import { combined, firstLine, run } from './run';
import { newToolchain, type Toolchain } from './toolchain';

export const DefaultSeamTileWidth = 480;
export const DefaultBoardMaxColumns = 4;
export const DefaultBoardSampleCount = 12;

export interface SeamPairStats {
  cutFrame: number;
  prevFrame: number;
  nextFrame: number;
  cutSeconds: number;
  meanAbsDiff: number;
  normalizedDiff: number;
  rmsDiff: number;
  changedPixelRatio: number;
}

export interface SeamSheetOptions {
  /** 切点帧号列表（seam 模式必填）或采样帧号列表（board 模式省略时均匀自动采样）。 */
  frames?: readonly number[];
  /** true 时生成时间轴总览联系表（最多 4 列）；false（默认）生成 3 列切点三联叠影表。 */
  board?: boolean;
  /** 输出 PNG 文件路径。 */
  outPath: string;
  /** 可选：限制输出路径必须位于该根目录之内，防路径越界与符号链接逃逸。 */
  allowedRoot?: string;
  /** 单格缩略图宽度（像素，默认 480）。 */
  tileWidth?: number;
  /** board 模式列数（1–4，默认按帧数自动取 ≤ 4）。 */
  columns?: number;
  /** board 模式未显式传 frames 时的自动采样帧数（默认 12）。 */
  sampleCount?: number;
  /** 可选帧率覆盖值；缺省从 ffprobe 视频流读取。 */
  fps?: number;
  toolchain?: Toolchain;
  env?: Record<string, string>;
}

export interface SeamSheetReport {
  mode: 'seam' | 'board';
  videoPath: string;
  outPath: string;
  fps: number;
  totalFrames: number;
  width: number;
  height: number;
  columns: number;
  rows: number;
  tileWidth: number;
  tileHeight: number;
  frames: number[];
  seams: SeamPairStats[];
}

function round2(v: number): number {
  return goRound(v * 100) / 100 + 0;
}

function round4(v: number): number {
  return goRound(v * 10_000) / 10_000 + 0;
}

function assertOutputContained(outPath: string, allowedRoot: string): void {
  const rootReal = fs.realpathSync(path.resolve(allowedRoot));
  const outReal = resolveExisting(path.resolve(outPath));
  const rel = path.relative(rootReal, outReal);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error(`输出路径超出允许目录边界：${outPath}`);
  }
}

function computeSeamDiffStats(
  prev: RgbImage,
  next: RgbImage,
): Omit<SeamPairStats, 'cutFrame' | 'prevFrame' | 'nextFrame' | 'cutSeconds'> {
  const pixelCount = Math.min(prev.width * prev.height, next.width * next.height);
  if (pixelCount <= 0) {
    return { meanAbsDiff: 0, normalizedDiff: 0, rmsDiff: 0, changedPixelRatio: 0 };
  }
  const channels = pixelCount * 3;
  let absSum = 0;
  let sqSum = 0;
  let changedPixels = 0;
  for (let p = 0; p < pixelCount; p++) {
    const i = p * 3;
    const dr = Math.abs(prev.rgb[i]! - next.rgb[i]!);
    const dg = Math.abs(prev.rgb[i + 1]! - next.rgb[i + 1]!);
    const db = Math.abs(prev.rgb[i + 2]! - next.rgb[i + 2]!);
    absSum += dr + dg + db;
    sqSum += dr * dr + dg * dg + db * db;
    if (dr > 16 || dg > 16 || db > 16) changedPixels++;
  }
  const meanAbsDiff = absSum / channels;
  const rmsDiff = Math.sqrt(sqSum / channels);
  return {
    meanAbsDiff: round2(meanAbsDiff),
    normalizedDiff: round4(meanAbsDiff / 255),
    rmsDiff: round2(rmsDiff),
    changedPixelRatio: round4(changedPixels / pixelCount),
  };
}

function autoSampleFrames(totalFrames: number, sampleCount: number): number[] {
  const count = Math.max(1, Math.min(Math.trunc(sampleCount), totalFrames));
  if (count === 1) return [0];
  const set = new Set<number>();
  for (let i = 0; i < count; i++) {
    const idx = goRound((i * (totalFrames - 1)) / (count - 1));
    set.add(Math.max(0, Math.min(totalFrames - 1, idx)));
  }
  return [...set].sort((a, b) => a - b);
}

/** 单遍 FFmpeg select 精确抽取指定帧索引列表，返回 frameIndex -> PNG 路径映射。 */
function extractExactFramesBatch(
  toolchain: Toolchain,
  videoPath: string,
  sortedUniqueFrames: readonly number[],
  tileWidth: number,
  workDir: string,
): Map<number, string> {
  const ffmpeg = toolchain.ffmpegPath();
  const expr = sortedUniqueFrames.map((n) => `eq(n\\,${n})`).join('+');
  const pattern = path.join(workDir, 'frame-%06d.png');
  const ran = run(
    ffmpeg,
    [
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-i',
      videoPath,
      '-map',
      '0:v:0',
      '-vf',
      `select=${expr},scale=${tileWidth}:-2`,
      '-fps_mode',
      'vfr',
      '-pix_fmt',
      'rgb24',
      '-f',
      'image2',
      '-c:v',
      'png',
      pattern,
    ],
    toolchain.env,
  );
  if (ran.error) {
    throw new Error(`精确抽帧失败：${videoPath}（${firstLine(combined(ran))}）`);
  }
  const map = new Map<number, string>();
  for (let i = 0; i < sortedUniqueFrames.length; i++) {
    const frameIdx = sortedUniqueFrames[i]!;
    const file = path.join(workDir, `frame-${String(i + 1).padStart(6, '0')}.png`);
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
      throw new Error(`精确抽帧缺少第 ${frameIdx} 帧：${videoPath}`);
    }
    map.set(frameIdx, file);
  }
  return map;
}

/** 用 FFmpeg blend=all_mode=average 合成两帧的 50% 幽灵叠影 PNG。 */
function blendAverageOverlay(toolchain: Toolchain, prevPng: string, nextPng: string, destPng: string): Buffer {
  const ffmpeg = toolchain.ffmpegPath();
  const ran = run(
    ffmpeg,
    [
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-i',
      prevPng,
      '-i',
      nextPng,
      '-filter_complex',
      '[0:v][1:v]blend=all_mode=average',
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'image2',
      '-c:v',
      'png',
      destPng,
    ],
    toolchain.env,
  );
  if (ran.error || !fs.existsSync(destPng) || fs.statSync(destPng).size === 0) {
    throw new Error(`50% 叠影合成失败（${firstLine(combined(ran))}）`);
  }
  return fs.readFileSync(destPng);
}

/**
 * 构建切点三联幽灵叠影检查表 PNG（seam 模式）或时间轴总览联系表 PNG（board 模式）。
 */
export function buildSeamSheet(videoPath: string, opts: SeamSheetOptions): SeamSheetReport {
  if (!videoPath || !fs.existsSync(videoPath) || fs.statSync(videoPath).isDirectory()) {
    throw new Error(`找不到视频文件：${videoPath || '（空路径）'}`);
  }
  if (!opts.outPath || opts.outPath.trim() === '') {
    throw new Error('必须指定输出 PNG 路径（outPath）');
  }
  if (opts.allowedRoot) {
    assertOutputContained(opts.outPath, opts.allowedRoot);
  }

  const tileWidth = Math.trunc(opts.tileWidth ?? DefaultSeamTileWidth);
  if (!Number.isInteger(tileWidth) || tileWidth < 32) {
    throw new Error(`缩略图宽度必须为 ≥ 32 的整数，收到 ${opts.tileWidth}`);
  }

  const toolchain = opts.toolchain ?? newToolchain(opts.env ?? envMap());
  const media = toolchain.probe(videoPath);
  if (!media.video) throw new Error(`媒体文件不包含视频流：${videoPath}`);
  const fps = opts.fps && opts.fps > 0 ? opts.fps : videoFPS(media.video);
  if (!Number.isFinite(fps) || fps <= 0) throw new Error(`无法确定视频帧率：${videoPath}`);
  const totalFrames = toolchain.countFrames(videoPath);
  if (totalFrames <= 0) throw new Error(`视频总帧数无效：${videoPath}`);

  const isBoard = opts.board === true;
  let targetFrames: number[];
  let uniqueExtractFrames: number[];

  if (isBoard) {
    if (opts.frames && opts.frames.length > 0) {
      const seen = new Set<number>();
      for (const f of opts.frames) {
        if (!Number.isInteger(f) || f < 0 || f >= totalFrames) {
          throw new Error(`采样帧号 ${f} 越界：必须在 0..${totalFrames - 1} 之间（视频共 ${totalFrames} 帧）`);
        }
        seen.add(f);
      }
      targetFrames = [...seen].sort((a, b) => a - b);
    } else {
      targetFrames = autoSampleFrames(totalFrames, opts.sampleCount ?? DefaultBoardSampleCount);
    }
    uniqueExtractFrames = targetFrames;
  } else {
    if (!opts.frames || opts.frames.length === 0) {
      throw new Error('切点检查模式至少需要一个切点帧号（frames）');
    }
    if (totalFrames < 2) {
      throw new Error(`视频仅 ${totalFrames} 帧，无法生成切点三联叠影表`);
    }
    const seenCuts = new Set<number>();
    const needed = new Set<number>();
    for (const k of opts.frames) {
      if (!Number.isInteger(k) || k < 1 || k >= totalFrames) {
        throw new Error(`切点帧号 ${k} 越界：必须在 1..${totalFrames - 1} 之间（视频共 ${totalFrames} 帧）`);
      }
      seenCuts.add(k);
      needed.add(k - 1);
      needed.add(k);
    }
    targetFrames = [...seenCuts].sort((a, b) => a - b);
    uniqueExtractFrames = [...needed].sort((a, b) => a - b);
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-seam-sheet-'));
  try {
    const extracted = extractExactFramesBatch(toolchain, videoPath, uniqueExtractFrames, tileWidth, workDir);
    const tiles: ContactSheetTileInput[] = [];
    const seams: SeamPairStats[] = [];

    if (isBoard) {
      for (const f of targetFrames) {
        const png = fs.readFileSync(extracted.get(f)!);
        tiles.push({
          png,
          frame: f,
          atSeconds: f / fps,
          badge: `F${f} ${formatFixed(f / fps, 2)}s`,
        });
      }
      const columns = Math.max(
        1,
        Math.min(DefaultBoardMaxColumns, opts.columns ?? Math.min(DefaultBoardMaxColumns, tiles.length)),
      );
      const sheet = writeLabeledContactSheet(opts.outPath, tiles, { columns, tileWidth });
      return {
        mode: 'board',
        videoPath,
        outPath: opts.outPath,
        fps: round4(fps),
        totalFrames,
        width: sheet.width,
        height: sheet.height,
        columns: sheet.columns,
        rows: sheet.rows,
        tileWidth: sheet.tile_width,
        tileHeight: sheet.tile_height,
        frames: targetFrames,
        seams: [],
      };
    }

    for (let i = 0; i < targetFrames.length; i++) {
      const k = targetFrames[i]!;
      const prevFile = extracted.get(k - 1)!;
      const nextFile = extracted.get(k)!;
      const prevPng = fs.readFileSync(prevFile);
      const nextPng = fs.readFileSync(nextFile);
      const overlayFile = path.join(workDir, `overlay-${String(i + 1).padStart(4, '0')}.png`);
      const overlayPng = blendAverageOverlay(toolchain, prevFile, nextFile, overlayFile);
      const stats = computeSeamDiffStats(decodePngRgb(prevPng), decodePngRgb(nextPng));
      const cutSeconds = round4(k / fps);
      seams.push({
        cutFrame: k,
        prevFrame: k - 1,
        nextFrame: k,
        cutSeconds,
        ...stats,
      });
      tiles.push(
        { png: prevPng, frame: k - 1, atSeconds: (k - 1) / fps, badge: `C${i + 1} F${k - 1} OUT` },
        { png: overlayPng, frame: k, atSeconds: k / fps, badge: `50% OVERLAY d=${formatFixed(stats.meanAbsDiff, 1)}` },
        { png: nextPng, frame: k, atSeconds: k / fps, badge: `C${i + 1} F${k} IN` },
      );
    }

    const sheet = writeLabeledContactSheet(opts.outPath, tiles, { columns: 3, tileWidth });
    return {
      mode: 'seam',
      videoPath,
      outPath: opts.outPath,
      fps: round4(fps),
      totalFrames,
      width: sheet.width,
      height: sheet.height,
      columns: sheet.columns,
      rows: sheet.rows,
      tileWidth: sheet.tile_width,
      tileHeight: sheet.tile_height,
      frames: targetFrames,
      seams,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
