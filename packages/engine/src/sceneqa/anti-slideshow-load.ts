/**
 * 反“PPT 幻灯片味”导演门禁的数据类型与分镜计划加载器（anti-slideshow-load）。
 * 支持 OnSet TimingPlan、LaunchStoryboard、ShotDesigns、scenes 目录与通用分镜 JSON。
 */
import fs from 'node:fs';
import path from 'node:path';

export const AntiSlideshowSchemaVersion = 1;

export type TransitionCategory = 'carried' | 'basic' | 'cut';
export type AntiSlideshowSeverity = 'fail' | 'warn';
export type AntiSlideshowVerdict = 'pass' | 'warn' | 'fail';

export interface AntiSlideshowShot {
  id: string;
  duration_seconds?: number;
  transition_in?: string;
  transition_out?: string;
  handoff_bridge?: string;
  layout?: string;
  background?: string;
  camera_move?: string;
  chapter?: string;
}

export interface AntiSlideshowInput {
  source?: string;
  fps?: number;
  default_background?: string;
  shots: AntiSlideshowShot[];
}

export interface AntiSlideshowViolation {
  code: string;
  severity: AntiSlideshowSeverity;
  message: string;
  shots?: string[];
  suggestion: string;
}

export interface AntiSlideshowJoinDetail {
  from: string;
  to: string;
  raw_transition: string;
  category: TransitionCategory;
}

export interface AntiSlideshowReport {
  schema_version: number;
  source?: string;
  ok: boolean;
  verdict: AntiSlideshowVerdict;
  score: number;
  shot_count: number;
  total_duration_seconds: number;
  carried_joins: number;
  basic_joins: number;
  total_joins: number;
  carriedRatio: number;
  layoutDiversity: number;
  unique_layouts: number;
  max_consecutive_layout: number;
  dominant_background?: string;
  dominant_background_ratio: number;
  duration_cv: number | null;
  joins: AntiSlideshowJoinDetail[];
  violations: AntiSlideshowViolation[];
  suggestions: string[];
}

export interface AntiSlideshowOptions {
  longPieceSeconds?: number;
  minCarriedRatioFail?: number;
  minCarriedRatioWarn?: number;
}

function toRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function pickStr(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return undefined;
}

function pickNum(obj: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  }
  return undefined;
}

