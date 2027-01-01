/**
 * 专栏辅助的白名单解析。公开的 `parseSeriesAssist` 仍从 `./assist` 导出。
 */
import { normalizeMotionEffectRef } from '../flow';
import { goTrimSpace } from '../gofmt';
import type { SeriesAssistCatalog, SeriesAssistModeOption } from './assist';
import type { PublishTemplateInput, SeriesDefaults } from './types';

export function cleanStr(v: unknown): string {
  return typeof v === 'string' ? goTrimSpace(v) : '';
}

export function cleanStrList(v: unknown, max: number): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of v) {
    const s = cleanStr(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

export function parsePublishTemplate(raw: unknown): PublishTemplateInput | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const title_pattern = cleanStr(r.title_pattern) || undefined;
  const hasHashtags = Array.isArray(r.default_hashtags);
  const default_hashtags = hasHashtags ? cleanStrList(r.default_hashtags, 10) : undefined;
  const description_footer = cleanStr(r.description_footer) || undefined;
  const cover_guidelines = cleanStr(r.cover_guidelines) || undefined;
  const credits_lines = cleanStrList(r.credits_lines, 10);
  if (!title_pattern && !hasHashtags && !description_footer && !cover_guidelines && credits_lines.length === 0) {
    return undefined;
  }
  return {
    ...(title_pattern ? { title_pattern } : {}),
    ...(hasHashtags ? { default_hashtags } : {}),
    ...(description_footer ? { description_footer } : {}),
    ...(cover_guidelines ? { cover_guidelines } : {}),
    ...(credits_lines.length > 0 ? { credits_lines } : {}),
  };
}

/** 强白名单校验：只保留命中真实目录的预设 ID，其余清为空并记录中文提醒。 */
export function filterDefaultsByCatalog(
  raw: unknown,
  catalog: SeriesAssistCatalog,
): { defaults: SeriesDefaults; warnings: string[] } {
  const defaults: SeriesDefaults = {};
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { defaults, warnings };
  const d = raw as Record<string, unknown>;

  const canvasIds = new Set(catalog.canvases.map((c) => c.id));
  const rawCanvas = cleanStr(d.canvas);
  if (rawCanvas) {
    if (canvasIds.has(rawCanvas)) defaults.canvas = rawCanvas;
    else warnings.push(`推荐的画幅「${rawCanvas}」不在当前可用画幅中，已自动忽略。`);
  }

  const rawDelivery = cleanStr(d.delivery);
  const rawNarration = cleanStr(d.narration);
  if (rawDelivery || rawNarration) {
    let matched: SeriesAssistModeOption | undefined;
    if (rawDelivery && rawNarration) {
      matched = catalog.modes.find((m) => m.delivery === rawDelivery && m.narration === rawNarration);
    } else if (rawDelivery) {
      matched =
        catalog.modes.find((m) => m.delivery === rawDelivery && m.narration === 'solo') ??
        catalog.modes.find((m) => m.delivery === rawDelivery);
    }
    if (matched) {
      defaults.delivery = matched.delivery;
      defaults.narration = matched.narration;
    } else {
      const label = [rawDelivery, rawNarration].filter(Boolean).join('/');
      warnings.push(`推荐的做法「${label}」不在当前可用做法中，已自动忽略。`);
    }
  }

  const styleKeys = new Set(catalog.film_styles.map((s) => s.key));
  const rawStyle = cleanStr(d.film_style);
  if (rawStyle) {
    if (styleKeys.has(rawStyle)) defaults.film_style = rawStyle;
    else warnings.push(`推荐的整片风格「${rawStyle}」不在当前风格目录中，已自动忽略。`);
  }

  const voiceNames = new Set(catalog.voices.map((v) => v.name));
  const rawVoice = cleanStr(d.tts_voice);
  if (rawVoice) {
    if (voiceNames.has(rawVoice)) defaults.tts_voice = rawVoice;
    else warnings.push(`推荐的音色「${rawVoice}」不在当前音色库中，已自动忽略。`);
  }

  const brandKitIds = new Set((catalog.brand_kits ?? []).map((k) => k.id));
  const rawBrand = cleanStr(d.brand_kit_id);
  if (rawBrand) {
    if (brandKitIds.has(rawBrand)) defaults.brand_kit_id = rawBrand;
    else warnings.push(`推荐的品牌包「${rawBrand}」不在当前品牌包列表中，已自动忽略。`);
  }

  if (Array.isArray(d.motion_effects) && catalog.motion_effects?.length) {
    const valid = new Set(catalog.motion_effects.map((m) => m.ref));
    const kept: string[] = [];
    for (const rawRef of cleanStrList(d.motion_effects, 8)) {
      let ref = '';
      try {
        ref = normalizeMotionEffectRef(rawRef);
      } catch {
        /* ignore */
      }
      if (ref && valid.has(ref) && !kept.includes(ref)) kept.push(ref);
      else if (!ref || !valid.has(ref)) warnings.push(`推荐的常用动效「${rawRef}」不在当前动效目录中，已自动忽略。`);
    }
    if (kept.length > 0) defaults.motion_effects = kept;
  }

  return { defaults, warnings };
}
