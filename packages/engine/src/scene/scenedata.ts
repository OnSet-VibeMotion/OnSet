//
// 本文件生成镜头局部数据文件 onset-scene.js，并据此拼装提示词里的时间合同段。
//
// 渲染器过去要自己从完整字幕里减去镜头的全局起点，再按帧率换算——每个镜头
// 各算一遍，取整口径各不相同。现在局部帧号由 onset 统一算好，写成
// window.ONSET_SCENE 交给 composition 直接读，提示词里的表格与它同源。
import fs from 'node:fs';
import path from 'node:path';
import { frameOf } from '../frames';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { marshalIndent, sortedKeys } from '../gojson';
import * as reads from '../reads';
import * as srt from '../srt';
import { contained, frameSource, readFrameFrontmatter, type Scene, sceneCanvas } from './scene';
import { sanitizeBridgeText } from './scenedata_prompt';
import {
  type Handoff,
  handoffIsZero,
  type Look,
  loadPhraseTimelineIn,
  lookIsZero,
  lookToJSON,
  type PhraseTimeline,
} from './timing';

export { handoffSection, timingSection } from './scenedata_prompt';

/** 写进镜头目录的局部数据文件名。 */
export const SceneDataFile = 'onset-scene.js';

/** onset-scene.js 的结构版本。字段名由运行时库按名读取，不得改名。 */
export const SceneDataSchema = 1;

/**
 * window.ONSET_SCENE.handoff 的单侧交接契约（入场或出场）。
 * carry 与清理后的 bridge 同源，供脚本与 scene-kit 直接读取跨镜承接信息。
 */
export interface SceneDataHandoffSide {
  peer: string;
  device: string;
  bridge: string;
  carry: string;
  cross_chapter: boolean;
  style_shift: string;
  peer_film_style: string;
}

/** window.ONSET_SCENE.handoff 的结构；未声明任何交接时整体省略。 */
export interface SceneDataHandoff {
  enter: SceneDataHandoffSide | null;
  exit: SceneDataHandoffSide | null;
}

/**
 * window.ONSET_SCENE 的内容。帧号除 start_frame 外都是镜头局部帧：
 * 0 是本镜头第一帧。区间左闭右开。
 */
export interface SceneData {
  schema: number;
  scene_id: string;
  fps: number;
  frames: number;
  width_px: number;
  height_px: number;
  duration_seconds: number;
  start_frame: number | null;
  safe_area: Record<string, unknown>;
  /** frame.md 的字幕版式约束（字号范围、最大宽度、行数、每行字数、行高、断句规则），原样搬运；没有配色，配色由镜头定。 */
  subtitles: unknown;
  cues: LocalCue[];
  phrases: LocalPhrase[];
  /** 全片配色，分镜计划没写 look 时为 null（JSON 里省略）。 */
  look: Look | null;
  /** 镜头交接契约（enter / exit），均未声明时为 null（JSON 里省略）。 */
  handoff: SceneDataHandoff | null;
  /** 本镜头声明的动效标识列表，未声明时为空数组（JSON 里省略）。 */
  motion_effects: string[];
}

/** 落在本镜头内的一条字幕，已裁到 [0, frames)。 */
export interface LocalCue {
  index: number;
  text: string;
  start_frame: number;
  end_frame_exclusive: number;
}

/**
 * 落在本镜头内的一条短语，已裁到 [0, frames)。
 * min_readable_frames 按 reads 的阅读速度判据算出。
 */
export interface LocalPhrase {
  phrase_id: string;
  text: string;
  start_frame: number;
  end_frame_exclusive: number;
  min_readable_frames: number;
}

/**
 * 算出镜头的局部数据。没有 timing 块的镜头不知道自己在全片里
 * 的位置，cues 与 phrases 为空数组、start_frame 为 null。
 */
export function buildSceneData(s: Scene): SceneData {
  const canvas = sceneCanvas(s);
  const data: SceneData = {
    schema: SceneDataSchema,
    scene_id: s.id,
    fps: canvas.fps,
    frames: goRound(s.duration_seconds * canvas.fps),
    width_px: canvas.widthPx,
    height_px: canvas.heightPx,
    duration_seconds: s.duration_seconds,
    start_frame: null,
    safe_area: {},
    subtitles: null,
    cues: [],
    phrases: [],
    look: null,
    handoff: null,
    motion_effects: s.motion_effects.length > 0 ? [...s.motion_effects] : [],
  };
  const source = frameSource(s);
  if (source) {
    // frame.md 里的这两块原样搬运。用 any 接收，写错类型也不会让整份 frontmatter 解析失败。
    const extras = readFrameFrontmatter(source.directory, source.file);
    const area = extras.safe_area;
    if (area !== null && typeof area === 'object' && !Array.isArray(area))
      data.safe_area = area as Record<string, unknown>;
    data.subtitles = extras.subtitles ?? null;
  }
  const t = s.timing;
  if (t === null) return data;
  const start = t.start_frame;
  data.start_frame = start;
  if (!lookIsZero(t.look)) data.look = { ...t.look };
  const enterHandoff = handoffIsZero(t.enter) ? null : toSceneDataHandoffSide(t.enter);
  const exitHandoff = handoffIsZero(t.exit) ? null : toSceneDataHandoffSide(t.exit);
  if (enterHandoff || exitHandoff) data.handoff = { enter: enterHandoff, exit: exitHandoff };
  const transcript = contained(s.directory, s.transcript, 'transcript');
  let cues: srt.Cue[];
  try {
    cues = srt.readCues(transcript);
  } catch (err) {
    throw new Error(`transcript ${s.transcript}：${(err as Error).message}`, { cause: err });
  }
  data.cues = localCues(cues, start, data.frames, canvas.fps);
  if (t.phrases !== '')
    data.phrases = localPhrases(
      loadPhraseTimelineIn(s.directory, t.phrases, canvas.fps),
      start,
      data.frames,
      canvas.fps,
    );
  return data;
}

