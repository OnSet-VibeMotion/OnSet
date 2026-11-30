import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { goTrimSpace } from '../gofmt';
import { marshalIndent } from '../gojson';
import { rejectSymlinkPath } from '../project';

export const SplitPlanSchema = 1;
export const SplitPlanFile = 'production/split-plan.json';
export const DefaultExportsSubdir = 'exports/episodes';
export const DefaultClosingHoldFrames = 15;
export const DefaultAudioMicroFadeMs = 12;
export const DefaultBoundaryVisualFadeFrames = 10;
export const DefaultOutroCardFrames = 45;

export type BoundaryGrade = 'clean' | 'tight_safe' | 'blocked';
export type SplitReuseStrategy = 'clone_or_hardlink' | 'copy';
export type SplitModeStage = 'post_render' | 'pre_render';

export interface SplitBoundaryCandidate {
  after_scene_id: string;
  before_scene_id: string;
  after_index: number;
  frame: number;
  time_seconds: number;
  align_gap_ms: number | null;
  span_overflow_ms: number;
  wav_min_rms_db: number | null;
  wav_valley_seconds: number | null;
  handoff_device?: string;
  cross_chapter: boolean;
  stage_dependency?: string;
  grade: BoundaryGrade;
  warnings: string[];
}

export interface SplitSceneBrief {
  id: string;
  index: number;
  chapter: string;
  start_frame: number;
  end_frame_exclusive: number;
  duration_seconds: number;
  paragraph_range?: [number, number];
  summary: string;
  first_line: string;
  exists: boolean;
  stale: boolean;
  look?: Record<string, string>;
}

export interface SplitOutroCardOptions {
  enabled: boolean;
  duration_frames?: number;
  subtitle?: string;
}

export interface SplitOptions {
  closing_hold_frames: number;
  audio_micro_fade_ms: number;
  boundary_visual_fade_frames: number;
  remix_audio: boolean;
  outro_card?: SplitOutroCardOptions;
  reuse_strategy?: SplitReuseStrategy;
}

export interface SplitEpisodeBoundarySummary {
  grade: BoundaryGrade;
  align_gap_ms: number | null;
  wav_min_rms_db: number | null;
  handoff_device?: string;
  stage_dependency?: string;
  warnings: string[];
}

export interface SplitEpisodeSpec {
  episode: number;
  slug: string;
  title: string;
  scene_ids: string[];
  paragraph_range?: [number, number];
  start_frame: number;
  end_frame_exclusive: number;
  audio_start_seconds: number;
  audio_end_seconds: number;
  rationale?: string;
  boundary_right?: SplitEpisodeBoundarySummary;
}

export interface SplitSourceFingerprint {
  fps: number;
  total_frames: number;
  scene_count: number;
  voice_sha256?: string;
}

export interface SplitPlan {
  schema: 1;
  plan_id: string;
  mode_stage: SplitModeStage;
  source_fingerprint: SplitSourceFingerprint;
  options: SplitOptions;
  episodes: SplitEpisodeSpec[];
}

export interface SplitAnalysis {
  project_root: string;
  project_name: string;
  project_title: string;
  fps: number;
  width_px: number;
  height_px: number;
  total_frames: number;
  duration_seconds: number;
  target_duration_minutes?: [number, number];
  has_voice: boolean;
  has_align: boolean;
  has_cue_sheet: boolean;
  scenes: SplitSceneBrief[];
  boundaries: SplitBoundaryCandidate[];
  default_plan: SplitPlan;
  saved_plan?: SplitPlan;
}

export interface SplitExportEpisodeResult {
  episode: number;
  slug: string;
  title: string;
  dir: string;
  video: string;
  srt?: string;
  summary: string;
  machine_qc?: string;
  frames: number;
  duration_seconds: number;
  integrated_lufs?: number;
  true_peak_dbtp?: number;
  reencoded_boundary_scenes: number;
}

export interface SplitExportResult {
  plan_id: string;
  output_dir: string;
  manifest: string;
  elapsed_ms: number;
  reused_scenes: number;
  episodes: SplitExportEpisodeResult[];
}

export interface SplitPromoteEpisodeResult {
  episode: number;
  slug: string;
  title: string;
  project_dir: string;
  scene_count: number;
  frames: number;
  duration_seconds: number;
  final_video?: string;
  decoupled_stage_shots: number;
}

export interface SplitPromoteResult {
  plan_id: string;
  series_id: string;
  series_name: string;
  series_created: boolean;
  source_project_untouched: true;
  elapsed_ms: number;
  episodes: SplitPromoteEpisodeResult[];
}

export function defaultSplitOptions(partial?: Partial<SplitOptions>): SplitOptions {
  return {
    closing_hold_frames: partial?.closing_hold_frames ?? DefaultClosingHoldFrames,
    audio_micro_fade_ms: partial?.audio_micro_fade_ms ?? DefaultAudioMicroFadeMs,
    boundary_visual_fade_frames: partial?.boundary_visual_fade_frames ?? DefaultBoundaryVisualFadeFrames,
    remix_audio: partial?.remix_audio ?? true,
    outro_card: partial?.outro_card ?? { enabled: false, duration_frames: DefaultOutroCardFrames },
    reuse_strategy: partial?.reuse_strategy ?? 'clone_or_hardlink',
  };
}

