// 成片节奏、呼吸感与动效爆发曲线（Rhythm / Cadence / Rest / t80）分析器。
import { formatFixed, goRound } from '../gofmt';
import { runFilmMetrics, type Toolchain } from '../mediaprobe';
import type {
  CadenceSummary,
  ElementMotionTrack,
  MotionCurveLabel,
  MotionMoveSample,
  MotionSnapSummary,
  ProbeVideoRhythmOptions,
  RestStatus,
  RestSummary,
  RhythmInput,
  RhythmOptions,
  RhythmReport,
} from './film_qa_types';

export type {
  CadenceSummary,
  MotionCurveLabel,
  MotionMoveSample,
  MotionSnapSummary,
  ProbeVideoRhythmOptions,
  RestStatus,
  RestSummary,
  RhythmFilmMetricsInput,
  RhythmInput,
  RhythmOptions,
  RhythmReport,
} from './film_qa_types';

export const RhythmSchemaVersion = 1;
export const DefaultMinCadenceCv = 0.25;
export const DefaultDeadStillMadThreshold = 0.5;
export const DefaultMinRestRatio = 0.05;
export const DefaultMaxRestRatio = 0.85;
export const DefaultMinQuietStretchSeconds = 0.2;
export const DefaultMaxMedianT80 = 0.65;

const round2 = (v: number): number => goRound(v * 100) / 100;
const round3 = (v: number): number => goRound(v * 1000) / 1000;
const round4 = (v: number): number => goRound(v * 10000) / 10000;

/** 1. 镜头/节拍时长变异系数（CV = std / mean）：多镜头影片 CV < 0.25 判定为均匀幻灯片节奏。 */
export function evaluateCadence(
  durationsInput: readonly number[] | undefined,
  opts: Pick<RhythmOptions, 'minShotsForCadence' | 'minCadenceCv'> = {},
): CadenceSummary {
  const minShots = opts.minShotsForCadence ?? 3;
  const minCv = opts.minCadenceCv ?? DefaultMinCadenceCv;
  const durations = (durationsInput ?? []).filter((d) => Number.isFinite(d) && d > 0).map(round3);
  if (durations.length === 0) {
    return {
      evaluated: false,
      ok: true,
      shot_count: 0,
      mean_seconds: 0,
      std_seconds: 0,
      cv: 0,
      min_seconds: 0,
      max_seconds: 0,
      min_cv_threshold: minCv,
      uniform_slideshow: false,
      durations_seconds: [],
    };
  }
  const n = durations.length;
  const mean = durations.reduce((acc, d) => acc + d, 0) / n;
  const variance = durations.reduce((acc, d) => acc + (d - mean) * (d - mean), 0) / n;
  const std = Math.sqrt(Math.max(0, variance));
  const cv = mean > 0 ? std / mean : 0;
  const evaluated = n >= minShots;
  const uniformSlideshow = evaluated && cv < minCv;
  return {
    evaluated,
    ok: !uniformSlideshow,
    shot_count: n,
    mean_seconds: round3(mean),
    std_seconds: round3(std),
    cv: round4(cv),
    min_seconds: round3(Math.min(...durations)),
    max_seconds: round3(Math.max(...durations)),
    min_cv_threshold: minCv,
    uniform_slideshow: uniformSlideshow,
    durations_seconds: durations,
  };
}