function readJsonFile(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function parseShotObject(raw: unknown, idx: number, defaultBg: string, defaultFps: number): AntiSlideshowShot | null {
  const obj = toRecord(raw);
  if (!obj) return null;
  const id = pickStr(obj, ['id', 'sceneId', 'scene_id', 'name']) ?? `shot-${String(idx + 1).padStart(2, '0')}`;
  const timing = toRecord(obj.timing);
  const enter = toRecord(timing?.enter);
  const handoff = toRecord(obj.handoff);
  const look = toRecord(timing?.look) ?? toRecord(obj.look) ?? toRecord(obj.palette);

  let duration = pickNum(obj, ['duration_seconds', 'durationSeconds', 'durationSec', 'duration']);
  if (duration === undefined) {
    const frames = pickNum(obj, ['frames']);
    if (frames !== undefined && defaultFps > 0) {
      duration = frames / defaultFps;
    } else if (timing) {
      const start = timing.start_frame;
      const end = timing.end_frame_exclusive;
      const tfps = typeof timing.fps === 'number' && timing.fps > 0 ? timing.fps : defaultFps;
      if (typeof start === 'number' && typeof end === 'number' && end > start && tfps > 0) {
        duration = (end - start) / tfps;
      }
    }
  }

  const transitionIn =
    pickStr(obj, ['transition_in', 'transitionIn', 'transition']) ??
    (handoff ? pickStr(handoff, ['device', 'type']) : undefined) ??
    (enter ? pickStr(enter, ['device']) : undefined);
  const transitionOut = pickStr(obj, ['transition_out', 'transitionOut']);
  const bridge =
    pickStr(obj, ['handoff_bridge', 'bridge']) ??
    (handoff ? pickStr(handoff, ['bridge']) : undefined) ??
    (enter ? pickStr(enter, ['bridge']) : undefined);
  const layout =
    pickStr(obj, [
      'layout',
      'layout_type',
      'layoutType',
      'subject',
      'visual_role',
      'template',
      'patternId',
      'pattern_id',
      'fxComponent',
    ]) ?? (typeof obj.act === 'string' && obj.act.trim() !== '' ? `act:${obj.act.trim()}` : undefined);
  const background =
    pickStr(obj, ['background', 'background_color', 'backgroundColor', 'bg']) ??
    (look ? pickStr(look, ['background', 'bg']) : undefined) ??
    (defaultBg || undefined);
  const cameraMove = pickStr(obj, ['camera_move', 'cameraMove', 'camera']);
  const chapter = pickStr(obj, ['chapter', 'act']);

  return {
    id,
    ...(duration !== undefined ? { duration_seconds: duration } : {}),
    ...(transitionIn ? { transition_in: transitionIn } : {}),
    ...(transitionOut ? { transition_out: transitionOut } : {}),
    ...(bridge ? { handoff_bridge: bridge } : {}),
    ...(layout ? { layout } : {}),
    ...(background ? { background } : {}),
    ...(cameraMove ? { camera_move: cameraMove } : {}),
    ...(chapter ? { chapter } : {}),
  };
}

function parseInputFromJson(parsed: unknown, source: string, fpsFallback: number): AntiSlideshowInput {
  if (Array.isArray(parsed)) {
    const shots = parsed
      .map((item, idx) => parseShotObject(item, idx, '', fpsFallback))
      .filter((s): s is AntiSlideshowShot => s !== null);
    return { source, fps: fpsFallback, shots };
  }
  const obj = toRecord(parsed);
  if (!obj) throw new Error(`分镜计划 JSON 根节点必须是对象或数组：${source}`);
  const fps = pickNum(obj, ['fps']) ?? fpsFallback;
  const look = toRecord(obj.look) ?? toRecord(obj.palette);
  const defaultBg =
    pickStr(obj, ['default_background', 'background', 'bg']) ??
    (look ? pickStr(look, ['background', 'bg']) : undefined) ??
    '';

  const list = obj.shots ?? obj.scenes ?? obj.storyboard;
  if (Array.isArray(list)) {
    const shots = list
      .map((item, idx) => parseShotObject(item, idx, defaultBg, fps))
      .filter((s): s is AntiSlideshowShot => s !== null);
    return { source, fps, default_background: defaultBg || undefined, shots };
  }
  const scenesMap = toRecord(obj.scenes);
  if (scenesMap) {
    const shots = Object.keys(scenesMap)
      .sort()
      .map((k, idx) => {
        const entry = toRecord(scenesMap[k]);
        return entry ? parseShotObject({ id: k, ...entry }, idx, defaultBg, fps) : null;
      })
      .filter((s): s is AntiSlideshowShot => s !== null);
    return { source, fps, default_background: defaultBg || undefined, shots };
  }
  throw new Error(`分镜计划中缺少 shots / scenes / storyboard 字段：${source}`);
}

/** 从分镜 JSON 文件或片场项目目录加载统一镜头列表。 */
export function loadAntiSlideshowInput(targetPath: string, fpsFallback = 30): AntiSlideshowInput {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`反幻灯片检查找不到目标路径：${targetPath}`);
  }
  const stat = fs.statSync(resolved);
  if (stat.isFile()) return parseInputFromJson(readJsonFile(resolved), resolved, fpsFallback);
  if (!stat.isDirectory()) {
    throw new Error(`反幻灯片检查仅支持 JSON 文件或项目/镜头目录：${targetPath}`);
  }

  const launchSb = path.join(resolved, 'production', 'launch', 'storyboard.json');
  const launchBrief = path.join(resolved, 'production', 'launch', 'launch-brief.json');
  const prodPlan = path.join(resolved, 'production', 'scene-plan.json');
  const rootPlan = path.join(resolved, 'scene-plan.json');
  const shotDesignsPath = path.join(resolved, 'production', 'shot-designs.json');
  const scenesDir = fs.existsSync(path.join(resolved, 'scenes')) ? path.join(resolved, 'scenes') : resolved;

  let base: AntiSlideshowInput | null = null;
  if (fs.existsSync(launchSb)) {
    base = parseInputFromJson(readJsonFile(launchSb), launchSb, fpsFallback);
    if (fs.existsSync(launchBrief)) {
      const brief = toRecord(readJsonFile(launchBrief));
      const palette = toRecord(brief?.palette);
      const bg = palette ? pickStr(palette, ['bg', 'background']) : undefined;
      if (bg) {
        base.default_background = bg;
        for (const s of base.shots) if (!s.background) s.background = bg;
      }
    }
  } else if (fs.existsSync(prodPlan)) {
    base = parseInputFromJson(readJsonFile(prodPlan), prodPlan, fpsFallback);
  } else if (fs.existsSync(rootPlan)) {
    base = parseInputFromJson(readJsonFile(rootPlan), rootPlan, fpsFallback);
  }

  const sceneById = new Map<string, AntiSlideshowShot>();
  const sceneOrder: string[] = [];
  if (fs.existsSync(scenesDir) && fs.statSync(scenesDir).isDirectory()) {
    const entries = fs.readdirSync(scenesDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sf = path.join(scenesDir, entry.name, 'scene.json');
      if (!fs.existsSync(sf)) continue;
      const parsed = parseShotObject(readJsonFile(sf), sceneOrder.length, base?.default_background ?? '', fpsFallback);
      if (parsed) {
        sceneById.set(parsed.id, parsed);
        sceneOrder.push(parsed.id);
      }
    }
  }

  const designById = new Map<string, AntiSlideshowShot>();
  if (fs.existsSync(shotDesignsPath)) {
    const parsedDesigns = parseInputFromJson(readJsonFile(shotDesignsPath), shotDesignsPath, fpsFallback);
    for (const s of parsedDesigns.shots) designById.set(s.id, s);
  }

  if (base) {
    base.shots = base.shots.map((shot) => {
      const fromScene = sceneById.get(shot.id);
      const fromDesign = designById.get(shot.id);
      return {
        ...fromScene,
        ...shot,
        layout: fromDesign?.layout ?? shot.layout ?? fromScene?.layout,
        transition_in: shot.transition_in ?? fromScene?.transition_in ?? fromDesign?.transition_in,
        handoff_bridge: shot.handoff_bridge ?? fromScene?.handoff_bridge,
        duration_seconds: shot.duration_seconds ?? fromScene?.duration_seconds,
        background: shot.background ?? fromScene?.background ?? base.default_background,
        camera_move: fromDesign?.camera_move ?? shot.camera_move,
      };
    });
    return base;
  }

  if (sceneOrder.length > 0) {
    const shots = sceneOrder.map((id) => {
      const s = sceneById.get(id)!;
      const d = designById.get(id);
      return {
        ...s,
        layout: d?.layout ?? s.layout,
        transition_in: s.transition_in ?? d?.transition_in,
        camera_move: d?.camera_move ?? s.camera_move,
      };
    });
    return { source: scenesDir, fps: fpsFallback, shots };
  }

  if (designById.size > 0) {
    return { source: shotDesignsPath, fps: fpsFallback, shots: [...designById.values()] };
  }

  throw new Error(
    `目录中未找到分镜计划（storyboard.json / scene-plan.json / shot-designs.json / scenes/*/scene.json）：${targetPath}`,
  );
}