export function slugifyEpisode(episode: number, title: string): string {
  const nn = String(episode).padStart(2, '0');
  const ascii = goTrimSpace(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  if (ascii) return `ep${nn}-${ascii}`;
  const hash = crypto.createHash('sha256').update(`${episode}:${title}`).digest('hex').slice(0, 6);
  return `ep${nn}-${hash}`;
}

export function sanitizeEpisodeTitle(title: string, fallbackEpisode: number): string {
  const clean = goTrimSpace(title).replace(/[\r\n\t]+/g, ' ');
  return clean || `第 ${fallbackEpisode} 集`;
}

const EpisodeSlugPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function validateSplitPlan(plan: SplitPlan, analysis: SplitAnalysis): void {
  if (!plan || plan.schema !== SplitPlanSchema) throw new Error('分集方案 schema 必须为 1');
  if (!Array.isArray(plan.episodes) || plan.episodes.length < 2) {
    throw new Error('分集方案至少需要包含 2 集');
  }
  const expectedIds = analysis.scenes.map((s) => s.id);
  const sceneById = new Map(analysis.scenes.map((s) => [s.id, s]));
  const boundaryByAfter = new Map(analysis.boundaries.map((b) => [b.after_scene_id, b]));
  const seenSlugs = new Set<string>();
  const covered: string[] = [];
  for (let i = 0; i < plan.episodes.length; i++) {
    const ep = plan.episodes[i];
    if (!ep || typeof ep !== 'object' || !Array.isArray(ep.scene_ids) || ep.scene_ids.length === 0) {
      throw new Error(`第 ${i + 1} 集没有包含任何镜头`);
    }
    if (typeof ep.slug !== 'string' || !EpisodeSlugPattern.test(ep.slug)) {
      throw new Error(`第 ${i + 1} 集的 slug「${String(ep.slug)}」不是合法的单一目录名`);
    }
    const slugKey = ep.slug.toLowerCase();
    if (seenSlugs.has(slugKey)) throw new Error(`分集方案中存在重复的目录名 slug：${ep.slug}`);
    seenSlugs.add(slugKey);

    const firstScene = sceneById.get(ep.scene_ids[0]);
    const lastSceneObj = sceneById.get(ep.scene_ids[ep.scene_ids.length - 1]);
    if (!firstScene || !lastSceneObj) throw new Error(`第 ${i + 1} 集包含未知镜头`);
    if (ep.start_frame !== firstScene.start_frame || ep.end_frame_exclusive !== lastSceneObj.end_frame_exclusive) {
      throw new Error(`第 ${i + 1} 集的帧范围已与当前项目镜头不一致，请重新分析并确认切点`);
    }
    if (
      typeof ep.audio_start_seconds !== 'number' ||
      typeof ep.audio_end_seconds !== 'number' ||
      !Number.isFinite(ep.audio_start_seconds) ||
      !Number.isFinite(ep.audio_end_seconds) ||
      ep.audio_end_seconds <= ep.audio_start_seconds
    ) {
      throw new Error(`第 ${i + 1} 集的音频起止时间无效，请重新确认切点`);
    }
    covered.push(...ep.scene_ids);
    if (i < plan.episodes.length - 1) {
      const lastScene = ep.scene_ids[ep.scene_ids.length - 1];
      const boundary = boundaryByAfter.get(lastScene);
      if (!boundary) throw new Error(`第 ${i + 1} 集末尾镜头 ${lastScene} 不是合法切点`);
      if (boundary.grade === 'blocked') {
        throw new Error(`第 ${i + 1} 集与第 ${i + 2} 集之间的切点（${lastScene}）为红灯阻塞切点，请调整到安全镜头边界`);
      }
    }
  }
  if (covered.length !== expectedIds.length || covered.some((id, idx) => id !== expectedIds[idx])) {
    throw new Error('分集方案必须按原顺序完整覆盖全部镜头，且不能重复或遗漏');
  }
}

export function loadSplitPlan(projectRoot: string): SplitPlan | undefined {
  const file = path.join(projectRoot, SplitPlanFile);
  rejectSymlinkPath(projectRoot, file);
  if (!fs.existsSync(file)) return undefined;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as SplitPlan;
  if (!parsed || parsed.schema !== SplitPlanSchema || !Array.isArray(parsed.episodes)) {
    throw new Error(`${SplitPlanFile} 格式无效`);
  }
  return parsed;
}

export function saveSplitPlan(projectRoot: string, plan: SplitPlan): string {
  const file = path.join(projectRoot, SplitPlanFile);
  rejectSymlinkPath(projectRoot, file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWrite(file, marshalIndent(plan) + '\n', 0o644);
  return file;
}
