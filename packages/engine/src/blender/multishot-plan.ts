/**
 * Pure Node input resolution, manifest parsing, and offline planning helpers
 * for multi-shot Blender assembly (`multishot-assemble.ts`).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { StitchBumpersResult, stitchVideoWithBumpers } from '../brandbumper';
import type * as concat from '../concat';
import { compareBytes } from '../gojson';
import type { MixCue, mixProgram, Toolchain } from '../mediaprobe';
import { absolutePath, existingFile, outputPath, parseResolution, parseSafeArea, type SafeArea } from './paths';
import { type AssSubtitleLayout, generateAssSubtitles, loadSubtitleCues } from './subtitles-ass';

export interface AssembleShotEntry {
  id: string;
  path: string;
}

export interface AssembleManifest {
  version?: 1;
  canvas?: string;
  width?: number;
  height?: number;
  fps?: number;
  shots: Array<string | { id?: string; video?: string; path?: string }>;
  subtitles?: string;
  audio?: {
    voice?: string;
    primary_music?: string;
    cues?: MixCue[];
  };
  brand_intro?: boolean;
  brand_outro?: boolean;
}

export interface BurnSubtitlesArgs {
  inputVideo: string;
  assPath: string;
  outputVideo: string;
  hasAudio: boolean;
  signal?: AbortSignal;
}

export interface AssembleBlenderOptions {
  input: string;
  out: string;
  width?: number;
  height?: number;
  fps?: number;
  subtitles?: string;
  noSubtitles?: boolean;
  assOut?: string;
  safeArea?: string | readonly number[];
  fontName?: string;
  fontSize?: number;
  maxCharsPerLine?: number;
  voice?: string;
  primaryMusic?: string;
  audioCues?: readonly MixCue[];
  brandIntro?: boolean;
  brandOutro?: boolean;
  dryRun?: boolean;
  env?: Record<string, string>;
  signal?: AbortSignal;
  toolchain?: Toolchain;
  concatRunner?: Pick<concat.Runner, 'normalize' | 'concat'>;
  mixProgramFn?: typeof mixProgram;
  stitchBumpersFn?: typeof stitchVideoWithBumpers;
  burnSubtitlesFn?: (args: BurnSubtitlesArgs) => Promise<void>;
}

export interface BlenderAssemblePlan {
  source_kind: 'directory' | 'manifest';
  input: string;
  out: string;
  shots: AssembleShotEntry[];
  width?: number;
  height?: number;
  fps?: number;
  subtitles?: string;
  ass_out?: string;
  cue_count: number;
  subtitle_layout?: AssSubtitleLayout;
  voice?: string;
  primary_music?: string;
  audio_cue_count: number;
  brand_intro: boolean;
  brand_outro: boolean;
  stages: string[];
}

export interface InternalAssemblePlan extends BlenderAssemblePlan {
  _safeArea?: SafeArea;
  _audioCues: MixCue[];
}

export interface BlenderAssembleDryRunResult {
  ok: true;
  dry_run: true;
  plan: BlenderAssemblePlan;
}

export interface BlenderAssembleResult {
  ok: true;
  dry_run: false;
  out: string;
  manifest_path: string;
  ass_path?: string;
  stages: string[];
  shot_count: number;
  cue_count: number;
  width: number;
  height: number;
  fps: number;
  has_audio: boolean;
  normalized_shots: string[];
  audio_mix?: Record<string, unknown>;
  brand_bumpers?: StitchBumpersResult;
}

function readJsonFile(filePath: string): Record<string, unknown> | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function resolveShotVideoInDir(dir: string, dirName: string): string | null {
  const sceneMeta = readJsonFile(path.join(dir, 'scene.json'));
  if (typeof sceneMeta?.output === 'string' && sceneMeta.output.trim()) {
    const candidate = path.resolve(dir, sceneMeta.output);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  const renderMeta = readJsonFile(path.join(dir, 'render-manifest.json'));
  if (typeof renderMeta?.video === 'string' && renderMeta.video.trim()) {
    const candidate = path.resolve(dir, renderMeta.video);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  for (const name of ['blender.mp4', `${dirName}.mp4`]) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  const mp4s = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && !entry.name.startsWith('.') && path.extname(entry.name).toLowerCase() === '.mp4',
    )
    .map((entry) => entry.name)
    .sort(compareBytes);
  return mp4s.length === 1 ? path.join(dir, mp4s[0]!) : null;
}

function resolveRelativeFile(raw: string, baseDir: string, label: string, ext?: string): string {
  const candidate = path.isAbsolute(raw) ? raw : path.resolve(baseDir, raw);
  return existingFile(candidate, label, ext);
}

export function resolveAssembleInputs(inputPath: string): {
  sourceKind: 'directory' | 'manifest';
  shots: AssembleShotEntry[];
  manifest?: AssembleManifest;
  baseDir: string;
} {
  const resolved = absolutePath(inputPath, '--input');
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch (err) {
    throw new Error(`输入路径不存在或不可读：${resolved}`, { cause: err });
  }

  if (stat.isFile()) {
    if (path.extname(resolved).toLowerCase() !== '.json') {
      throw new Error(`manifest 输入必须是 .json 文件：${inputPath}`);
    }
    const baseDir = path.dirname(resolved);
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8')) as unknown;
    const manifest: AssembleManifest = Array.isArray(parsed)
      ? { shots: parsed as AssembleManifest['shots'] }
      : (parsed as AssembleManifest);
    if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.shots) || manifest.shots.length === 0) {
      throw new Error(`装配清单缺少非空 shots 数组：${resolved}`);
    }
    const shots = manifest.shots.map((item, idx) => {
      const rawPath = typeof item === 'string' ? item : (item?.video ?? item?.path ?? '');
      if (!rawPath || typeof rawPath !== 'string') {
        throw new Error(`装配清单 shots[${idx}] 缺少视频路径`);
      }
      const file = resolveRelativeFile(rawPath, baseDir, `shots[${idx}]`, '.mp4');
      const id =
        typeof item === 'object' && typeof item?.id === 'string' && item.id.trim()
          ? item.id.trim()
          : path.basename(file, path.extname(file));
      return { id, path: file };
    });
    return { sourceKind: 'manifest', shots, manifest, baseDir };
  }

  if (!stat.isDirectory()) throw new Error(`输入路径必须是目录或 manifest JSON：${resolved}`);
  const entries = fs
    .readdirSync(resolved, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith('.'))
    .sort((a, b) => compareBytes(a.name, b.name));

  const directMp4s = entries
    .filter((entry) => entry.isFile() && path.extname(entry.name).toLowerCase() === '.mp4')
    .map((entry) => ({
      id: path.basename(entry.name, path.extname(entry.name)),
      path: path.join(resolved, entry.name),
    }));
  if (directMp4s.length > 0) return { sourceKind: 'directory', shots: directMp4s, baseDir: resolved };

  const dirShots: AssembleShotEntry[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const video = resolveShotVideoInDir(path.join(resolved, entry.name), entry.name);
    if (video) dirShots.push({ id: entry.name, path: video });
  }
  if (dirShots.length === 0) throw new Error(`目录中没有找到可装配的 .mp4 镜头：${resolved}`);
  return { sourceKind: 'directory', shots: dirShots, baseDir: resolved };
}

function resolveDimensions(
  opts: AssembleBlenderOptions,
  manifest?: AssembleManifest,
): { width?: number; height?: number; fps?: number } {
  let width = opts.width ?? manifest?.width;
  let height = opts.height ?? manifest?.height;
  if ((width === undefined || height === undefined) && manifest?.canvas) {
    const parsed = parseResolution(manifest.canvas);
    width = width ?? parsed.width;
    height = height ?? parsed.height;
  }
  const fps = opts.fps ?? manifest?.fps;
  if (fps !== undefined && (!Number.isInteger(fps) || fps < 1 || fps > 240)) {
    throw new Error('fps 必须是 1..240 的整数');
  }
  return { width, height, fps };
}

function resolveAudio(opts: AssembleBlenderOptions, manifest: AssembleManifest | undefined, baseDir: string) {
  const voiceRaw = opts.voice ?? manifest?.audio?.voice;
  const musicRaw = opts.primaryMusic ?? manifest?.audio?.primary_music;
  if (voiceRaw && musicRaw) throw new Error('--voice 与 --music 不能同时指定');
  const voice = voiceRaw ? resolveRelativeFile(voiceRaw, baseDir, '--voice') : undefined;
  const primaryMusic = musicRaw ? resolveRelativeFile(musicRaw, baseDir, '--music') : undefined;
  const audioCues = [...(opts.audioCues ?? manifest?.audio?.cues ?? [])];
  return { voice, primaryMusic, audioCues };
}

export function planBlenderAssembly(opts: AssembleBlenderOptions): InternalAssemblePlan {
  const { sourceKind, shots, manifest, baseDir } = resolveAssembleInputs(opts.input);
  const outPath = outputPath(opts.out, '--out', '.mp4');
  const safeArea = parseSafeArea(opts.safeArea);
  const dims = resolveDimensions(opts, manifest);
  const { voice, primaryMusic, audioCues } = resolveAudio(opts, manifest, baseDir);

  const subRaw = opts.noSubtitles ? undefined : (opts.subtitles ?? manifest?.subtitles);
  const subtitles = subRaw ? resolveRelativeFile(subRaw, baseDir, '--subtitles') : undefined;
  const assOut = subtitles
    ? outputPath(
        opts.assOut ?? path.join(path.dirname(outPath), `${path.basename(outPath, '.mp4')}.ass`),
        '--ass-out',
        '.ass',
      )
    : undefined;

  let cueCount = 0;
  let subtitleLayout: AssSubtitleLayout | undefined;
  if (subtitles) {
    const cues = loadSubtitleCues(subtitles, { fps: dims.fps });
    cueCount = cues.length;
    subtitleLayout = generateAssSubtitles(cues, {
      width: dims.width ?? 1920,
      height: dims.height ?? 1080,
      safeArea,
      fontName: opts.fontName,
      fontSize: opts.fontSize,
      maxCharsPerLine: opts.maxCharsPerLine,
    }).layout;
  }

  const brandIntro = Boolean(opts.brandIntro ?? manifest?.brand_intro);
  const brandOutro = Boolean(opts.brandOutro ?? manifest?.brand_outro);
  const stages = ['concat'];
  if (voice || primaryMusic) stages.push('audio-mix');
  if (subtitles) stages.push('subtitles-ass');
  if (brandIntro || brandOutro) stages.push('brand-bumper');

  return {
    source_kind: sourceKind,
    input: absolutePath(opts.input, '--input'),
    out: outPath,
    shots,
    ...(dims.width !== undefined ? { width: dims.width } : {}),
    ...(dims.height !== undefined ? { height: dims.height } : {}),
    ...(dims.fps !== undefined ? { fps: dims.fps } : {}),
    ...(subtitles ? { subtitles, ass_out: assOut } : {}),
    cue_count: cueCount,
    ...(subtitleLayout ? { subtitle_layout: subtitleLayout } : {}),
    ...(voice ? { voice } : {}),
    ...(primaryMusic ? { primary_music: primaryMusic } : {}),
    audio_cue_count: audioCues.length,
    brand_intro: brandIntro,
    brand_outro: brandOutro,
    stages,
    _safeArea: safeArea,
    _audioCues: audioCues,
  };
}

export function publicPlan(plan: InternalAssemblePlan): BlenderAssemblePlan {
  const { _safeArea: _, _audioCues: __, ...rest } = plan;
  return rest;
}
