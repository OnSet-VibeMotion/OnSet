/**
 * 产品发布赛道一镜到底（One-Take Continuous Stage）节拍表模型与严格校验器。
 *
 * 强制契约：
 * 1. 先产出 3 条互异的单句视觉概念（concepts），脚本前必须拍板 1 条（selected_concept_id）；
 * 2. 节拍时长变异系数 CV >= 0.25，杜绝等长幻灯片式单调节奏；
 * 3. 每个相邻节拍边界必须显式声明 carry_anchor（兼容 carryAnchor）；
 * 4. 每个节拍必须显式声明 hold_ms（兼容 holdMs）且全片须包含有意设计的静止停顿节拍（Rest Beats）。
 */
import {
  type LaunchAct,
  type LaunchAudioMode,
  type LaunchBrief,
  LaunchIdPattern,
  type LaunchLanguage,
  LaunchMaxDurationSeconds,
  LaunchMinDurationSeconds,
  type LaunchOneTakeBeatSheet,
  LaunchSceneIdPattern,
  type LaunchSfxCue,
  type LaunchSfxKind,
  type LaunchValidationResult,
  type OneTakeBeat,
  type OneTakeCameraTarget,
  type OneTakeConceptOption,
  type OneTakeValidationMetrics,
  ValidLaunchActs,
  ValidLaunchAudioModes,
  ValidLaunchLanguages,
  ValidLaunchSfxKinds,
} from './types';

export const OneTakeRequiredConceptsCount = 3;
export const OneTakeMinBeats = 3;
export const OneTakeMinDurationCV = 0.25;
export const OneTakeRestHoldThresholdMs = 200;
export const OneTakeMaxHoldRatio = 0.85;

const ForbiddenAnchorTokens = new Set(['none', 'null', 'n/a', 'na', 'cut', 'fade', 'todo', 'tbd', '无', '空', '硬切']);
const MultiSentencePattern = /[.!?。！？]+[\t ]*\S/;

export interface ValidateOneTakeOptions {
  brief?: LaunchBrief | null;
  minDurationSeconds?: number;
  maxDurationSeconds?: number;
}

export interface ValidateOneTakeResult {
  beatSheet: LaunchOneTakeBeatSheet | null;
  result: LaunchValidationResult;
  metrics: OneTakeValidationMetrics;
}