/** 2. 停顿与呼吸感分析：基于降采样灰度帧差（meanAbsDiff < 0.5）统计静止占比与最长连续安静段落。 */
export function evaluateRest(
  input: Pick<RhythmInput, 'frameMotionMad' | 'fps' | 'filmMetrics'>,
  opts: Pick<RhythmOptions, 'deadStillMadThreshold' | 'minRestRatio' | 'maxRestRatio' | 'minQuietStretchSeconds'> = {},
): RestSummary {
  const madTh = opts.deadStillMadThreshold ?? DefaultDeadStillMadThreshold;
  const minRestRatio = opts.minRestRatio ?? DefaultMinRestRatio;
  const maxRestRatio = opts.maxRestRatio ?? DefaultMaxRestRatio;
  const minQuietStretch = opts.minQuietStretchSeconds ?? DefaultMinQuietStretchSeconds;

  let fps = input.fps && input.fps > 0 ? input.fps : 30;
  let totalFrames = 0;
  let durationSeconds = 0;
  let deadStillFrames = 0;
  let deadStillRatio = 0;
  let longestQuietSeconds = 0;
  let quietStretchCount = 0;

  if (input.filmMetrics && input.filmMetrics.total_frames >= 2) {
    const fm = input.filmMetrics;
    fps = fm.fps > 0 ? fm.fps : fps;
    totalFrames = fm.total_frames;
    durationSeconds = fm.duration_seconds > 0 ? fm.duration_seconds : totalFrames / fps;
    deadStillFrames = fm.held_frames;
    deadStillRatio = fm.held_frame_ratio;
    let maxRun = 0;
    for (const seg of fm.held_segments) {
      if (seg.frames > maxRun) maxRun = seg.frames;
      if (seg.frames / fps >= 0.15) quietStretchCount++;
    }
    longestQuietSeconds = maxRun / fps;
  } else if (input.frameMotionMad && input.frameMotionMad.length >= 2) {
    const series = input.frameMotionMad;
    totalFrames = series.length;
    durationSeconds = totalFrames / fps;
    let curRun = 0;
    let maxRun = 0;
    for (let i = 1; i < series.length; i++) {
      if (series[i]! < madTh) {
        deadStillFrames++;
        curRun++;
        if (curRun > maxRun) maxRun = curRun;
      } else {
        if (curRun / fps >= 0.15) quietStretchCount++;
        curRun = 0;
      }
    }
    if (curRun / fps >= 0.15) quietStretchCount++;
    deadStillRatio = deadStillFrames / Math.max(1, totalFrames - 1);
    longestQuietSeconds = maxRun / fps;
  }

  const evaluated = totalFrames >= 2;
  let status: RestStatus = 'balanced';
  if (evaluated) {
    if (deadStillRatio > maxRestRatio) {
      status = 'frozen';
    } else if (durationSeconds >= 1.5 && (deadStillRatio < minRestRatio || longestQuietSeconds < minQuietStretch)) {
      status = 'breathless';
    }
  }
  return {
    evaluated,
    ok: !evaluated || status === 'balanced',
    fps: round3(fps),
    total_frames: totalFrames,
    duration_seconds: round3(durationSeconds),
    dead_still_mad_threshold: madTh,
    dead_still_frames: deadStillFrames,
    dead_still_ratio: round4(deadStillRatio),
    dead_still_percent: round2(deadStillRatio * 100),
    longest_quiet_stretch_seconds: round3(longestQuietSeconds),
    quiet_stretch_count: quietStretchCount,
    status,
  };
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function classifyT80(t80: number): MotionCurveLabel {
  if (t80 <= 0.52) return 'snappy';
  if (t80 <= 0.68) return 'moderate';
  return 'mushy';
}

/** 3. 动效曲线爆发度（t80）：统计元素单次位移完成 80% 路程所占时长比例，区分干脆 expo/spring 与拖沓 linear/ease-in-out。 */
export function evaluateMotionSnap(
  tracks: readonly ElementMotionTrack[] | undefined,
  opts: Pick<
    RhythmOptions,
    'minMoveDurationSeconds' | 'minMoveDistancePx' | 'moveSpeedThresholdPxPerSec' | 'maxMedianT80'
  > = {},
): MotionSnapSummary {
  const minDur = opts.minMoveDurationSeconds ?? 0.12;
  const minDist = opts.minMoveDistancePx ?? 24;
  const speedTh = opts.moveSpeedThresholdPxPerSec ?? 20;
  const maxMedianT80 = opts.maxMedianT80 ?? DefaultMaxMedianT80;
  const moves: MotionMoveSample[] = [];

  for (const track of tracks ?? []) {
    const pts = track.samples.slice().sort((a, b) => a.t - b.t);
    if (pts.length < 3) continue;

    // 按瞬时速度切分连续位移段，允许尾部收尾减缓但遇到明确停顿或反向时截断。
    let segStart = -1;
    let stillStreak = 0;
    let maxForwardDist = 0;

    const flush = (startIdx: number, endIdx: number) => {
      if (startIdx < 0 || endIdx - startIdx < 2) return;
      let e = endIdx;
      while (e > startIdx + 1 && Math.hypot(pts[e]!.x - pts[e - 1]!.x, pts[e]!.y - pts[e - 1]!.y) < 0.5) e--;
      const a = pts[startIdx]!;
      const b = pts[e]!;
      const dur = b.t - a.t;
      const dxTotal = b.x - a.x;
      const dyTotal = b.y - a.y;
      const netDist = Math.hypot(dxTotal, dyTotal);
      if (dur < minDur || netDist < minDist) return;

      const ux = dxTotal / netDist;
      const uy = dyTotal / netDist;
      const target = 0.8;
      let tCross = b.t;
      let prevP = 0;
      for (let k = startIdx + 1; k <= e; k++) {
        const p = Math.max(0, Math.min(1, ((pts[k]!.x - a.x) * ux + (pts[k]!.y - a.y) * uy) / netDist));
        if (p >= target) {
          const span = p - prevP;
          const frac = span > 1e-6 ? (target - prevP) / span : 1;
          tCross = pts[k - 1]!.t + frac * (pts[k]!.t - pts[k - 1]!.t);
          break;
        }
        prevP = p;
      }
      const t80 = Math.max(0, Math.min(1, (tCross - a.t) / dur));
      moves.push({
        id: track.id,
        t_start: round3(a.t),
        t_end: round3(b.t),
        duration_seconds: round3(dur),
        displacement_px: round2(netDist),
        t80: round3(t80),
        label: classifyT80(t80),
      });
    };

    for (let i = 1; i < pts.length; i++) {
      const dt = pts[i]!.t - pts[i - 1]!.t;
      if (dt <= 0) continue;
      const dx = pts[i]!.x - pts[i - 1]!.x;
      const dy = pts[i]!.y - pts[i - 1]!.y;
      const dist = Math.hypot(dx, dy);
      const speed = dist / dt;
      const moving = speed >= speedTh || dist >= 2;

      if (moving) {
        if (segStart < 0) {
          segStart = i - 1;
          maxForwardDist = dist;
        } else {
          const curFromStart = Math.hypot(pts[i]!.x - pts[segStart]!.x, pts[i]!.y - pts[segStart]!.y);
          // 仅当明显折返（偏离峰值回退 > 25%）时切分新位移，保留弹簧微过冲回弹为同一段动作。
          if (maxForwardDist >= minDist && curFromStart < maxForwardDist * 0.75) {
            flush(segStart, i - 1);
            segStart = i - 1;
            maxForwardDist = dist;
          } else if (curFromStart > maxForwardDist) {
            maxForwardDist = curFromStart;
          }
        }
        stillStreak = 0;
      } else if (segStart >= 0) {
        stillStreak++;
        if (stillStreak >= 2) {
          flush(segStart, i - stillStreak);
          segStart = -1;
          stillStreak = 0;
          maxForwardDist = 0;
        }
      }
    }
    if (segStart >= 0) flush(segStart, pts.length - 1);
  }

  const evaluated = moves.length > 0;
  const t80List = moves.map((m) => m.t80);
  const meanT80 = evaluated ? t80List.reduce((a, b) => a + b, 0) / moves.length : 0;
  const medianT80 = evaluated ? median(t80List) : 0;
  const snappyCount = moves.filter((m) => m.label === 'snappy').length;
  const moderateCount = moves.filter((m) => m.label === 'moderate').length;
  const mushyCount = moves.filter((m) => m.label === 'mushy').length;
  const ok = !evaluated || medianT80 <= maxMedianT80;

  return {
    evaluated,
    ok,
    moves_analyzed: moves.length,
    mean_t80: round3(meanT80),
    median_t80: round3(medianT80),
    max_median_t80_threshold: maxMedianT80,
    snappy_count: snappyCount,
    moderate_count: moderateCount,
    mushy_count: mushyCount,
    snappy_ratio: evaluated ? round3(snappyCount / moves.length) : 0,
    mushy_ratio: evaluated ? round3(mushyCount / moves.length) : 0,
    moves,
  };
}

/** 汇总镜头节奏、呼吸停顿与动效爆发度报告。 */
export function analyzeRhythm(input: RhythmInput, opts: RhythmOptions = {}): RhythmReport {
  const cadence = evaluateCadence(input.shotDurationsSeconds, opts);
  const rest = evaluateRest(input, opts);
  const motionSnap = evaluateMotionSnap(input.elementTracks, opts);
  const issues: string[] = [];

  if (cadence.evaluated && !cadence.ok) {
    issues.push(
      `镜头时长过于均匀（${cadence.shot_count} 镜 CV=${formatFixed(cadence.cv, 3)} < ${formatFixed(cadence.min_cv_threshold, 2)}，存在幻灯片等长节奏风险）`,
    );
  }
  if (rest.evaluated && !rest.ok) {
    issues.push(
      rest.status === 'breathless'
        ? `画面缺乏呼吸停顿（静止帧 ${formatFixed(rest.dead_still_percent, 1)}%，最长连续安静 ${formatFixed(rest.longest_quiet_stretch_seconds, 2)}s）`
        : `画面过度停滞（静止帧 ${formatFixed(rest.dead_still_percent, 1)}% > ${formatFixed((opts.maxRestRatio ?? DefaultMaxRestRatio) * 100, 0)}%）`,
    );
  }
  if (motionSnap.evaluated && !motionSnap.ok) {
    issues.push(
      `动效曲线偏拖沓（${motionSnap.moves_analyzed} 段位移中位 t80=${formatFixed(motionSnap.median_t80, 2)} > ${formatFixed(motionSnap.max_median_t80_threshold, 2)}，建议改用 expo/spring 缓出）`,
    );
  }

  const ok = issues.length === 0;
  const parts: string[] = [];
  if (cadence.evaluated) parts.push(`节奏 CV=${formatFixed(cadence.cv, 2)}（${cadence.shot_count} 镜）`);
  if (rest.evaluated) {
    parts.push(
      `呼吸静止 ${formatFixed(rest.dead_still_percent, 1)}% / 最长安静 ${formatFixed(rest.longest_quiet_stretch_seconds, 2)}s（${rest.status}）`,
    );
  }
  if (motionSnap.evaluated)
    parts.push(`动效 t80=${formatFixed(motionSnap.median_t80, 2)}（${motionSnap.moves_analyzed} 段）`);
  const summary =
    parts.length > 0
      ? `成片节奏评估（${ok ? 'PASS' : 'FAIL'}）：${parts.join('，')}。`
      : '未提供可评估的节奏/帧差/轨迹输入（PASS）。';

  return {
    schema_version: RhythmSchemaVersion,
    ok,
    cadence,
    rest,
    motion_snap: motionSnap,
    issues,
    summary,
  };
}

/** 通过 mediaprobe 单遍 FFmpeg 灰度流扫描 MP4 呼吸停顿，并结合镜头时长与元素轨迹生成完整节奏报告。 */
export async function probeVideoRhythm(
  toolchain: Toolchain,
  videoPath: string,
  opts: ProbeVideoRhythmOptions = {},
): Promise<RhythmReport> {
  const fm = await runFilmMetrics(toolchain, {
    video: videoPath,
    fps: opts.fps,
    scanWidth: opts.scanWidth ?? 160,
    heldMadThreshold: opts.deadStillMadThreshold ?? DefaultDeadStillMadThreshold,
    signal: opts.signal,
  });
  return analyzeRhythm(
    {
      shotDurationsSeconds: opts.shotDurationsSeconds,
      elementTracks: opts.elementTracks,
      fps: fm.fps,
      filmMetrics: {
        fps: fm.fps,
        total_frames: fm.total_frames,
        duration_seconds: fm.duration_seconds,
        held_frame_ratio: fm.summary.held_frame_ratio,
        held_frames: fm.summary.held_frames,
        held_segments: fm.held_segments,
      },
    },
    opts,
  );
}
