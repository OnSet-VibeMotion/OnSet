/**
 * StoryLedger（连载剧情账本）与 StoryOutline（单集戏剧大纲/节拍表）的严格校验。
 */
import {
  type StoryBeat,
  type StoryBeatAct,
  type StoryBible,
  type StoryCharacterState,
  type StoryEpisodeEntry,
  type StoryForeshadowing,
  type StoryForeshadowingResolution,
  type StoryInputMode,
  type StoryLedger,
  type StoryOutline,
  type StoryValidationResult,
  ValidBeatActs,
  ValidStoryInputModes,
} from './types';
import { cleanStr, cleanStrList, isRecord, parseSlugField } from './validate_bible';

/** 校验并规范化单集剧情记忆条目。 */
export function validateEpisodeEntry(
  raw: unknown,
  bible?: StoryBible | null,
): { entry?: StoryEpisodeEntry; result: StoryValidationResult } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(raw)) {
    return { result: { ok: false, errors: ['单集记忆条目必须是 JSON 对象'], warnings } };
  }
  const ep = raw.episode;
  if (typeof ep !== 'number' || !Number.isInteger(ep) || ep < 1) {
    errors.push('episode 必须是正整数');
  }
  const title = cleanStr(raw.title);
  if (!title) errors.push('title（本集标题）不能为空');
  const recap = cleanStr(raw.recap);
  if (!recap) errors.push('recap（本集剧情摘要）不能为空');

  const charSet = new Set((bible?.characters ?? []).map((c) => c.id));
  const locSet = new Set((bible?.locations ?? []).map((l) => l.id));
  const propSet = new Set((bible?.props ?? []).map((p) => p.id));

  const states: StoryCharacterState[] = [];
  if (raw.character_states !== undefined) {
    if (!Array.isArray(raw.character_states)) errors.push('character_states 必须是数组');
    else {
      for (const [idx, item] of raw.character_states.entries()) {
        const p = `character_states[${idx}]`;
        if (!isRecord(item)) {
          errors.push(`${p} 必须是对象`);
          continue;
        }
        const cid = parseSlugField(item.character_id, `${p}.character_id`, errors);
        if (cid && charSet.size > 0 && !charSet.has(cid)) {
          warnings.push(`${p}.character_id「${cid}」未在 Story Bible 角色表中登记`);
        }
        const lid = cleanStr(item.location_id);
        if (lid && locSet.size > 0 && !locSet.has(lid)) {
          warnings.push(`${p}.location_id「${lid}」未在 Story Bible 场景表中登记`);
        }
        let held: string[] | undefined;
        if (item.props_held !== undefined && item.props_held !== null) {
          if (!Array.isArray(item.props_held)) {
            errors.push(`${p}.props_held 必须是字符串数组`);
          } else {
            const errBefore = errors.length;
            const parsed = cleanStrList(item.props_held, `${p}.props_held`, errors);
            if (errors.length === errBefore) held = parsed ?? [];
          }
        }
        if (held && propSet.size > 0) {
          for (const pid of held) {
            if (!propSet.has(pid)) warnings.push(`${p}.props_held 包含未登记道具：${pid}`);
          }
        }
        states.push({
          character_id: cid,
          ...(lid ? { location_id: lid } : {}),
          ...(cleanStr(item.status) ? { status: cleanStr(item.status) } : {}),
          ...(cleanStr(item.relationships) ? { relationships: cleanStr(item.relationships) } : {}),
          ...(held !== undefined ? { props_held: held } : {}),
        });
      }
    }
  }

  const planted: StoryForeshadowing[] = [];
  const plantedIds = new Set<string>();
  if (raw.foreshadowing_planted !== undefined) {
    if (!Array.isArray(raw.foreshadowing_planted)) errors.push('foreshadowing_planted 必须是数组');
    else {
      for (const [idx, item] of raw.foreshadowing_planted.entries()) {
        const p = `foreshadowing_planted[${idx}]`;
        if (!isRecord(item)) {
          errors.push(`${p} 必须是对象`);
          continue;
        }
        const fid = parseSlugField(item.id, `${p}.id`, errors);
        if (fid && plantedIds.has(fid)) errors.push(`本集新埋伏笔 id 重复：${fid}`);
        if (fid) plantedIds.add(fid);
        const summary = cleanStr(item.summary);
        if (!summary) errors.push(`${p}.summary 不能为空`);
        planted.push({
          id: fid,
          summary: summary ?? '',
          ...(cleanStr(item.clue) ? { clue: cleanStr(item.clue) } : {}),
        });
      }
    }
  }

  const resolved: StoryForeshadowingResolution[] = [];
  if (raw.foreshadowing_resolved !== undefined) {
    if (!Array.isArray(raw.foreshadowing_resolved)) errors.push('foreshadowing_resolved 必须是数组');
    else {
      for (const [idx, item] of raw.foreshadowing_resolved.entries()) {
        const p = `foreshadowing_resolved[${idx}]`;
        if (!isRecord(item)) {
          errors.push(`${p} 必须是对象`);
          continue;
        }
        const fid = parseSlugField(item.id, `${p}.id`, errors);
        const resolution = cleanStr(item.resolution);
        if (!resolution) errors.push(`${p}.resolution 不能为空`);
        resolved.push({ id: fid, resolution: resolution ?? '' });
      }
    }
  }

  const ok = errors.length === 0;
  const entry: StoryEpisodeEntry | undefined = ok
    ? {
        episode: ep as number,
        title: title!,
        ...(cleanStr(raw.project_dir) ? { project_dir: cleanStr(raw.project_dir) } : {}),
        recap: recap!,
        ...(states.length > 0 ? { character_states: states } : {}),
        ...(planted.length > 0 ? { foreshadowing_planted: planted } : {}),
        ...(resolved.length > 0 ? { foreshadowing_resolved: resolved } : {}),
        ...(cleanStr(raw.cliffhanger) ? { cliffhanger: cleanStr(raw.cliffhanger) } : {}),
        recorded_at: cleanStr(raw.recorded_at) ?? new Date().toISOString(),
      }
    : undefined;
  return { entry, result: { ok, errors, warnings } };
}