/** 全片字幕里落在本镜头 [start, start + frames) 的几条，换成局部帧并裁到镜头内。渲染记录按内容比字幕时也用它。 */
export function localCues(cues: readonly srt.Cue[], start: number, frames: number, fps: number): LocalCue[] {
  const out: LocalCue[] = [];
  for (const c of cues) {
    const clipped = clipLocal(frameOf(c.start_seconds, fps), frameOf(c.end_seconds, fps), start, frames);
    if (!clipped) continue;
    out.push({ index: c.index, text: c.text, start_frame: clipped[0], end_frame_exclusive: clipped[1] });
  }
  return out;
}

/** 短语时间轴里落在本镜头的几条，同 localCues。 */
export function localPhrases(timeline: PhraseTimeline, start: number, frames: number, fps: number): LocalPhrase[] {
  const out: LocalPhrase[] = [];
  for (const p of timeline.phrases ?? []) {
    const clipped = clipLocal(p.start_frame, p.end_frame_exclusive, start, frames);
    if (!clipped) continue;
    out.push({
      phrase_id: p.phrase_id,
      text: p.source_text,
      start_frame: clipped[0],
      end_frame_exclusive: clipped[1],
      min_readable_frames: reads.requiredFrames(reads.units(p.source_text), fps, reads.Defaults),
    });
  }
  return out;
}

/**
 * 把全局区间 [from, to) 换成相对 offset 的局部区间并裁到 [0, frames)。
 * 与本镜头不重叠（含裁完为空）时返回 null。
 */
function clipLocal(from: number, to: number, offset: number, frames: number): [number, number] | null {
  from = Math.max(from - offset, 0);
  to = Math.min(to - offset, frames);
  return from < to ? [from, to] : null;
}

/** Go 的 map[string]any 按键排序输出；YAML 里嵌套的映射同理。 */
function goMapValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(goMapValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = goMapValue(item);
    return sortedKeys(out);
  }
  return value;
}

function toSceneDataHandoffSide(h: Handoff): SceneDataHandoffSide {
  const clean = sanitizeBridgeText(h.bridge);
  return {
    peer: h.peer,
    device: h.device,
    bridge: clean,
    carry: clean,
    cross_chapter: h.cross_chapter,
    style_shift: h.style_shift,
    peer_film_style: h.peer_film_style,
  };
}

function handoffSideToJSON(h: SceneDataHandoffSide): unknown {
  return {
    peer: h.peer,
    device: h.device,
    bridge: h.bridge,
    carry: h.carry || undefined,
    cross_chapter: h.cross_chapter || undefined,
    style_shift: h.style_shift || undefined,
    peer_film_style: h.peer_film_style || undefined,
  };
}

/** 按 Go 的字段顺序与 omitempty 构造 SceneData 的 JSON 值。 */
export function sceneDataToJSON(data: SceneData): unknown {
  return {
    schema: data.schema,
    scene_id: data.scene_id,
    fps: data.fps,
    frames: data.frames,
    width_px: data.width_px,
    height_px: data.height_px,
    duration_seconds: data.duration_seconds,
    start_frame: data.start_frame,
    safe_area: goMapValue(data.safe_area),
    subtitles: goMapValue(data.subtitles),
    cues: data.cues.map((c) => ({
      index: c.index,
      text: c.text,
      start_frame: c.start_frame,
      end_frame_exclusive: c.end_frame_exclusive,
    })),
    phrases: data.phrases.map((p) => ({
      phrase_id: p.phrase_id,
      text: p.text,
      start_frame: p.start_frame,
      end_frame_exclusive: p.end_frame_exclusive,
      min_readable_frames: p.min_readable_frames,
    })),
    look: data.look ? lookToJSON(data.look) : undefined,
    handoff: data.handoff
      ? {
          enter: data.handoff.enter ? handoffSideToJSON(data.handoff.enter) : undefined,
          exit: data.handoff.exit ? handoffSideToJSON(data.handoff.exit) : undefined,
        }
      : undefined,
    motion_effects: data.motion_effects.length > 0 ? [...data.motion_effects] : undefined,
  };
}

/**
 * onset-scene.js 的完整内容。map 的键按字节序排序，同样的输入总是得到同样的字节。
 */
export function encodeSceneData(data: SceneData): string {
  let body: string;
  try {
    body = marshalIndent(sceneDataToJSON(data));
  } catch (err) {
    throw new Error(`镜头局部数据无法编码为 JSON：${(err as Error).message}`, { cause: err });
  }
  return '// 由 onset 生成，勿手改。\n' + 'window.ONSET_SCENE = ' + body + ';\n';
}

/** 原子写出 <镜头目录>/onset-scene.js。内容不变时不重写。 */
export function writeSceneData(s: Scene): void {
  const body = Buffer.from(encodeSceneData(buildSceneData(s)), 'utf8');
  const file = path.join(s.directory, SceneDataFile);
  try {
    if (fs.readFileSync(file).equals(body)) return;
  } catch {
    // 不存在就写。
  }
  atomicWrite(file, body, 0o644);
}
