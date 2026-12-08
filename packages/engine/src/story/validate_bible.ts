/**
 * StoryConfig 与 StoryBible 的严格校验与规范化。
 */
import { goTrimSpace } from '../gofmt';
import {
  type StoryBible,
  type StoryCharacter,
  type StoryCharacterRole,
  type StoryColorMood,
  type StoryConfig,
  StoryIdPattern,
  type StoryInputMode,
  type StoryLocation,
  type StoryMode,
  type StoryProp,
  type StoryValidationResult,
  type StoryVoxelSkin,
  type StoryWorld,
  ValidCharacterRoles,
  ValidStoryInputModes,
  ValidStoryModes,
} from './types';

export function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function cleanStr(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = goTrimSpace(v);
  return s === '' ? undefined : s;
}

export function cleanStrList(v: unknown, label: string, errors: string[]): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) {
    errors.push(`${label} 必须是字符串数组`);
    return undefined;
  }
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== 'string') {
      errors.push(`${label} 的每一项必须是字符串`);
      return undefined;
    }
    const clean = goTrimSpace(item);
    if (clean !== '') out.push(clean);
  }
  return out.length > 0 ? out : undefined;
}

/** 校验故事实体 ID（角色、场景、道具、伏笔）。 */
export function validateStorySlug(id: string, label: string): string {
  const clean = goTrimSpace(id);
  if (!StoryIdPattern.test(clean)) {
    throw new Error(`${label}须以小写字母开头，只含小写字母、数字与短横线，最长 40 位：${id}`);
  }
  return clean;
}

export function parseSlugField(raw: unknown, label: string, errors: string[]): string {
  if (typeof raw !== 'string' || goTrimSpace(raw) === '') {
    errors.push(`${label}不能为空`);
    return '';
  }
  const clean = goTrimSpace(raw);
  if (!StoryIdPattern.test(clean)) {
    errors.push(`${label}「${clean}」格式无效：须以小写字母开头，只含小写字母、数字与短横线`);
  }
  return clean;
}

function parseColorMood(raw: unknown, errors: string[]): StoryColorMood | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) {
    errors.push('world.color_mood 必须是对象');
    return undefined;
  }
  const palette = cleanStrList(raw.palette, 'world.color_mood.palette', errors);
  const lighting = cleanStr(raw.lighting);
  const atmosphere = cleanStr(raw.atmosphere);
  if (!palette && !lighting && !atmosphere) return undefined;
  return {
    ...(palette ? { palette } : {}),
    ...(lighting ? { lighting } : {}),
    ...(atmosphere ? { atmosphere } : {}),
  };
}

function parseVoxelSkin(raw: unknown, pathLabel: string, errors: string[]): StoryVoxelSkin | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) {
    errors.push(`${pathLabel} 必须是对象`);
    return undefined;
  }
  const head = cleanStr(raw.head);
  const torso = cleanStr(raw.torso);
  const outfit = cleanStr(raw.outfit);
  const accessories = cleanStrList(raw.accessories, `${pathLabel}.accessories`, errors);
  const palette = cleanStrList(raw.palette, `${pathLabel}.palette`, errors);
  if (!head && !torso && !outfit && !accessories && !palette) return undefined;
  return {
    ...(head ? { head } : {}),
    ...(torso ? { torso } : {}),
    ...(outfit ? { outfit } : {}),
    ...(accessories ? { accessories } : {}),
    ...(palette ? { palette } : {}),
  };
}

/** 校验并规范化 story.yaml 配置。 */
export function parseStoryConfig(raw: unknown): StoryConfig {
  if (!isRecord(raw)) throw new Error('story.yaml 格式无效：顶层必须是映射对象');
  if (raw.schema !== undefined && raw.schema !== 1) {
    throw new Error(`不支持的 story.yaml 版本：${String(raw.schema)}`);
  }
  const rawMode = cleanStr(raw.mode) ?? 'single';
  if (!ValidStoryModes.has(rawMode as StoryMode)) {
    throw new Error(`story.yaml 的 mode 无效：${rawMode}（可选：single | series）`);
  }
  const rawInputMode = cleanStr(raw.input_mode) ?? 'source';
  if (!ValidStoryInputModes.has(rawInputMode as StoryInputMode)) {
    throw new Error(`story.yaml 的 input_mode 无效：${rawInputMode}（可选：source | idea）`);
  }
  let episode: number | undefined;
  if (raw.episode !== undefined && raw.episode !== null && raw.episode !== '') {
    if (typeof raw.episode !== 'number' || !Number.isInteger(raw.episode) || raw.episode < 1) {
      throw new Error('story.yaml 的 episode 必须是正整数');
    }
    episode = raw.episode;
  }
  const seriesId = cleanStr(raw.series_id);
  if (seriesId !== undefined && !StoryIdPattern.test(seriesId)) {
    throw new Error(`story.yaml 的 series_id 格式无效：${seriesId}`);
  }
  return {
    schema: 1,
    mode: rawMode as StoryMode,
    input_mode: rawInputMode as StoryInputMode,
    ...(seriesId ? { series_id: seriesId } : {}),
    ...(episode !== undefined ? { episode } : {}),
    recap_opening: raw.recap_opening === true,
    cliffhanger_ending: raw.cliffhanger_ending === true,
  };
}

