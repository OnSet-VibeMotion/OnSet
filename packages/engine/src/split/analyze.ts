import fs from 'node:fs';
import path from 'node:path';
import * as align from '../align';
import { totalFrames as framesOfSeconds } from '../frames';
import { goRound, goTrimSpace } from '../gofmt';
import { canvasOf } from '../scene';
import * as schedule from '../schedule';
import { loadStagePlan } from '../stage';
import { discoverScenes } from '../studio/scenes';
import { buildDefaultSplitPlan, buildSplitPlanFromCuts } from './planner';
import {
  type BoundaryGrade,
  loadSplitPlan,
  type SplitAnalysis,
  type SplitBoundaryCandidate,
  type SplitPlan,
  type SplitSceneBrief,
} from './types';
import { parseWavHeader, probeWavValley, type WavHeaderInfo } from './wav_rms';

export { buildDefaultSplitPlan, buildSplitPlanFromCuts };

const CleanGapMinMs = 120;
const CleanWavMaxDb = -60;
const TightOverflowMaxMs = 40;
const TightWavMaxDb = -50;

interface ScriptParagraph {
  index: number;
  chapter: string;
  plain: string;
}

function stripScriptMarkup(raw: string): string {
  return raw
    .replace(/@\{\/?[a-z0-9_-]+\}/gi, '')
    .replace(/<([^|<>]*)\|[^<>]*>/g, '$1')
    .replace(/[\t\n\f\r ]+/g, '');
}

function parseScriptParagraphs(root: string): ScriptParagraph[] {
  const file = path.join(root, 'production/script-final.md');
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  const paragraphs: ScriptParagraph[] = [];
  let curChapter = '';
  let idx = 0;
  for (const raw of text.replaceAll('\r\n', '\n').split('\n')) {
    const line = goTrimSpace(raw);
    if (!line) continue;
    if (line.startsWith('#')) {
      curChapter = goTrimSpace(line.replace(/^#+/, ''));
      continue;
    }
    idx++;
    paragraphs.push({ index: idx, chapter: curChapter, plain: stripScriptMarkup(line) });
  }
  return paragraphs;
}

function matchParagraphRange(
  sceneText: string,
  paragraphs: ScriptParagraph[],
  cursor: number,
): { range?: [number, number]; nextCursor: number } {
  const clean = sceneText.replace(/[\t\n\f\r ]+/g, '');
  if (!clean || paragraphs.length === 0) return { nextCursor: cursor };
  const hits: number[] = [];
  let remaining = clean;
  for (let i = cursor; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    if (!p.plain) continue;
    const exactIn = remaining.includes(p.plain);
    const head = p.plain.slice(0, Math.min(20, p.plain.length));
    const tail = p.plain.slice(Math.max(0, p.plain.length - 20));
    const bothEnds = p.plain.length >= 16 && remaining.includes(head) && remaining.includes(tail);
    const singleShortScene = hits.length === 0 && p.plain.includes(remaining) && remaining.length >= 8;
    if (exactIn || bothEnds || singleShortScene) {
      hits.push(p.index);
      const cutAt = remaining.indexOf(tail);
      if (cutAt >= 0) remaining = remaining.slice(cutAt + tail.length);
    } else if (hits.length > 0) {
      break;
    }
  }
  if (hits.length === 0) return { nextCursor: cursor };
  return { range: [hits[0], hits[hits.length - 1]], nextCursor: hits[hits.length - 1] };
}

function parseTargetMinutes(raw: unknown): [number, number] | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return [raw, raw];
  if (typeof raw !== 'string') return undefined;
  const m = /(\d+(?:\.\d+)?)\s*(?:[-–~到]\s*(\d+(?:\.\d+)?))?/.exec(raw);
  if (!m) return undefined;
  const lo = Number(m[1]);
  const hi = m[2] ? Number(m[2]) : lo;
  return lo > 0 && hi >= lo ? [lo, hi] : undefined;
}

function readSceneMeta(root: string): {
  title: string;
  targetMinutes?: [number, number];
  planSummaries: Map<string, { chapter?: string; summary?: string }>;
} {
  let title = path.basename(root);
  let targetMinutes: [number, number] | undefined;
  const cfgPath = path.join(root, 'production/production-config.json');
  if (fs.existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
      if (typeof cfg.title === 'string' && goTrimSpace(cfg.title)) title = goTrimSpace(cfg.title);
      const cb = cfg.contentBoundary as Record<string, unknown> | undefined;
      targetMinutes = parseTargetMinutes(cb?.targetDurationMinutes);
    } catch {
      /* ignore malformed optional config */
    }
  }
  const planSummaries = new Map<string, { chapter?: string; summary?: string }>();
  const spPath = path.join(root, 'production/scene-plan.json');
  if (fs.existsSync(spPath)) {
    try {
      const sp = JSON.parse(fs.readFileSync(spPath, 'utf8')) as { scenes?: Array<Record<string, unknown>> };
      for (const s of sp.scenes ?? []) {
        if (typeof s.id === 'string') {
          planSummaries.set(s.id, {
            chapter: typeof s.chapter === 'string' ? s.chapter : undefined,
            summary: typeof s.summary === 'string' ? s.summary : undefined,
          });
        }
      }
    } catch {
      /* ignore */
    }
  }
  return { title, targetMinutes, planSummaries };
}

