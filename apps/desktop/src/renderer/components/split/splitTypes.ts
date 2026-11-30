import { api, del, post, put } from '../../api';

export type BoundaryGrade = 'clean' | 'tight_safe' | 'blocked';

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
}

export interface SplitOptions {
  closing_hold_frames: number;
  audio_micro_fade_ms: number;
  boundary_visual_fade_frames: number;
  remix_audio: boolean;
  outro_card?: { enabled: boolean; duration_frames?: number; subtitle?: string };
  reuse_strategy?: 'clone_or_hardlink' | 'copy';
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
  boundary_right?: {
    grade: BoundaryGrade;
    align_gap_ms: number | null;
    wav_min_rms_db: number | null;
    handoff_device?: string;
    stage_dependency?: string;
    warnings: string[];
  };
}

export interface SplitPlan {
  schema: 1;
  plan_id: string;
  mode_stage: 'post_render' | 'pre_render';
  source_fingerprint: { fps: number; total_frames: number; scene_count: number; voice_sha256?: string };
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

export interface SplitSuggestResponse {
  plan: SplitPlan;
  rationale: string;
  warnings: string[];
  tool: string;
  model?: string;
}

export function fetchSplitAnalyze(params?: { episodes?: number; targetMinutes?: number }): Promise<SplitAnalysis> {
  const q = new URLSearchParams();
  if (params?.episodes && params.episodes >= 2) q.set('episodes', String(params.episodes));
  if (params?.targetMinutes && params.targetMinutes > 0) q.set('target_minutes', String(params.targetMinutes));
  const suffix = q.toString() ? `?${q.toString()}` : '';
  return api<SplitAnalysis>(`/api/split/analyze${suffix}`);
}

export function requestSplitSuggest(payload: {
  target_episodes?: number;
  target_minutes?: number;
  instruction?: string;
}): Promise<SplitSuggestResponse> {
  return post<SplitSuggestResponse>('/api/split/suggest', payload);
}

export function cancelSplitSuggest(): Promise<{ cancelled: boolean }> {
  return del<{ cancelled: boolean }>('/api/split/suggest');
}

export function saveSplitPlanApi(plan: SplitPlan): Promise<{ ok: boolean; path: string; plan: SplitPlan }> {
  return put<{ ok: boolean; path: string; plan: SplitPlan }>('/api/split/plan', { plan });
}

export function previewCutUrl(cutSeconds: number, fadeMs: number): string {
  const q = new URLSearchParams({
    cut_seconds: cutSeconds.toFixed(3),
    fade_ms: String(Math.round(fadeMs)),
  });
  return `/api/split/preview?${q.toString()}`;
}

export function formatMmSs(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function extractCutIndices(plan: SplitPlan, scenes: readonly SplitSceneBrief[]): number[] {
  const indexById = new Map(scenes.map((s, idx) => [s.id, idx]));
  const cuts: number[] = [];
  for (let i = 0; i < plan.episodes.length - 1; i++) {
    const lastId = plan.episodes[i].scene_ids[plan.episodes[i].scene_ids.length - 1];
    const idx = indexById.get(lastId);
    if (idx !== undefined) cuts.push(idx);
  }
  return cuts.sort((a, b) => a - b);
}

/** 前端即时重算切点对应的分集清单（保留已编辑标题与配置项）。 */
export function rebuildPlanFromCuts(
  analysis: SplitAnalysis,
  cutIndices: readonly number[],
  prevPlan: SplitPlan,
): SplitPlan {
  const n = analysis.scenes.length;
  const cuts = [...new Set(cutIndices.filter((i) => i >= 0 && i < n - 1))].sort((a, b) => a - b);
  const boundaryMap = new Map(analysis.boundaries.map((b) => [b.after_index, b]));
  const ranges: [number, number][] = [];
  let start = 0;
  for (const c of cuts) {
    ranges.push([start, c]);
    start = c + 1;
  }
  ranges.push([start, n - 1]);

  const episodes: SplitEpisodeSpec[] = ranges.map(([lo, hi], idx) => {
    const slice = analysis.scenes.slice(lo, hi + 1);
    const epNum = idx + 1;
    const prev = prevPlan.episodes[idx];
    const chapters = [...new Set(slice.map((s) => s.chapter).filter(Boolean))];
    const fallbackTitle =
      chapters.length === 1
        ? chapters[0]
        : chapters.length > 1
          ? `${chapters[0]} · ${chapters[chapters.length - 1]}`
          : `第 ${epNum} 集`;
    const title = prev?.title?.trim() && prev.scene_ids[0] === slice[0].id ? prev.title : fallbackTitle;
    const startFrame = slice[0].start_frame;
    const endFrame = slice[slice.length - 1].end_frame_exclusive;
    const leftB = lo > 0 ? boundaryMap.get(lo - 1) : undefined;
    const rightB = hi < n - 1 ? boundaryMap.get(hi) : undefined;
    const snap = (sec: number, b?: SplitBoundaryCandidate) =>
      b && b.wav_valley_seconds !== null && Math.abs(b.wav_valley_seconds - sec) <= 0.04 ? b.wav_valley_seconds : sec;
    const firstP = slice.find((s) => s.paragraph_range)?.paragraph_range?.[0];
    const lastP = [...slice].reverse().find((s) => s.paragraph_range)?.paragraph_range?.[1];

    return {
      episode: epNum,
      slug: `ep${String(epNum).padStart(2, '0')}`,
      title,
      scene_ids: slice.map((s) => s.id),
      ...(firstP !== undefined && lastP !== undefined ? { paragraph_range: [firstP, lastP] as [number, number] } : {}),
      start_frame: startFrame,
      end_frame_exclusive: endFrame,
      audio_start_seconds: Math.round((lo === 0 ? 0 : snap(startFrame / analysis.fps, leftB)) * 1000) / 1000,
      audio_end_seconds:
        Math.round((hi === n - 1 ? endFrame / analysis.fps : snap(endFrame / analysis.fps, rightB)) * 1000) / 1000,
      ...(rightB
        ? {
            boundary_right: {
              grade: rightB.grade,
              align_gap_ms: rightB.align_gap_ms,
              wav_min_rms_db: rightB.wav_min_rms_db,
              handoff_device: rightB.handoff_device,
              stage_dependency: rightB.stage_dependency,
              warnings: rightB.warnings,
            },
          }
        : {}),
    };
  });

  return {
    ...prevPlan,
    plan_id: `split-${episodes.length}ep`,
    episodes,
  };
}