export function emptyOneTakeMetrics(): OneTakeValidationMetrics {
  return {
    duration_cv: 0,
    total_duration_seconds: 0,
    beat_count: 0,
    rest_beat_count: 0,
    total_hold_ms: 0,
    boundary_count: 0,
    carried_boundaries: 0,
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const trimStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** 计算节拍时长数组的总体变异系数 CV = stddev / mean。 */
export function computeDurationCV(durations: readonly number[]): number {
  const valid = durations.filter((d) => Number.isFinite(d) && d > 0);
  if (valid.length < 2) return 0;
  const mean = valid.reduce((acc, d) => acc + d, 0) / valid.length;
  if (mean <= 0) return 0;
  const variance = valid.reduce((acc, d) => acc + (d - mean) ** 2, 0) / valid.length;
  return Math.sqrt(variance) / mean;
}

function normalizeSentenceKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\t\r\n ]+/g, ' ')
    .replace(/[.,!?;:'"`~()[\]{}。，！？；：“”‘’（）【】—\-_/\\]/g, '')
    .trim();
}

function sentenceBigrams(s: string): Set<string> {
  const norm = normalizeSentenceKey(s).replace(/ /g, '');
  const out = new Set<string>();
  const chars = [...norm];
  if (chars.length <= 2) {
    if (norm) out.add(norm);
    return out;
  }
  for (let i = 0; i < chars.length - 1; i++) out.add(chars[i]! + chars[i + 1]!);
  return out;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const k of a) if (b.has(k)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function isSingleSentence(text: string): boolean {
  if (!text || /[\r\n]/.test(text)) return false;
  const trimmed = text.trim().replace(/[.!?。！？]+$/, '');
  return trimmed.length > 0 && !MultiSentencePattern.test(trimmed);
}

function validateConcepts(rawConcepts: unknown, rawSelected: string, errors: string[]): OneTakeConceptOption[] {
  const concepts: OneTakeConceptOption[] = [];
  if (!Array.isArray(rawConcepts) || rawConcepts.length !== OneTakeRequiredConceptsCount) {
    errors.push(
      `concepts 必须包含恰好 ${OneTakeRequiredConceptsCount} 条互异的单句视觉概念（收到：${Array.isArray(rawConcepts) ? rawConcepts.length : 0}）`,
    );
    return concepts;
  }
  const seenIds = new Set<string>();
  const seenNorms: Array<{ id: string; key: string; grams: Set<string> }> = [];
  for (let i = 0; i < rawConcepts.length; i++) {
    const item = rawConcepts[i];
    const tag = `concepts[${i}]`;
    if (!isRecord(item)) {
      errors.push(`${tag} 必须是对象`);
      continue;
    }
    const id = trimStr(item.id);
    if (!LaunchIdPattern.test(id)) errors.push(`${tag}.id 必须是小写字母开头的 slug：${id || '空'}`);
    else if (seenIds.has(id)) errors.push(`${tag}.id 重复：${id}`);
    else seenIds.add(id);

    const oneLiner = trimStr(item.one_liner ?? item.oneLiner ?? item.sentence);
    if (!oneLiner) errors.push(`${tag}.one_liner 不能为空`);
    else if (!isSingleSentence(oneLiner)) errors.push(`${tag}.one_liner 必须浓缩为单句视觉概念，禁止多句段落或换行`);
    else {
      const key = normalizeSentenceKey(oneLiner);
      const grams = sentenceBigrams(oneLiner);
      for (const prev of seenNorms) {
        if (prev.key === key || jaccardSimilarity(prev.grams, grams) >= 0.85) {
          errors.push(`${tag}.one_liner 与概念 ${prev.id} 高度雷同，3 条概念必须互异`);
          break;
        }
      }
      seenNorms.push({ id: id || tag, key, grams });
    }
    const hook = trimStr(item.visual_hook ?? item.visualHook);
    concepts.push({ id, one_liner: oneLiner, ...(hook ? { visual_hook: hook } : {}) });
  }
  if (!rawSelected) errors.push('selected_concept_id 不能为空，必须在写节拍前从 3 条概念中选定 1 条');
  else if (!seenIds.has(rawSelected))
    errors.push(`selected_concept_id（${rawSelected}）必须命中 concepts 中已登记的 3 条概念之一`);
  return concepts;
}

function parseCameraTarget(rawCam: unknown): OneTakeCameraTarget | undefined {
  if (!isRecord(rawCam)) return undefined;
  const cam: OneTakeCameraTarget = {};
  if (typeof rawCam.x === 'number' && Number.isFinite(rawCam.x)) cam.x = rawCam.x;
  if (typeof rawCam.y === 'number' && Number.isFinite(rawCam.y)) cam.y = rawCam.y;
  if (typeof rawCam.zoom === 'number' && Number.isFinite(rawCam.zoom) && rawCam.zoom > 0) cam.zoom = rawCam.zoom;
  const rot = rawCam.rotate_deg ?? rawCam.rotateDeg;
  if (typeof rot === 'number' && Number.isFinite(rot)) cam.rotate_deg = rot;
  const sel = trimStr(rawCam.focus_selector ?? rawCam.focusSelector);
  if (sel) cam.focus_selector = sel;
  return Object.keys(cam).length > 0 ? cam : undefined;
}

function parseBeatSfx(rawSfx: unknown, dur: number, tag: string, errors: string[]): LaunchSfxCue[] {
  if (rawSfx === undefined) return [];
  if (!Array.isArray(rawSfx)) {
    errors.push(`${tag}.sfx_cues 必须是数组`);
    return [];
  }
  const out: LaunchSfxCue[] = [];
  for (let j = 0; j < rawSfx.length; j++) {
    const c = rawSfx[j];
    if (!isRecord(c)) {
      errors.push(`${tag}.sfx_cues[${j}] 必须是对象`);
      continue;
    }
    const at = typeof c.at_seconds === 'number' ? c.at_seconds : Number.NaN;
    if (!Number.isFinite(at) || at < 0 || (Number.isFinite(dur) && at > dur + 1e-6)) {
      errors.push(`${tag}.sfx_cues[${j}].at_seconds 必须落在 [0, ${dur}] 秒内`);
    }
    const cue = trimStr(c.cue);
    if (!cue) errors.push(`${tag}.sfx_cues[${j}].cue 不能为空`);
    const kind = trimStr(c.kind) as LaunchSfxKind;
    if (kind && !ValidLaunchSfxKinds.has(kind)) errors.push(`${tag}.sfx_cues[${j}].kind 不合法：${kind}`);
    out.push({ at_seconds: at, cue, ...(kind ? { kind } : {}) });
  }
  return out;
}

/** 严格校验一镜到底单舞台节拍表（production/launch/onetake-beats.json）。 */
export function validateOneTakeBeatSheet(raw: unknown, opts: ValidateOneTakeOptions = {}): ValidateOneTakeResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(raw)) {
    return {
      beatSheet: null,
      result: { ok: false, errors: ['onetake beat sheet 必须是 JSON 对象'], warnings },
      metrics: emptyOneTakeMetrics(),
    };
  }
  if (raw.schema !== 1) errors.push('schema 必须为 1');
  const mode = trimStr(raw.mode || 'one_take');
  if (mode !== 'one_take') errors.push(`mode 必须为 one_take（收到：${mode}）`);

  const title = trimStr(raw.title);
  if (!title) errors.push('title 不能为空');

  const brief = opts.brief ?? null;
  const audioMode = (trimStr(raw.audio_mode ?? raw.audioMode) || brief?.audio_mode || 'music_sfx') as LaunchAudioMode;
  if (!ValidLaunchAudioModes.has(audioMode)) errors.push(`audio_mode 不合法：${audioMode}`);
  const language = (trimStr(raw.language) || brief?.language || 'zh') as LaunchLanguage;
  if (!ValidLaunchLanguages.has(language)) errors.push(`language 不合法：${language}`);

  const selectedConceptId = trimStr(raw.selected_concept_id ?? raw.selectedConceptId);
  const concepts = validateConcepts(raw.concepts, selectedConceptId, errors);

  const knownAssetIds = new Set((brief?.assets ?? []).map((a) => a.id));
  const beats: OneTakeBeat[] = [];
  const beatIds = new Set<string>();
  const durations: number[] = [];
  let sumDuration = 0;
  let restBeatCount = 0;
  let totalHoldMs = 0;
  let carriedBoundaries = 0;

  if (!Array.isArray(raw.beats) || raw.beats.length < OneTakeMinBeats) {
    errors.push(
      `beats 至少需要 ${OneTakeMinBeats} 个连续节拍（收到：${Array.isArray(raw.beats) ? raw.beats.length : 0}）`,
    );
  } else {
    const totalBeats = raw.beats.length;
    for (let i = 0; i < totalBeats; i++) {
      const item = raw.beats[i];
      const tag = `beats[${i}]`;
      if (!isRecord(item)) {
        errors.push(`${tag} 必须是对象`);
        continue;
      }
      const id = trimStr(item.id);
      if (!LaunchSceneIdPattern.test(id) || id.startsWith('-'))
        errors.push(`${tag}.id 不是合法节拍编号：${id || '空'}`);
      else if (beatIds.has(id.toLowerCase())) errors.push(`${tag}.id 重复：${id}`);
      else beatIds.add(id.toLowerCase());

      const act = trimStr(item.act);
      if (!ValidLaunchActs.has(act as LaunchAct)) {
        errors.push(`${tag}.act 必须为 hook / contrast / reveal / proof / cta（收到：${act || '空'}）`);
      }

      const rawDur = item.duration_seconds ?? item.durationSeconds;
      const dur = typeof rawDur === 'number' ? rawDur : Number.NaN;
      if (!Number.isFinite(dur) || dur < 0.25) errors.push(`${tag}.duration_seconds 必须是至少 0.25 秒的正数`);
      else {
        sumDuration += dur;
        durations.push(dur);
      }

      const rawHold = item.hold_ms ?? item.holdMs;
      const holdMs = typeof rawHold === 'number' ? rawHold : Number.NaN;
      if (!Number.isFinite(holdMs) || holdMs < 0) errors.push(`${tag}.hold_ms (holdMs) 必须为非负毫秒数`);
      else {
        if (Number.isFinite(dur) && holdMs > dur * 1000 * OneTakeMaxHoldRatio) {
          errors.push(`${tag}.hold_ms（${holdMs}ms）不得超过该拍总时长的 ${Math.round(OneTakeMaxHoldRatio * 100)}%`);
        }
        totalHoldMs += holdMs;
        if (holdMs >= OneTakeRestHoldThresholdMs) restBeatCount++;
      }

      const headline = trimStr(item.headline);
      if (!headline) errors.push(`${tag}.headline 不能为空`);
      const visualDirection = trimStr(item.visual_direction ?? item.visualDirection);
      if (!visualDirection) errors.push(`${tag}.visual_direction 不能为空`);

      const carryAnchor = trimStr(item.carry_anchor ?? item.carryAnchor);
      if (i < totalBeats - 1) {
        if (!carryAnchor || ForbiddenAnchorTokens.has(carryAnchor.toLowerCase())) {
          errors.push(`${tag}（${id || tag} → 下一拍边界）必须显式声明有效的 carry_anchor / carryAnchor`);
        } else carriedBoundaries++;
      }
      const carryTo = trimStr(item.carry_to_anchor ?? item.carryToAnchor);

      const assetIds: string[] = [];
      if (item.asset_ids !== undefined) {
        if (!Array.isArray(item.asset_ids)) errors.push(`${tag}.asset_ids 必须是字符串数组`);
        else {
          for (const aid of item.asset_ids) {
            const s = trimStr(aid);
            if (!s) continue;
            if (brief && !knownAssetIds.has(s))
              errors.push(`${tag}.asset_ids 引用了 launch-brief.json 中未登记的素材：${s}`);
            assetIds.push(s);
          }
        }
      }

      const sfxCues = parseBeatSfx(item.sfx_cues, dur, tag, errors);
      const camera = parseCameraTarget(item.camera);
      const rawUi = item.ui_components ?? item.uiComponents;
      const uiComponents = Array.isArray(rawUi) ? rawUi.map(trimStr).filter(Boolean) : undefined;
      const rawRecoil = item.recoil_at_seconds ?? item.recoilAtSeconds;
      const recoilAt = Array.isArray(rawRecoil)
        ? rawRecoil.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0)
        : undefined;

      beats.push({
        id,
        act: act as LaunchAct,
        duration_seconds: dur,
        hold_ms: Number.isFinite(holdMs) ? Math.round(holdMs) : 0,
        headline,
        visual_direction: visualDirection,
        ...(carryAnchor ? { carry_anchor: carryAnchor } : {}),
        ...(carryTo ? { carry_to_anchor: carryTo } : {}),
        ...(camera ? { camera } : {}),
        ...(uiComponents?.length ? { ui_components: uiComponents } : {}),
        ...(assetIds.length ? { asset_ids: assetIds } : {}),
        ...(sfxCues.length ? { sfx_cues: sfxCues } : {}),
        ...(recoilAt?.length ? { recoil_at_seconds: recoilAt } : {}),
      });
    }
  }

  const effectiveTotal = Number(sumDuration.toFixed(3));
  const durationCv = Number(computeDurationCV(durations).toFixed(4));
  const minDur = opts.minDurationSeconds ?? LaunchMinDurationSeconds;
  const maxDur = opts.maxDurationSeconds ?? LaunchMaxDurationSeconds;
  const boundaryCount = Math.max(0, beats.length - 1);

  if (beats.length >= OneTakeMinBeats) {
    if (effectiveTotal < minDur - 0.05 || effectiveTotal > maxDur + 0.05) {
      errors.push(`一镜到底总时长 ${effectiveTotal}s 超出允许区间（${minDur}–${maxDur} 秒）`);
    }
    const declaredTotal = raw.total_duration_seconds ?? raw.totalDurationSeconds;
    if (typeof declaredTotal === 'number' && Math.abs(declaredTotal - effectiveTotal) > 0.25) {
      errors.push(`total_duration_seconds（${declaredTotal}s）与各拍时长之和（${effectiveTotal}s）不一致`);
    }
    if (durationCv < OneTakeMinDurationCV) {
      errors.push(
        `节拍时长变异系数 CV=${durationCv.toFixed(3)} 低于下限 ${OneTakeMinDurationCV}：禁止等长幻灯片式节拍，请拉开冲刺拍与停留拍时长对比`,
      );
    }
    const minRestBeats = beats.length >= 4 ? 2 : 1;
    if (restBeatCount < minRestBeats) {
      errors.push(
        `全片至少需要 ${minRestBeats} 个有意静止停顿节拍（hold_ms >= ${OneTakeRestHoldThresholdMs}ms），当前仅 ${restBeatCount} 个`,
      );
    }
    const lastBeat = beats[beats.length - 1];
    if (lastBeat && lastBeat.hold_ms < 500) {
      warnings.push(`尾拍（${lastBeat.id}）hold_ms 仅 ${lastBeat.hold_ms}ms，建议 >= 500ms 留足品牌定版与可读停顿`);
    }
  }

  const metrics: OneTakeValidationMetrics = {
    duration_cv: durationCv,
    total_duration_seconds: effectiveTotal,
    beat_count: beats.length,
    rest_beat_count: restBeatCount,
    total_hold_ms: Math.round(totalHoldMs),
    boundary_count: boundaryCount,
    carried_boundaries: carriedBoundaries,
  };
  if (errors.length > 0) return { beatSheet: null, result: { ok: false, errors, warnings }, metrics };

  const updatedAt = trimStr(raw.updated_at);
  return {
    beatSheet: {
      schema: 1,
      mode: 'one_take',
      title,
      audio_mode: audioMode,
      language,
      total_duration_seconds: effectiveTotal,
      concepts,
      selected_concept_id: selectedConceptId,
      beats,
      ...(updatedAt ? { updated_at: updatedAt } : {}),
    },
    result: { ok: true, errors: [], warnings },
    metrics,
  };
}