function evaluateBoundary(
  afterRaw: Record<string, unknown>,
  beforeRaw: Record<string, unknown>,
  afterScene: SplitSceneBrief,
  beforeScene: SplitSceneBrief,
  fps: number,
  alignItems: align.Item[],
  wavPath: string,
  wavHeader: WavHeaderInfo | null,
  stageDeps: Map<string, string>,
): SplitBoundaryCandidate {
  const frame = afterScene.end_frame_exclusive;
  const timeSec = Math.round((frame / fps) * 1000) / 1000;
  let alignGapMs: number | null = null;
  let spanOverflowMs = 0;

  if (alignItems.length > 0) {
    for (const tok of alignItems) {
      if (tok.start + 0.005 < timeSec && timeSec < tok.end - 0.005) {
        const over = Math.min(timeSec - tok.start, tok.end - timeSec) * 1000;
        if (over > spanOverflowMs) spanOverflowMs = Math.round(over);
      }
    }
    let lastBeforeEnd = -1;
    let firstAfterStart = Number.POSITIVE_INFINITY;
    for (const tok of alignItems) {
      if (tok.end <= timeSec + 0.025) lastBeforeEnd = Math.max(lastBeforeEnd, tok.end);
      if (tok.start >= timeSec - 0.025 && tok.start < firstAfterStart) firstAfterStart = tok.start;
    }
    if (lastBeforeEnd >= 0 && Number.isFinite(firstAfterStart)) {
      alignGapMs = Math.max(0, Math.round((firstAfterStart - lastBeforeEnd) * 1000));
    }
  }

  let wavMinDb: number | null = null;
  let wavValleySec: number | null = null;
  if (wavHeader) {
    const probe = probeWavValley(wavPath, wavHeader, timeSec, 0.06, 0.01);
    if (probe) {
      wavMinDb = probe.minRmsDb;
      wavValleySec = probe.valleySeconds;
    }
  }

  const exitObj = (afterRaw.timing as Record<string, unknown> | undefined)?.exit as Record<string, unknown> | undefined;
  const enterObj = (beforeRaw.timing as Record<string, unknown> | undefined)?.enter as
    | Record<string, unknown>
    | undefined;
  const handoffDevice =
    (typeof exitObj?.device === 'string' && exitObj.device) ||
    (typeof enterObj?.device === 'string' && enterObj.device) ||
    undefined;
  const crossChapter =
    afterScene.chapter !== beforeScene.chapter || exitObj?.cross_chapter === true || enterObj?.cross_chapter === true;
  const stageDep = stageDeps.get(beforeScene.id);

  const warnings: string[] = [];
  let grade: BoundaryGrade = 'clean';
  const hasDeepSpan = spanOverflowMs > TightOverflowMaxMs;
  const hasGoodValley = wavMinDb === null || wavMinDb <= TightWavMaxDb;

  if (hasDeepSpan && !hasGoodValley) {
    grade = 'blocked';
    warnings.push(`切点横跨词元（压线 ${spanOverflowMs}ms）且附近无静音谷，禁止直接硬切`);
  } else if (hasDeepSpan) {
    grade = 'blocked';
    warnings.push(`切点劈断一句话内部（压线 ${spanOverflowMs}ms），建议吸附到邻近安全镜头边界`);
  } else {
    const cleanGap = alignGapMs === null || alignGapMs >= CleanGapMinMs;
    const cleanWav = wavMinDb === null || wavMinDb <= CleanWavMaxDb;
    if (!cleanGap || spanOverflowMs > 0 || !cleanWav) {
      grade = 'tight_safe';
      if (spanOverflowMs > 0) {
        warnings.push(`词元边缘轻微压线 ${spanOverflowMs}ms，切音频时将自动吸附谷底并施用微淡出保护`);
      } else if (alignGapMs !== null && alignGapMs < CleanGapMinMs) {
        warnings.push(`语流间隙较紧（${alignGapMs}ms），将自动施用微淡出与尾垫静音保护`);
      }
    }
    if (handoffDevice) {
      if (grade === 'clean' && crossChapter) grade = 'tight_safe';
      warnings.push(`存在视觉交接（${handoffDevice}），默认开启首尾 10 帧轻淡出/淡入收敛`);
    }
    if (stageDep) {
      if (grade === 'clean') grade = 'tight_safe';
      warnings.push(`下一镜依赖前置共享舞台状态（${stageDep}），升格专栏时将自动固化为静态初始状态`);
    }
  }

  return {
    after_scene_id: afterScene.id,
    before_scene_id: beforeScene.id,
    after_index: afterScene.index,
    frame,
    time_seconds: timeSec,
    align_gap_ms: alignGapMs,
    span_overflow_ms: spanOverflowMs,
    wav_min_rms_db: wavMinDb,
    wav_valley_seconds: wavValleySec,
    handoff_device: handoffDevice,
    cross_chapter: crossChapter,
    stage_dependency: stageDep,
    grade,
    warnings,
  };
}

