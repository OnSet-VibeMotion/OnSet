/**
 * 产品发布赛道五幕快切分镜表校验器（production/launch/storyboard.json）。
 */
import {
  LaunchActOrder,
  type LaunchAudioMode,
  type LaunchBrief,
  type LaunchLanguage,
  LaunchMaxDurationSeconds,
  LaunchMinDurationSeconds,
  LaunchRecommendedShotMaxSeconds,
  LaunchRecommendedShotMinSeconds,
  LaunchSceneIdPattern,
  type LaunchSfxCue,
  type LaunchSfxKind,
  type LaunchShot,
  type LaunchStoryboard,
  type LaunchValidationResult,
  ValidLaunchActs,
  ValidLaunchAudioModes,
  ValidLaunchLanguages,
  ValidLaunchSfxKinds,
} from './types';

const BulletSlidePattern = /(?:^|\n)\s*(?:[-*•·]|\d+[.)、])\s+\S+/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function trimStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** 严格校验五幕快切分镜表（production/launch/storyboard.json）。 */
export function validateLaunchStoryboard(
  raw: unknown,
  brief?: LaunchBrief | null,
): { storyboard: LaunchStoryboard | null; result: LaunchValidationResult } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(raw)) {
    return { storyboard: null, result: { ok: false, errors: ['storyboard 必须是 JSON 对象'], warnings } };
  }
  if (raw.schema !== 1) errors.push('storyboard.schema 必须为 1');

  const title = trimStr(raw.title);
  if (!title) errors.push('storyboard.title 不能为空');

  const audioMode = (trimStr(raw.audio_mode) || brief?.audio_mode || 'music_sfx') as LaunchAudioMode;
  if (!ValidLaunchAudioModes.has(audioMode)) errors.push(`storyboard.audio_mode 不合法：${audioMode}`);

  const language = (trimStr(raw.language) || brief?.language || 'zh') as LaunchLanguage;
  if (!ValidLaunchLanguages.has(language)) errors.push(`storyboard.language 不合法：${language}`);

  const knownAssetIds = new Set((brief?.assets ?? []).map((a) => a.id));
  const shots: LaunchShot[] = [];
  const shotIds = new Set<string>();
  const seenActs = new Set<string>();
  let lastActIdx = -1;
  let sumDuration = 0;
  let voiceoverCount = 0;

  if (!Array.isArray(raw.shots) || raw.shots.length === 0) {
    errors.push('storyboard.shots 必须包含至少 1 个镜头');
  } else {
    for (let i = 0; i < raw.shots.length; i++) {
      const item = raw.shots[i];
      const tag = `shots[${i}]`;
      if (!isRecord(item)) {
        errors.push(`${tag} 必须是对象`);
        continue;
      }
      const id = trimStr(item.id);
      if (!LaunchSceneIdPattern.test(id) || id.startsWith('-')) {
        errors.push(`${tag}.id 不是合法镜头编号：${id || '空'}`);
      } else if (shotIds.has(id.toLowerCase())) {
        errors.push(`${tag}.id 重复：${id}`);
      } else {
        shotIds.add(id.toLowerCase());
      }

      const act = trimStr(item.act);
      if (!ValidLaunchActs.has(act as LaunchShot['act'])) {
        errors.push(`${tag}.act 必须为 hook / contrast / reveal / proof / cta（收到：${act || '空'}）`);
      } else {
        seenActs.add(act);
        const idx = LaunchActOrder.indexOf(act as LaunchShot['act']);
        if (idx < lastActIdx) warnings.push(`${tag}（${id}）幕次 ${act} 晚于前镜顺序，请确认是否刻意回切`);
        lastActIdx = Math.max(lastActIdx, idx);
      }

      const dur = typeof item.duration_seconds === 'number' ? item.duration_seconds : Number.NaN;
      if (!Number.isFinite(dur) || dur < 1 / 30) {
        errors.push(`${tag}.duration_seconds 必须是至少一帧的正数`);
      } else {
        sumDuration += dur;
        if (dur < LaunchRecommendedShotMinSeconds || dur > LaunchRecommendedShotMaxSeconds) {
          warnings.push(
            `${tag}（${id}）时长 ${dur}s 超出快切推荐区间（${LaunchRecommendedShotMinSeconds}–${LaunchRecommendedShotMaxSeconds}s）`,
          );
        }
      }

      const headline = trimStr(item.headline);
      if (!headline) errors.push(`${tag}.headline 不能为空（纯视觉快切也需填精炼主标题或画面动作标签）`);
      else if (BulletSlidePattern.test(headline) || headline.length > 80) {
        warnings.push(`${tag}（${id}）headline 过长或呈 PPT 列表形态，请精简为单焦点动态标题`);
      }

      const visualDirection = trimStr(item.visual_direction);
      if (!visualDirection) errors.push(`${tag}.visual_direction 不能为空`);

      const assetIds: string[] = [];
      if (item.asset_ids !== undefined) {
        if (!Array.isArray(item.asset_ids)) {
          errors.push(`${tag}.asset_ids 必须是字符串数组`);
        } else {
          for (const aid of item.asset_ids) {
            const s = trimStr(aid);
            if (!s) continue;
            if (brief && !knownAssetIds.has(s)) {
              errors.push(`${tag}.asset_ids 引用了 launch-brief.json 中未登记的素材：${s}`);
            }
            assetIds.push(s);
          }
        }
      }

      const sfxCues: LaunchSfxCue[] = [];
      if (item.sfx_cues !== undefined) {
        if (!Array.isArray(item.sfx_cues)) {
          errors.push(`${tag}.sfx_cues 必须是数组`);
        } else {
          for (let j = 0; j < item.sfx_cues.length; j++) {
            const cueItem = item.sfx_cues[j];
            const cTag = `${tag}.sfx_cues[${j}]`;
            if (!isRecord(cueItem)) {
              errors.push(`${cTag} 必须是对象`);
              continue;
            }
            const at = typeof cueItem.at_seconds === 'number' ? cueItem.at_seconds : Number.NaN;
            if (!Number.isFinite(at) || at < 0 || (Number.isFinite(dur) && at > dur + 1e-6)) {
              errors.push(`${cTag}.at_seconds 必须落在 [0, ${dur}] 秒内`);
            }
            const cue = trimStr(cueItem.cue);
            if (!cue) errors.push(`${cTag}.cue 不能为空`);
            const kind = trimStr(cueItem.kind) as LaunchSfxKind;
            if (kind && !ValidLaunchSfxKinds.has(kind)) errors.push(`${cTag}.kind 不合法：${kind}`);
            sfxCues.push({ at_seconds: at, cue, ...(kind ? { kind } : {}) });
          }
        }
      }

      const voiceover = trimStr(item.voiceover);
      if (voiceover) {
        voiceoverCount++;
        if (audioMode === 'music_sfx' && voiceover.length > 60) {
          warnings.push(`${tag}（${id}）在 music_sfx 纯音乐模式下包含较长 voiceover 段落，纯视觉镜头无需长口播`);
        }
      }

      const uiDemo = trimStr(item.ui_demo);
      const transitionIn = trimStr(item.transition_in);
      const transitionOut = trimStr(item.transition_out);
      const motionEffects = Array.isArray(item.motion_effects)
        ? item.motion_effects.map(trimStr).filter(Boolean)
        : undefined;

      shots.push({
        id,
        act: act as LaunchShot['act'],
        duration_seconds: dur,
        headline,
        visual_direction: visualDirection,
        ...(uiDemo ? { ui_demo: uiDemo } : {}),
        ...(assetIds.length > 0 ? { asset_ids: assetIds } : {}),
        ...(voiceover ? { voiceover } : {}),
        ...(sfxCues.length > 0 ? { sfx_cues: sfxCues } : {}),
        ...(transitionIn ? { transition_in: transitionIn } : {}),
        ...(transitionOut ? { transition_out: transitionOut } : {}),
        ...(motionEffects && motionEffects.length > 0 ? { motion_effects: motionEffects } : {}),
      });
    }
  }

  const totalDeclared = typeof raw.total_duration_seconds === 'number' ? raw.total_duration_seconds : sumDuration;
  const effectiveTotal = Number(sumDuration.toFixed(3));
  if (shots.length > 0) {
    if (effectiveTotal < LaunchMinDurationSeconds - 0.05 || effectiveTotal > LaunchMaxDurationSeconds + 0.05) {
      errors.push(
        `分镜总时长 ${effectiveTotal}s 超出产品发布片推荐区间（${LaunchMinDurationSeconds}–${LaunchMaxDurationSeconds} 秒）`,
      );
    }
    if (typeof raw.total_duration_seconds === 'number' && Math.abs(totalDeclared - effectiveTotal) > 0.25) {
      errors.push(`total_duration_seconds（${totalDeclared}s）与各镜时长之和（${effectiveTotal}s）不一致`);
    }
    const missingActs = LaunchActOrder.filter((a) => !seenActs.has(a));
    if (missingActs.length > 0) {
      warnings.push(`五幕结构尚未覆盖以下幕次：${missingActs.join('、')}`);
    }
    if (audioMode === 'voiceover' && voiceoverCount === 0) {
      warnings.push('audio_mode 为 voiceover，但各镜均未填写 voiceover 短句');
    }
  }

  if (errors.length > 0) {
    return { storyboard: null, result: { ok: false, errors, warnings } };
  }

  const updatedAt = trimStr(raw.updated_at);
  const storyboard: LaunchStoryboard = {
    schema: 1,
    title,
    audio_mode: audioMode,
    language,
    total_duration_seconds: effectiveTotal,
    shots,
    ...(updatedAt ? { updated_at: updatedAt } : {}),
  };
  return { storyboard, result: { ok: true, errors: [], warnings } };
}