/** 校验并规范化完整连载剧情账本。 */
export function validateStoryLedger(
  raw: unknown,
  bible?: StoryBible | null,
): { ledger?: StoryLedger; result: StoryValidationResult } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(raw)) {
    return { result: { ok: false, errors: ['Story Ledger 顶层必须是 JSON 对象'], warnings } };
  }
  if (raw.schema !== undefined && raw.schema !== 1) {
    errors.push(`不支持的 Story Ledger schema 版本：${String(raw.schema)}`);
  }
  if (!Array.isArray(raw.episodes)) {
    return { result: { ok: false, errors: [...errors, 'episodes 必须是数组'], warnings } };
  }
  const episodes: StoryEpisodeEntry[] = [];
  const seen = new Set<number>();
  for (const [idx, item] of raw.episodes.entries()) {
    const { entry, result } = validateEpisodeEntry(item, bible);
    for (const e of result.errors) errors.push(`episodes[${idx}].${e}`);
    for (const w of result.warnings) warnings.push(`episodes[${idx}].${w}`);
    if (entry) {
      if (seen.has(entry.episode)) errors.push(`episodes 中存在重复集数：第 ${entry.episode} 集`);
      seen.add(entry.episode);
      episodes.push(entry);
    }
  }
  episodes.sort((a, b) => a.episode - b.episode);
  const ok = errors.length === 0;
  const ledger: StoryLedger | undefined = ok
    ? {
        schema: 1,
        ...(cleanStr(raw.series_id) ? { series_id: cleanStr(raw.series_id) } : {}),
        episodes,
        ...(cleanStr(raw.updated_at) ? { updated_at: cleanStr(raw.updated_at) } : {}),
      }
    : undefined;
  return { ledger, result: { ok, errors, warnings } };
}