/** 只读扫描整个项目，产出镜头摘要、全部候选切点三色评估与默认拆集方案。 */
export function analyzeSplitCandidates(projectRoot: string): SplitAnalysis {
  const root = fs.realpathSync(projectRoot);
  const { widthPx, heightPx, fps } = canvasOf(root, 'frame.md');
  const scenesDir = path.join(root, 'scenes');
  const planned = schedule.plan(scenesDir);
  if (planned.length === 0) throw new Error('项目里没有找到任何镜头目录（scenes/）');

  const discovered = new Map(discoverScenes(root).map((s) => [s.id, s]));
  const { title, targetMinutes, planSummaries } = readSceneMeta(root);
  const paragraphs = parseScriptParagraphs(root);

  const rawById = new Map<string, Record<string, unknown>>();
  const scenes: SplitSceneBrief[] = [];
  let cumFrames = 0;
  let paraCursor = 0;

  for (let i = 0; i < planned.length; i++) {
    const sc = planned[i];
    const sjPath = path.join(sc.directory, 'scene.json');
    const raw = JSON.parse(fs.readFileSync(sjPath, 'utf8')) as Record<string, unknown>;
    rawById.set(sc.id, raw);
    const timing = (raw.timing as Record<string, unknown> | undefined) ?? {};
    const startFrame = typeof timing.start_frame === 'number' ? timing.start_frame : cumFrames;
    const endFrame =
      typeof timing.end_frame_exclusive === 'number'
        ? timing.end_frame_exclusive
        : startFrame + Math.max(1, framesOfSeconds(sc.duration_seconds, fps));
    cumFrames = endFrame;
    const text = typeof raw.text === 'string' ? raw.text : '';
    const matched = matchParagraphRange(text, paragraphs, paraCursor);
    paraCursor = matched.nextCursor;
    const disc = discovered.get(sc.id);
    const planInfo = planSummaries.get(sc.id);
    const chapter = (typeof timing.chapter === 'string' && timing.chapter) || planInfo?.chapter || `第 ${i + 1} 镜`;
    const firstLine = goTrimSpace(text.split('\n')[0] ?? '').slice(0, 60);
    const look =
      timing.look && typeof timing.look === 'object' && !Array.isArray(timing.look)
        ? (timing.look as Record<string, string>)
        : undefined;

    scenes.push({
      id: sc.id,
      index: i,
      chapter,
      start_frame: startFrame,
      end_frame_exclusive: endFrame,
      duration_seconds: goRound(((endFrame - startFrame) / fps) * 1000) / 1000,
      ...(matched.range ? { paragraph_range: matched.range } : {}),
      summary: planInfo?.summary ?? firstLine,
      first_line: firstLine,
      exists: disc?.exists ?? fs.existsSync(path.join(sc.directory, sc.output || 'out.mp4')),
      stale: disc?.stale ?? false,
      ...(look ? { look } : {}),
    });
  }

  const alignPath = path.join(root, 'production/audio/align.json');
  const hasAlign = fs.existsSync(alignPath);
  let alignItems: align.Item[] = [];
  if (hasAlign) {
    try {
      alignItems = align.loadEvidence(alignPath);
    } catch {
      alignItems = [];
    }
  }

  const voicePath = path.join(root, 'production/audio/voice.wav');
  const hasVoice = fs.existsSync(voicePath);
  const wavHeader = hasVoice ? parseWavHeader(voicePath) : null;

  const stageDeps = new Map<string, string>();
  try {
    const stagePlan = loadStagePlan(root);
    for (const entry of stagePlan) {
      for (const shot of entry.shots) {
        if (shot.enter_state_from) stageDeps.set(shot.scene_id, shot.enter_state_from);
      }
    }
  } catch {
    /* ignore malformed optional stage-plan */
  }

  const boundaries: SplitBoundaryCandidate[] = [];
  for (let i = 0; i < scenes.length - 1; i++) {
    boundaries.push(
      evaluateBoundary(
        rawById.get(scenes[i].id) ?? {},
        rawById.get(scenes[i + 1].id) ?? {},
        scenes[i],
        scenes[i + 1],
        fps,
        alignItems,
        voicePath,
        wavHeader,
        stageDeps,
      ),
    );
  }

  const totalFrames = scenes[scenes.length - 1].end_frame_exclusive;
  const analysis: SplitAnalysis = {
    project_root: root,
    project_name: path.basename(root),
    project_title: title,
    fps,
    width_px: widthPx,
    height_px: heightPx,
    total_frames: totalFrames,
    duration_seconds: goRound((totalFrames / fps) * 1000) / 1000,
    ...(targetMinutes ? { target_duration_minutes: targetMinutes } : {}),
    has_voice: hasVoice,
    has_align: hasAlign,
    has_cue_sheet: fs.existsSync(path.join(root, 'production/audio/cue-sheet.json')),
    scenes,
    boundaries,
    default_plan: undefined as unknown as SplitPlan,
  };
  analysis.default_plan = buildDefaultSplitPlan(analysis);
  try {
    const saved = loadSplitPlan(root);
    if (saved) analysis.saved_plan = saved;
  } catch {
    /* ignore invalid old plan */
  }
  return analysis;
}
