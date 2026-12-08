/**
 * 讲故事（Story）创作赛道核心数据结构与路径常量（支持单集 single 与连载 series）。
 *
 * 视觉风格偏好（world.visual_style）完全解耦开放：可绑定任意内置或外部 film-style 插件
 * （如 papercraft / pixelcore / shader3d / huashu / anidoodle / 体素剧场 / 绘本等），不硬编码风格列表。
 */

/** 讲故事流程 ID（写入 onset.flow.json 的 production.id）。 */
export const StoryFlow = 'story';

/** 讲故事模式标记文件（项目根目录，由 onset init --delivery story 自动写入）。 */
export const StoryConfigFile = 'story.yaml';

/** 项目内讲故事产物目录。 */
export const StoryDir = 'production/story';

/** 项目级故事设定集文件（单集为事实源；连载为专栏 story-bible.json 的本地同步副本）。 */
export const StoryBibleFile = 'production/story/story-bible.json';

/** 项目级戏剧结构大纲/节拍表 JSON 与人类可读 Markdown。 */
export const StoryOutlineFile = 'production/story/outline.json';
export const StoryOutlineMdFile = 'production/story/outline.md';

/** 项目级剧情账本本地快照/回退路径（连载模式下以专栏根目录 story-ledger.json 为主）。 */
export const ProjectStoryLedgerFile = 'production/story/story-ledger.json';

/** 专栏目录下的共享故事设定集与连载剧情账本文件名。 */
export const SeriesStoryBibleFile = 'story-bible.json';
export const SeriesStoryLedgerFile = 'story-ledger.json';

/** 讲故事实体 ID（角色、场景、道具、伏笔）统一 slug 规则。 */
export const StoryIdPattern = /^[a-z][a-z0-9-]{0,39}$/;

export type StoryMode = 'single' | 'series';
export type StoryInputMode = 'source' | 'idea';
export type StoryCharacterRole = 'protagonist' | 'supporting' | 'antagonist' | 'narrator' | 'cameo';
export type StoryBeatAct = 'hook' | 'setup' | 'conflict' | 'turn' | 'climax' | 'aftermath' | 'cliffhanger';

export const ValidStoryModes = new Set<StoryMode>(['single', 'series']);
export const ValidStoryInputModes = new Set<StoryInputMode>(['source', 'idea']);
export const ValidCharacterRoles = new Set<StoryCharacterRole>([
  'protagonist',
  'supporting',
  'antagonist',
  'narrator',
  'cameo',
]);
export const ValidBeatActs = new Set<StoryBeatAct>([
  'hook',
  'setup',
  'conflict',
  'turn',
  'climax',
  'aftermath',
  'cliffhanger',
]);

/** 项目根 story.yaml 的默认初始内容（单集 + 现成故事默认；可通过 story_init 或 --series 切换为连载/灵感扩写）。 */
export const DefaultStoryConfig = [
  'schema: 1',
  'mode: single',
  'input_mode: source',
  'recap_opening: false',
  'cliffhanger_ending: false',
  '',
].join('\n');

/** story.yaml 解析后的项目配置。 */
export interface StoryConfig {
  schema: 1;
  mode: StoryMode;
  input_mode: StoryInputMode;
  series_id?: string;
  episode?: number;
  recap_opening: boolean;
  cliffhanger_ending: boolean;
}

/** 色彩与光影氛围配置（不锁定特定渲染引擎，2D/3D/体素/手绘通用）。 */
export interface StoryColorMood {
  palette?: string[];
  lighting?: string;
  atmosphere?: string;
}

/** 世界观与视觉基调。 */
export interface StoryWorld {
  era?: string;
  genre?: string;
  tone?: string;
  /** 视觉风格偏好（任意已注册 film-style 标识或自由描述，不硬编码列表）。 */
  visual_style?: string;
  default_canvas?: string;
  color_mood?: StoryColorMood;
  rules?: string[];
}

/** 可选体素/块面皮肤外观提示（体素/像素/3D/2D 风格可按需读取，非体素风格可忽略）。 */
export interface StoryVoxelSkin {
  head?: string;
  torso?: string;
  outfit?: string;
  accessories?: string[];
  palette?: string[];
}