/** 校验并规范化 Story Bible（世界观、角色表、常驻场景表、关键道具表）。 */
export function validateStoryBible(raw: unknown): { bible?: StoryBible; result: StoryValidationResult } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(raw)) {
    return { result: { ok: false, errors: ['Story Bible 顶层必须是 JSON 对象'], warnings } };
  }
  if (raw.schema !== undefined && raw.schema !== 1) {
    errors.push(`不支持的 Story Bible schema 版本：${String(raw.schema)}（当前仅支持 1）`);
  }
  const title = cleanStr(raw.title);
  if (!title) errors.push('title（故事/系列标题）不能为空');

  const rawMode = cleanStr(raw.mode) ?? 'single';
  if (!ValidStoryModes.has(rawMode as StoryMode)) {
    errors.push(`mode 无效：${rawMode}（可选：single | series）`);
  }

  const worldObj = isRecord(raw.world) ? raw.world : raw.world === undefined ? {} : null;
  if (!worldObj) errors.push('world 必须是对象');
  const colorMood = worldObj ? parseColorMood(worldObj.color_mood, errors) : undefined;
  const rules = worldObj ? cleanStrList(worldObj.rules, 'world.rules', errors) : undefined;
  const world: StoryWorld = worldObj
    ? {
        ...(cleanStr(worldObj.era) ? { era: cleanStr(worldObj.era) } : {}),
        ...(cleanStr(worldObj.genre) ? { genre: cleanStr(worldObj.genre) } : {}),
        ...(cleanStr(worldObj.tone) ? { tone: cleanStr(worldObj.tone) } : {}),
        ...(cleanStr(worldObj.visual_style) ? { visual_style: cleanStr(worldObj.visual_style) } : {}),
        ...(cleanStr(worldObj.default_canvas) ? { default_canvas: cleanStr(worldObj.default_canvas) } : {}),
        ...(colorMood ? { color_mood: colorMood } : {}),
        ...(rules ? { rules } : {}),
      }
    : {};

  const characters: StoryCharacter[] = [];
  const charIds = new Set<string>();
  if (raw.characters !== undefined && !Array.isArray(raw.characters)) {
    errors.push('characters 必须是数组');
  } else {
    for (const [idx, item] of (Array.isArray(raw.characters) ? raw.characters : []).entries()) {
      const p = `characters[${idx}]`;
      if (!isRecord(item)) {
        errors.push(`${p} 必须是对象`);
        continue;
      }
      const id = parseSlugField(item.id, `${p}.id`, errors);
      if (id && charIds.has(id)) errors.push(`角色 id 重复：${id}`);
      if (id) charIds.add(id);
      const name = cleanStr(item.name);
      if (!name) errors.push(`${p}.name 不能为空`);
      const roleRaw = cleanStr(item.role) ?? 'supporting';
      if (!ValidCharacterRoles.has(roleRaw as StoryCharacterRole)) {
        errors.push(`${p}.role 无效：${roleRaw}（可选：protagonist | supporting | antagonist | narrator | cameo）`);
      }
      const sigColors = cleanStrList(item.signature_colors, `${p}.signature_colors`, errors);
      const exprs = cleanStrList(item.expressions, `${p}.expressions`, errors);
      const voxelSkin = parseVoxelSkin(item.voxel_skin, `${p}.voxel_skin`, errors);
      const voice = cleanStr(item.voice);
      const castId = cleanStr(item.cast_id);
      if (castId && !StoryIdPattern.test(castId)) {
        errors.push(`${p}.cast_id 格式无效：${castId}`);
      }
      characters.push({
        id,
        name: name ?? '',
        role: roleRaw as StoryCharacterRole,
        ...(cleanStr(item.summary) ? { summary: cleanStr(item.summary) } : {}),
        ...(cleanStr(item.appearance) ? { appearance: cleanStr(item.appearance) } : {}),
        ...(cleanStr(item.costume) ? { costume: cleanStr(item.costume) } : {}),
        ...(sigColors ? { signature_colors: sigColors } : {}),
        ...(exprs ? { expressions: exprs } : {}),
        ...(voxelSkin ? { voxel_skin: voxelSkin } : {}),
        ...(voice ? { voice } : {}),
        ...(castId ? { cast_id: castId } : {}),
      });
    }
  }
  if (characters.length === 0) warnings.push('characters 为空：建议至少登记 1 位主角或旁白以锁定外观与音色');

  const locations: StoryLocation[] = [];
  const locIds = new Set<string>();
  if (raw.locations !== undefined && !Array.isArray(raw.locations)) {
    errors.push('locations 必须是数组');
  } else {
    for (const [idx, item] of (Array.isArray(raw.locations) ? raw.locations : []).entries()) {
      const p = `locations[${idx}]`;
      if (!isRecord(item)) {
        errors.push(`${p} 必须是对象`);
        continue;
      }
      const id = parseSlugField(item.id, `${p}.id`, errors);
      if (id && locIds.has(id)) errors.push(`场景 id 重复：${id}`);
      if (id) locIds.add(id);
      const name = cleanStr(item.name);
      if (!name) errors.push(`${p}.name 不能为空`);
      const stageId = cleanStr(item.stage_id);
      if (stageId && !StoryIdPattern.test(stageId)) {
        errors.push(`${p}.stage_id 格式无效：${stageId}`);
      }
      locations.push({
        id,
        name: name ?? '',
        ...(cleanStr(item.description) ? { description: cleanStr(item.description) } : {}),
        ...(cleanStr(item.time_of_day) ? { time_of_day: cleanStr(item.time_of_day) } : {}),
        ...(cleanStr(item.weather) ? { weather: cleanStr(item.weather) } : {}),
        ...(cleanStr(item.lighting_temp) ? { lighting_temp: cleanStr(item.lighting_temp) } : {}),
        ...(cleanStr(item.ambience) ? { ambience: cleanStr(item.ambience) } : {}),
        ...(stageId ? { stage_id: stageId } : {}),
      });
    }
  }
  if (locations.length === 0) warnings.push('locations 为空：建议登记常驻场景及其光影/底噪以保证镜头连戏');

  const props: StoryProp[] = [];
  const propIds = new Set<string>();
  if (raw.props !== undefined && !Array.isArray(raw.props)) {
    errors.push('props 必须是数组');
  } else {
    for (const [idx, item] of (Array.isArray(raw.props) ? raw.props : []).entries()) {
      const p = `props[${idx}]`;
      if (!isRecord(item)) {
        errors.push(`${p} 必须是对象`);
        continue;
      }
      const id = parseSlugField(item.id, `${p}.id`, errors);
      if (id && propIds.has(id)) errors.push(`道具 id 重复：${id}`);
      if (id) propIds.add(id);
      const name = cleanStr(item.name);
      if (!name) errors.push(`${p}.name 不能为空`);
      const visualTraits = cleanStr(item.visual_traits);
      if (!visualTraits) errors.push(`${p}.visual_traits（道具视觉特征）不能为空`);
      const ownerId = cleanStr(item.owner_character_id);
      if (ownerId && charIds.size > 0 && !charIds.has(ownerId)) {
        errors.push(`${p}.owner_character_id 引用了未登记的角色：${ownerId}`);
      }
      props.push({
        id,
        name: name ?? '',
        visual_traits: visualTraits ?? '',
        ...(cleanStr(item.story_role) ? { story_role: cleanStr(item.story_role) } : {}),
        ...(ownerId ? { owner_character_id: ownerId } : {}),
      });
    }
  }

  const ok = errors.length === 0;
  const bible: StoryBible | undefined = ok
    ? {
        schema: 1,
        title: title!,
        mode: rawMode as StoryMode,
        ...(cleanStr(raw.premise) ? { premise: cleanStr(raw.premise) } : {}),
        world,
        characters,
        locations,
        props,
        ...(cleanStr(raw.updated_at) ? { updated_at: cleanStr(raw.updated_at) } : {}),
      }
    : undefined;
  return { bible, result: { ok, errors, warnings } };
}
