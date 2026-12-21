/**
 * 反“PPT 幻灯片味”导演门禁（anti-slideshow）。
 *
 * 干净自研实现，设计受 MIT `Phantom-Con-Artist/unparalleled-motion-design` 的 `slideshow-check` 启发，
 * 针对片场分镜计划静态检查镜间承接比例、连续重复布局、单一暗底占比与节奏单调性。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { marshalIndent } from '../gojson';
import {
  type AntiSlideshowInput,
  type AntiSlideshowJoinDetail,
  type AntiSlideshowOptions,
  type AntiSlideshowReport,
  AntiSlideshowSchemaVersion,
  type AntiSlideshowVerdict,
  type AntiSlideshowViolation,
  loadAntiSlideshowInput,
} from './anti-slideshow-load';
import { CARD_LAYOUT_HINTS, classifyTransition, isNearBlackColor, normalizeColor } from './anti-slideshow-rules';

export * from './anti-slideshow-load';
export { classifyTransition, normalizeColor } from './anti-slideshow-rules';

function round3(n: number): number {
  return goRound(n * 1000) / 1000;
}

/** 对分镜镜头列表执行反“PPT 幻灯片味”导演门禁评估。 */
export function analyzeAntiSlideshow(input: AntiSlideshowInput, opts: AntiSlideshowOptions = {}): AntiSlideshowReport {
  const longPieceSeconds = opts.longPieceSeconds ?? 15;
  const minCarriedFail = opts.minCarriedRatioFail ?? 0.25;
  const minCarriedWarn = opts.minCarriedRatioWarn ?? 0.45;
  const shots = input.shots ?? [];
  const shotCount = shots.length;
  if (shotCount === 0) {
    throw new Error('反幻灯片检查需要至少 1 个有效镜头（shots 为空）');
  }
  const totalDuration = shots.reduce(
    (acc, s) => acc + (s.duration_seconds && s.duration_seconds > 0 ? s.duration_seconds : 0),
    0,
  );

  const joins: AntiSlideshowJoinDetail[] = [];
  let carriedJoins = 0;
  let basicJoins = 0;
  let consecutiveBasic = 0;
  let maxConsecutiveBasic = 0;
  let worstBasicRun: string[] = [];
  let currentBasicRun: string[] = [];

  for (let i = 1; i < shotCount; i++) {
    const prev = shots[i - 1]!;
    const cur = shots[i]!;
    const rawTransition = cur.transition_in || prev.transition_out || '';
    const category = classifyTransition(rawTransition, cur.handoff_bridge);
    joins.push({ from: prev.id, to: cur.id, raw_transition: rawTransition || 'cut', category });
    if (category === 'carried') {
      carriedJoins++;
      consecutiveBasic = 0;
      currentBasicRun = [];
    } else if (category === 'basic') {
      basicJoins++;
      consecutiveBasic++;
      currentBasicRun = currentBasicRun.length === 0 ? [prev.id, cur.id] : [...currentBasicRun, cur.id];
      if (consecutiveBasic > maxConsecutiveBasic) {
        maxConsecutiveBasic = consecutiveBasic;
        worstBasicRun = [...currentBasicRun];
      }
    } else {
      consecutiveBasic = 0;
      currentBasicRun = [];
    }
  }

  const totalJoins = joins.length;
  const carriedRatio = totalJoins > 0 ? carriedJoins / totalJoins : 1;

  const normalizedLayouts = shots.map((s) => (s.layout ?? '').trim().toLowerCase()).filter(Boolean);
  const uniqueLayouts = new Set(normalizedLayouts).size;
  const layoutDiversity = normalizedLayouts.length > 0 ? uniqueLayouts / normalizedLayouts.length : 1;

  let maxConsecutiveLayout = 0;
  let curRepeat = 0;
  let prevLayout = '';
  let repeatRunIds: string[] = [];
  let worstRepeatIds: string[] = [];
  let cardLayoutCount = 0;
  for (const shot of shots) {
    const lay = (shot.layout ?? '').trim().toLowerCase();
    if (!lay) {
      curRepeat = 0;
      prevLayout = '';
      repeatRunIds = [];
      continue;
    }
    if (CARD_LAYOUT_HINTS.has(lay)) cardLayoutCount++;
    if (lay === prevLayout) {
      curRepeat++;
      repeatRunIds.push(shot.id);
    } else {
      curRepeat = 1;
      prevLayout = lay;
      repeatRunIds = [shot.id];
    }
    if (curRepeat > maxConsecutiveLayout) {
      maxConsecutiveLayout = curRepeat;
      worstRepeatIds = [...repeatRunIds];
    }
  }

  const bgCounts = new Map<string, number>();
  let bgTotal = 0;
  for (const shot of shots) {
    const bg = normalizeColor(shot.background ?? input.default_background);
    if (!bg) continue;
    bgTotal++;
    bgCounts.set(bg, (bgCounts.get(bg) ?? 0) + 1);
  }
  let dominantBackground: string | undefined;
  let dominantBgCount = 0;
  for (const [color, count] of bgCounts.entries()) {
    if (count > dominantBgCount || (count === dominantBgCount && dominantBackground && color < dominantBackground)) {
      dominantBgCount = count;
      dominantBackground = color;
    }
  }
  const dominantBackgroundRatio = bgTotal > 0 ? dominantBgCount / bgTotal : 0;

  const durations = shots.map((s) => s.duration_seconds).filter((d): d is number => typeof d === 'number' && d > 0);
  let durationCv: number | null = null;
  if (durations.length >= 4) {
    const mean = durations.reduce((a, b) => a + b, 0) / durations.length;
    if (mean > 0) {
      const variance = durations.reduce((acc, d) => acc + (d - mean) * (d - mean), 0) / durations.length;
      durationCv = Math.sqrt(variance) / mean;
    }
  }

  const violations: AntiSlideshowViolation[] = [];
  let penalty = 0;
  const add = (v: AntiSlideshowViolation, p: number) => {
    penalty += p;
    violations.push(v);
  };

  if (totalJoins > 0 && (totalDuration >= longPieceSeconds || shotCount >= 4)) {
    if (carriedRatio < minCarriedFail) {
      add(
        {
          code: 'anti_slideshow.low_carried_ratio',
          severity: 'fail',
          message: `长片携带承接转场占比过低（${carriedJoins}/${totalJoins} = ${Math.round(carriedRatio * 100)}%，阈值 ≥ ${Math.round(minCarriedFail * 100)}%），易呈现幻灯片切换感`,
          suggestion:
            '至少在章节或核心转折处补充 carry / match_cut / push_in / flood / mask_reveal 等具象承接交接（handoff）',
        },
        35,
      );
    } else if (carriedRatio < minCarriedWarn) {
      add(
        {
          code: 'anti_slideshow.low_carried_ratio',
          severity: 'warn',
          message: `携带承接转场占比偏低（${carriedJoins}/${totalJoins} = ${Math.round(carriedRatio * 100)}%，建议 ≥ ${Math.round(minCarriedWarn * 100)}%）`,
          suggestion: '增加物体接力、形状匹配切或机位推拉承接，减少孤立切换',
        },
        15,
      );
    }
  }

  if (maxConsecutiveBasic >= 3) {
    add(
      {
        code: 'anti_slideshow.consecutive_basic_transitions',
        severity: 'fail',
        message: `连续 ${maxConsecutiveBasic} 处镜间均使用纯淡入/叠化/平推等基础幻灯片转场（${worstBasicRun.join(' → ')}）`,
        shots: worstBasicRun,
        suggestion: '打断连续基础淡入淡出：改用主体形态延续（match_cut）、色块铺满（flood）或声画错峰（j_cut / l_cut）',
      },
      25,
    );
  } else if (maxConsecutiveBasic === 2 && totalJoins >= 3) {
    add(
      {
        code: 'anti_slideshow.consecutive_basic_transitions',
        severity: 'warn',
        message: `出现连续 2 处基础淡入/叠化转场（${worstBasicRun.join(' → ')}）`,
        shots: worstBasicRun,
        suggestion: '相邻镜间避免重复纯淡入，穿插硬切或视觉承接动作',
      },
      10,
    );
  }

  if (maxConsecutiveLayout >= 3) {
    add(
      {
        code: 'anti_slideshow.repeated_layout',
        severity: 'fail',
        message: `连续 ${maxConsecutiveLayout} 个镜头重复使用相同布局（${worstRepeatIds.join(', ')}）`,
        shots: worstRepeatIds,
        suggestion: '交替编排主体构图（如 split-compare → ui-focus → data-chart / hero-callout），避免连续同版式堆叠',
      },
      25,
    );
  } else if (maxConsecutiveLayout === 2 && normalizedLayouts.length >= 4) {
    add(
      {
        code: 'anti_slideshow.repeated_layout',
        severity: 'warn',
        message: `存在相邻镜头重复布局（${worstRepeatIds.join(', ')}）`,
        shots: worstRepeatIds,
        suggestion: '调整相邻镜头景别、机位运动或信息层级以形成视觉对比',
      },
      8,
    );
  }

  if (normalizedLayouts.length >= 4 && layoutDiversity < 0.5) {
    add(
      {
        code: 'anti_slideshow.low_layout_diversity',
        severity: 'fail',
        message: `整体布局多样性不足（${uniqueLayouts}/${normalizedLayouts.length} = ${Math.round(layoutDiversity * 100)}%，阈值 ≥ 50%）`,
        suggestion: '引入至少 3 类差异化舞台布局（如焦点特写、分屏对比、数据图形、3D/2.5D 景深）',
      },
      20,
    );
  } else if (normalizedLayouts.length >= 4 && layoutDiversity < 0.65) {
    add(
      {
        code: 'anti_slideshow.low_layout_diversity',
        severity: 'warn',
        message: `布局多样性偏低（${uniqueLayouts}/${normalizedLayouts.length} = ${Math.round(layoutDiversity * 100)}%）`,
        suggestion: '补充不同视觉角色构图以提升整片视觉呼吸感',
      },
      8,
    );
  }

  if (normalizedLayouts.length >= 3 && cardLayoutCount / normalizedLayouts.length >= 0.65) {
    add(
      {
        code: 'anti_slideshow.card_deck_pattern',
        severity: 'fail',
        message: `文字卡片类布局占比过高（${cardLayoutCount}/${normalizedLayouts.length}），呈现“PPT 卡片翻页”模式`,
        suggestion: '将纯文字卡片替换为真实界面聚焦、机制图解或具象动态隐喻，保留单卡片仅用于短节奏停顿',
      },
      20,
    );
  }

  if (bgTotal >= 3 && dominantBackground && dominantBackgroundRatio >= 0.85) {
    const darkMonotone =
      isNearBlackColor(dominantBackground) && (carriedRatio < 0.4 || layoutDiversity < 0.65 || basicJoins > 0);
    if (darkMonotone) {
      add(
        {
          code: 'anti_slideshow.monotone_background',
          severity: 'fail',
          message: `暗黑单一底色（${dominantBackground}）占比达 ${Math.round(dominantBackgroundRatio * 100)}% 且缺乏承接/版式变化`,
          suggestion: '引入章节光影氛围切换、高对比浅色反转段或色块铺满过渡，打破黑底单卡单调感',
        },
        20,
      );
    } else if (dominantBackgroundRatio === 1 && bgTotal >= 4) {
      add(
        {
          code: 'anti_slideshow.monotone_background',
          severity: 'warn',
          message: `全部 ${bgTotal} 个镜头共用同一背景底色（${dominantBackground}），建议在章节切换处加入明暗或材质层对比`,
          suggestion: '通过章节主色反转、表面纹理层或景深背景变化建立视觉段落感',
        },
        6,
      );
    }
  }

  if (durationCv !== null && durationCv < 0.12) {
    if (durations.length >= 5 && durationCv < 0.08) {
      add(
        {
          code: 'anti_slideshow.monotone_pacing',
          severity: 'fail',
          message: `镜头时长几乎完全均等（CV = ${round3(durationCv)} < 0.08），呈幻灯片自动翻页式单调节奏`,
          suggestion: '拉开长短镜对比（例如 1.5s 快切冲击 + 4.5s 机制拆解），形成张弛呼吸感',
        },
        15,
      );
    } else {
      add(
        {
          code: 'anti_slideshow.monotone_pacing',
          severity: 'warn',
          message: `镜头时长分布偏均匀（CV = ${round3(durationCv)} < 0.12），建议加强长短句节奏变化`,
          suggestion: '在重点论据或高潮前插入短镜头提速，在关键结论处留足视觉停顿',
        },
        8,
      );
    }
  }

  const score = Math.max(0, Math.min(100, 100 - penalty));
  const hasFail = violations.some((v) => v.severity === 'fail');
  const hasWarn = violations.some((v) => v.severity === 'warn');
  const verdict: AntiSlideshowVerdict = hasFail || score < 60 ? 'fail' : hasWarn || score < 80 ? 'warn' : 'pass';

  return {
    schema_version: AntiSlideshowSchemaVersion,
    ...(input.source ? { source: input.source } : {}),
    ok: verdict !== 'fail',
    verdict,
    score,
    shot_count: shotCount,
    total_duration_seconds: round3(totalDuration),
    carried_joins: carriedJoins,
    basic_joins: basicJoins,
    total_joins: totalJoins,
    carriedRatio: round3(carriedRatio),
    layoutDiversity: round3(layoutDiversity),
    unique_layouts: uniqueLayouts,
    max_consecutive_layout: maxConsecutiveLayout,
    ...(dominantBackground ? { dominant_background: dominantBackground } : {}),
    dominant_background_ratio: round3(dominantBackgroundRatio),
    duration_cv: durationCv !== null ? round3(durationCv) : null,
    joins,
    violations,
    suggestions: [...new Set(violations.map((v) => v.suggestion))],
  };
}

/** 直接对分镜文件或项目目录运行反幻灯片检查。 */
export function analyzeAntiSlideshowPath(
  targetPath: string,
  opts: AntiSlideshowOptions & { fps?: number } = {},
): AntiSlideshowReport {
  return analyzeAntiSlideshow(loadAntiSlideshowInput(targetPath, opts.fps ?? 30), opts);
}

/** 原子写出 anti-slideshow JSON 报告。 */
export function writeAntiSlideshowReportJSON(report: AntiSlideshowReport, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  atomicWrite(dest, marshalIndent(report) + '\n', 0o644);
}
