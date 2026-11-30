import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  defaultSplitOptions,
  type SplitAnalysis,
  type SplitBoundaryCandidate,
  type SplitEpisodeSpec,
  type SplitPlan,
  sanitizeEpisodeTitle,
  slugifyEpisode,
} from './types';

const ValleyToleranceSeconds = 0.04;

/** 根据选定切点（after_index 数组，0-based 且升序）构建完整 SplitPlan。 */
export function buildSplitPlanFromCuts(
  analysis: SplitAnalysis,
  cutAfterIndices: readonly number[],
  opts?: {
    planId?: string;
    titles?: readonly string[];
    rationales?: readonly string[];
    options?: Partial<SplitPlan['options']>;
  },
): SplitPlan {
  const n = analysis.scenes.length;
  const cuts = [...new Set(cutAfterIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < n - 1))].sort(
    (a, b) => a - b,
  );
  const boundaryMap = new Map(analysis.boundaries.map((b) => [b.after_index, b]));
  const ranges: [number, number][] = [];
  let start = 0;
  for (const cut of cuts) {
    ranges.push([start, cut]);
    start = cut + 1;
  }
  ranges.push([start, n - 1]);

  const episodes: SplitEpisodeSpec[] = ranges.map(([lo, hi], idx) => {
    const slice = analysis.scenes.slice(lo, hi + 1);
    const epNum = idx + 1;
    const chapters = [...new Set(slice.map((s) => s.chapter).filter(Boolean))];
    const autoTitle =
      chapters.length === 1
        ? chapters[0]
        : chapters.length > 1
          ? `${chapters[0]} · ${chapters[chapters.length - 1]}`
          : `第 ${epNum} 集`;
    const title = sanitizeEpisodeTitle(opts?.titles?.[idx] ?? autoTitle, epNum);
    const startFrame = slice[0].start_frame;
    const endFrame = slice[slice.length - 1].end_frame_exclusive;
    const leftBoundary = lo > 0 ? boundaryMap.get(lo - 1) : undefined;
    const rightBoundary = hi < n - 1 ? boundaryMap.get(hi) : undefined;
    const snapAudio = (rawSec: number, b?: SplitBoundaryCandidate): number => {
      if (!b || b.wav_valley_seconds === null) return rawSec;
      return Math.abs(b.wav_valley_seconds - rawSec) <= ValleyToleranceSeconds ? b.wav_valley_seconds : rawSec;
    };
    const audioStart = lo === 0 ? 0 : snapAudio(startFrame / analysis.fps, leftBoundary);
    const audioEnd = hi === n - 1 ? endFrame / analysis.fps : snapAudio(endFrame / analysis.fps, rightBoundary);
    const firstP = slice.find((s) => s.paragraph_range)?.paragraph_range?.[0];
    const lastP = [...slice].reverse().find((s) => s.paragraph_range)?.paragraph_range?.[1];

    return {
      episode: epNum,
      slug: slugifyEpisode(epNum, title),
      title,
      scene_ids: slice.map((s) => s.id),
      ...(firstP !== undefined && lastP !== undefined ? { paragraph_range: [firstP, lastP] as [number, number] } : {}),
      start_frame: startFrame,
      end_frame_exclusive: endFrame,
      audio_start_seconds: Math.round(audioStart * 1000) / 1000,
      audio_end_seconds: Math.round(audioEnd * 1000) / 1000,
      ...(opts?.rationales?.[idx] ? { rationale: opts.rationales[idx] } : {}),
      ...(rightBoundary
        ? {
            boundary_right: {
              grade: rightBoundary.grade,
              align_gap_ms: rightBoundary.align_gap_ms,
              wav_min_rms_db: rightBoundary.wav_min_rms_db,
              ...(rightBoundary.handoff_device ? { handoff_device: rightBoundary.handoff_device } : {}),
              ...(rightBoundary.stage_dependency ? { stage_dependency: rightBoundary.stage_dependency } : {}),
              warnings: rightBoundary.warnings,
            },
          }
        : {}),
    };
  });

  const voicePath = path.join(analysis.project_root, 'production/audio/voice.wav');
  let voiceSha: string | undefined;
  if (fs.existsSync(voicePath)) {
    const stat = fs.statSync(voicePath);
    voiceSha = crypto
      .createHash('sha256')
      .update(`${stat.size}:${Math.floor(stat.mtimeMs)}`)
      .digest('hex')
      .slice(0, 16);
  }

  return {
    schema: 1,
    plan_id: opts?.planId ?? `split-${episodes.length}ep`,
    mode_stage: analysis.scenes.every((s) => s.exists) ? 'post_render' : 'pre_render',
    source_fingerprint: {
      fps: analysis.fps,
      total_frames: analysis.total_frames,
      scene_count: analysis.scenes.length,
      ...(voiceSha ? { voice_sha256: voiceSha } : {}),
    },
    options: defaultSplitOptions(opts?.options),
    episodes,
  };
}