/** 校验并规范化单集戏剧结构大纲/节拍表（outline.json）。 */
export function validateStoryOutline(
  raw: unknown,
  bible?: StoryBible | null,
): { outline?: StoryOutline; result: StoryValidationResult } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(raw)) {
    return { result: { ok: false, errors: ['Story Outline 顶层必须是 JSON 对象'], warnings } };
  }
  if (raw.schema !== undefined && raw.schema !== 1) {
    errors.push(`不支持的 Story Outline schema 版本：${String(raw.schema)}`);
  }
  const title = cleanStr(raw.title);
  if (!title) errors.push('title 不能为空');
  const logline = cleanStr(raw.logline);
  if (!logline) errors.push('logline（一句话梗概）不能为空');
  const inputModeRaw = cleanStr(raw.input_mode) ?? 'source';
  if (!ValidStoryInputModes.has(inputModeRaw as StoryInputMode)) {
    errors.push(`input_mode 无效：${inputModeRaw}（可选：source | idea）`);
  }
  let episode: number | undefined;
  if (raw.episode !== undefined && raw.episode !== null) {
    if (typeof raw.episode !== 'number' || !Number.isInteger(raw.episode) || raw.episode < 1) {
      errors.push('episode 必须是正整数');
    } else {
      episode = raw.episode;
    }
  }
  if (!Array.isArray(raw.beats) || raw.beats.length === 0) {
    errors.push('beats（戏剧节拍列表）必须是非空数组');
  }

  const charSet = new Set((bible?.characters ?? []).map((c) => c.id));
  const locSet = new Set((bible?.locations ?? []).map((l) => l.id));
  const propSet = new Set((bible?.props ?? []).map((p) => p.id));

  const beats: StoryBeat[] = [];
  const beatIds = new Set<string>();
  for (const [idx, item] of (Array.isArray(raw.beats) ? raw.beats : []).entries()) {
    const p = `beats[${idx}]`;
    if (!isRecord(item)) {
      errors.push(`${p} 必须是对象`);
      continue;
    }
    const id = parseSlugField(item.id ?? `beat-${String(idx + 1).padStart(2, '0')}`, `${p}.id`, errors);
    if (id && beatIds.has(id)) errors.push(`节拍 id 重复：${id}`);
    if (id) beatIds.add(id);
    const actRaw = cleanStr(item.act);
    if (!actRaw || !ValidBeatActs.has(actRaw as StoryBeatAct)) {
      errors.push(
        `${p}.act 无效：${String(item.act)}（可选：hook | setup | conflict | turn | climax | aftermath | cliffhanger）`,
      );
    }
    const bTitle = cleanStr(item.title);
    if (!bTitle) errors.push(`${p}.title 不能为空`);
    const summary = cleanStr(item.summary);
    if (!summary) errors.push(`${p}.summary 不能为空`);
    const locId = cleanStr(item.location_id);
    if (locId && locSet.size > 0 && !locSet.has(locId)) {
      warnings.push(`${p}.location_id「${locId}」未在 Story Bible 场景表中登记`);
    }
    const charIds = cleanStrList(item.character_ids, `${p}.character_ids`, errors);
    if (charIds && charSet.size > 0) {
      for (const cid of charIds) if (!charSet.has(cid)) warnings.push(`${p}.character_ids 包含未登记角色：${cid}`);
    }
    const propIds = cleanStrList(item.prop_ids, `${p}.prop_ids`, errors);
    if (propIds && propSet.size > 0) {
      for (const pid of propIds) if (!propSet.has(pid)) warnings.push(`${p}.prop_ids 包含未登记道具：${pid}`);
    }
    let intensity: number | undefined;
    if (item.intensity !== undefined && item.intensity !== null) {
      if (
        typeof item.intensity !== 'number' ||
        !Number.isFinite(item.intensity) ||
        item.intensity < 1 ||
        item.intensity > 10
      ) {
        errors.push(`${p}.intensity 必须是 1 到 10 之间的数字`);
      } else {
        intensity = item.intensity;
      }
    }
    let estimatedSeconds: number | undefined;
    if (item.estimated_seconds !== undefined && item.estimated_seconds !== null) {
      if (
        typeof item.estimated_seconds !== 'number' ||
        !Number.isFinite(item.estimated_seconds) ||
        item.estimated_seconds <= 0
      ) {
        errors.push(`${p}.estimated_seconds 必须是正数`);
      } else {
        estimatedSeconds = item.estimated_seconds;
      }
    }
    beats.push({
      id,
      act: (actRaw ?? 'setup') as StoryBeatAct,
      title: bTitle ?? '',
      summary: summary ?? '',
      ...(locId ? { location_id: locId } : {}),
      ...(charIds ? { character_ids: charIds } : {}),
      ...(propIds ? { prop_ids: propIds } : {}),
      ...(cleanStr(item.emotion) ? { emotion: cleanStr(item.emotion) } : {}),
      ...(intensity !== undefined ? { intensity } : {}),
      ...(item.silence_beat === true ? { silence_beat: true } : {}),
      ...(cleanStr(item.camera_plan) ? { camera_plan: cleanStr(item.camera_plan) } : {}),
      ...(cleanStr(item.audio_notes) ? { audio_notes: cleanStr(item.audio_notes) } : {}),
      ...(estimatedSeconds !== undefined ? { estimated_seconds: estimatedSeconds } : {}),
    });
  }

  const ok = errors.length === 0;
  const outline: StoryOutline | undefined = ok
    ? {
        schema: 1,
        title: title!,
        ...(episode !== undefined ? { episode } : {}),
        input_mode: inputModeRaw as StoryInputMode,
        logline: logline!,
        ...(cleanStr(raw.recap_opening) ? { recap_opening: cleanStr(raw.recap_opening) } : {}),
        ...(cleanStr(raw.cliffhanger_ending) ? { cliffhanger_ending: cleanStr(raw.cliffhanger_ending) } : {}),
        beats,
        ...(cleanStr(raw.updated_at) ? { updated_at: cleanStr(raw.updated_at) } : {}),
      }
    : undefined;
  return { outline, result: { ok, errors, warnings } };
}