/** 故事角色设定条目。 */
export interface StoryCharacter {
  id: string;
  name: string;
  role: StoryCharacterRole;
  summary?: string;
  appearance?: string;
  costume?: string;
  signature_colors?: string[];
  expressions?: string[];
  voxel_skin?: StoryVoxelSkin;
  /** 绑定 voice 音色名或音色 ID。 */
  voice?: string;
  /** 绑定 cast 角色包 ID（用于多角色对白分轨）。 */
  cast_id?: string;
}

/** 常驻场景设定条目。 */
export interface StoryLocation {
  id: string;
  name: string;
  description?: string;
  time_of_day?: string;
  weather?: string;
  lighting_temp?: string;
  /** 环境底噪提示（如雨声、篝火、深夜街市、山谷风声）。 */
  ambience?: string;
  /** 可选关联 Shared Stage 共享舞台 ID（对应 production/stages/<stage_id>）。 */
  stage_id?: string;
}

/** 关键道具设定条目（确保跨镜与跨集外观与剧情作用一致）。 */
export interface StoryProp {
  id: string;
  name: string;
  visual_traits: string;
  story_role?: string;
  owner_character_id?: string;
}

/** 统一故事设定集（Story Bible，schema: 1）。 */
export interface StoryBible {
  schema: 1;
  title: string;
  mode: StoryMode;
  premise?: string;
  world: StoryWorld;
  characters: StoryCharacter[];
  locations: StoryLocation[];
  props: StoryProp[];
  updated_at?: string;
}

/** 单集中的角色状态变化记录。 */
export interface StoryCharacterState {
  character_id: string;
  location_id?: string;
  status?: string;
  relationships?: string;
  props_held?: string[];
}

/** 连载中埋下的伏笔。 */
export interface StoryForeshadowing {
  id: string;
  summary: string;
  clue?: string;
}

/** 连载中已回收的伏笔记录。 */
export interface StoryForeshadowingResolution {
  id: string;
  resolution: string;
}

/** 连载剧情账本中的单集记忆条目。 */
export interface StoryEpisodeEntry {
  episode: number;
  title: string;
  project_dir?: string;
  recap: string;
  character_states?: StoryCharacterState[];
  foreshadowing_planted?: StoryForeshadowing[];
  foreshadowing_resolved?: StoryForeshadowingResolution[];
  cliffhanger?: string;
  recorded_at: string;
}

/** 连载剧情账本（story-ledger.json，schema: 1）。 */
export interface StoryLedger {
  schema: 1;
  series_id?: string;
  episodes: StoryEpisodeEntry[];
  updated_at?: string;
}

/** 面向第 N 集计算出的跨集连续性摘要。 */
export interface StoryContinuity {
  prior_episodes: StoryEpisodeEntry[];
  current_character_states: Record<string, StoryCharacterState & { updated_in_episode: number }>;
  open_foreshadowing: Array<StoryForeshadowing & { planted_in_episode: number }>;
  resolved_foreshadowing: Array<
    StoryForeshadowingResolution & { planted_in_episode?: number; resolved_in_episode: number; summary?: string }
  >;
  previous_cliffhanger?: { episode: number; title: string; text: string };
}

/** 戏剧结构大纲的单个节拍。 */
export interface StoryBeat {
  id: string;
  act: StoryBeatAct;
  title: string;
  summary: string;
  location_id?: string;
  character_ids?: string[];
  prop_ids?: string[];
  emotion?: string;
  intensity?: number;
  silence_beat?: boolean;
  camera_plan?: string;
  audio_notes?: string;
  estimated_seconds?: number;
}

/** 单集故事戏剧大纲与节拍表（production/story/outline.json，schema: 1）。 */
export interface StoryOutline {
  schema: 1;
  title: string;
  episode?: number;
  input_mode: StoryInputMode;
  logline: string;
  recap_opening?: string;
  cliffhanger_ending?: string;
  beats: StoryBeat[];
  updated_at?: string;
}

/** 统一校验结果。 */
export interface StoryValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}