/** 无 AI 纯离线 DP 分集规划：优先章节边界，最小化各集时长方差并惩罚非绿灯切点，绝不选红灯。 */
export function buildDefaultSplitPlan(
  analysis: SplitAnalysis,
  prefs?: { episodes?: number; targetMinutes?: number },
): SplitPlan {
  const n = analysis.scenes.length;
  if (n < 2) {
    return buildSplitPlanFromCuts(analysis, []);
  }
  const safeCuts = analysis.boundaries.filter((b) => b.grade !== 'blocked').map((b) => b.after_index);
  const maxFeasible = safeCuts.length + 1;
  if (maxFeasible < 2) {
    return buildSplitPlanFromCuts(analysis, [], { planId: 'split-1ep-auto' });
  }
  const desiredCount = (() => {
    const raw =
      prefs?.episodes && prefs.episodes >= 2
        ? Math.floor(prefs.episodes)
        : Math.max(
            2,
            Math.round(
              analysis.duration_seconds /
                Math.max(
                  60,
                  prefs?.targetMinutes && prefs.targetMinutes > 0
                    ? prefs.targetMinutes * 60
                    : analysis.target_duration_minutes
                      ? ((analysis.target_duration_minutes[0] + analysis.target_duration_minutes[1]) / 2) * 60
                      : 480,
                ),
            ),
          );
    return Math.max(2, Math.min(maxFeasible, raw));
  })();
  if (desiredCount === maxFeasible) {
    return buildSplitPlanFromCuts(analysis, safeCuts, { planId: `split-${maxFeasible}ep-auto` });
  }

  const boundaryMap = new Map(analysis.boundaries.map((b) => [b.after_index, b]));
  const prefixDur: number[] = [0];
  for (const s of analysis.scenes) prefixDur.push(prefixDur[prefixDur.length - 1] + s.duration_seconds);
  const idealDur = analysis.duration_seconds / desiredCount;

  const INF = 1e18;
  const dp: number[][] = Array.from({ length: desiredCount + 1 }, () => Array(n + 1).fill(INF));
  const prev: number[][] = Array.from({ length: desiredCount + 1 }, () => Array(n + 1).fill(-1));
  dp[0][0] = 0;

  for (let k = 1; k <= desiredCount; k++) {
    for (let end = k; end <= n; end++) {
      for (let start = k - 1; start < end; start++) {
        if (dp[k - 1][start] >= INF) continue;
        let penalty = 0;
        if (start > 0) {
          const b = boundaryMap.get(start - 1);
          if (!b || b.grade === 'blocked') continue;
          if (b.cross_chapter) penalty -= idealDur * idealDur * 0.25;
          if (b.grade === 'tight_safe') penalty += idealDur * idealDur * 0.04;
        }
        const dur = prefixDur[end] - prefixDur[start];
        const diff = dur - idealDur;
        const cost = dp[k - 1][start] + diff * diff + penalty;
        if (cost < dp[k][end]) {
          dp[k][end] = cost;
          prev[k][end] = start;
        }
      }
    }
  }

  let bestK = desiredCount;
  if (dp[bestK][n] >= INF) {
    bestK = 1;
    for (let k = desiredCount - 1; k >= 2; k--) {
      if (dp[k][n] < INF) {
        bestK = k;
        break;
      }
    }
  }

  const cuts: number[] = [];
  let cur = n;
  for (let k = bestK; k > 1; k--) {
    const p = prev[k][cur];
    if (p > 0) cuts.push(p - 1);
    cur = p;
  }
  cuts.reverse();
  return buildSplitPlanFromCuts(analysis, cuts, { planId: `split-${cuts.length + 1}ep-auto` });
}
