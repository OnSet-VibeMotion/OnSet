/**
 * 产品发布与品牌宣传片（Launch Film / Product Hypercut）赛道核心数据结构与路径常量。
 *
 * 支持 15–30 秒横屏（16:9）或竖屏（9:16）、中文或英文产品发布宣传片；
 * 支持纯音乐+音效无旁白（music_sfx）与精炼短口播（voiceover）两种声音形态。
 */

/** 产品发布流程 ID（写入 onset.flow.json 的 production.id）。 */
export const LaunchFlow = 'launch';

/** 产品发布模式标记文件（项目根目录，由 onset init --delivery launch 自动写入）。 */
export const LaunchConfigFile = 'launch.yaml';

/** 项目内产品发布产物目录。 */
export const LaunchDir = 'production/launch';

/** 第一阶段品牌事实核查与素材审计产物。 */
export const LaunchBriefFile = 'production/launch/launch-brief.json';

/** 五幕快切分镜表 JSON 与人类可读 Markdown。 */
export const LaunchStoryboardFile = 'production/launch/storyboard.json';
export const LaunchStoryboardMdFile = 'production/launch/storyboard.md';

/** 一镜到底单舞台节拍表（One-Take Beat Sheet）JSON 与人类可读 Markdown。 */
export const LaunchOneTakeBeatSheetFile = 'production/launch/onetake-beats.json';
export const LaunchOneTakeBeatSheetMdFile = 'production/launch/onetake-beats.md';

/** 由分镜表换算出的帧精确镜头时长与音效时间表。 */
export const LaunchCuesFile = 'production/launch/cues.json';

/** 产品发布片推荐总时长上下限（秒）。 */
export const LaunchMinDurationSeconds = 15;
export const LaunchMaxDurationSeconds = 30;

/** 快切单镜推荐节奏区间（秒）。 */
export const LaunchRecommendedShotMinSeconds = 1.5;
export const LaunchRecommendedShotMaxSeconds = 3.5;

/** 实体 slug 校验规则（素材 ID、卖点 ID）。 */
export const LaunchIdPattern = /^[a-z][a-z0-9-]{0,39}$/;

/** 镜头 ID 安全目录名规则。 */
export const LaunchSceneIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** 严格十六进制颜色（#RGB / #RRGGBB / #RRGGBBAA）。 */
export const LaunchHexColorPattern = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export type LaunchProductionMode = 'hypercut' | 'one_take';
export type LaunchAudioMode = 'music_sfx' | 'voiceover';
export type LaunchLanguage = 'zh' | 'en';
export type LaunchAspectRatio = '16:9' | '9:16';
export type LaunchAct = 'hook' | 'contrast' | 'reveal' | 'proof' | 'cta';
export type LaunchAssetKind = 'logo' | 'screenshot' | 'ui_capture' | 'product_photo' | 'icon' | 'font' | 'other';
export type LaunchAssetSource = 'user_upload' | 'brand_kit' | 'official_site' | 'captured';
export type LaunchSfxKind = 'whoosh' | 'click' | 'impact' | 'riser' | 'chime' | 'type' | 'custom';

export const LaunchActOrder: readonly LaunchAct[] = ['hook', 'contrast', 'reveal', 'proof', 'cta'];

export const ValidLaunchProductionModes = new Set<LaunchProductionMode>(['hypercut', 'one_take']);
export const ValidLaunchAudioModes = new Set<LaunchAudioMode>(['music_sfx', 'voiceover']);
export const ValidLaunchLanguages = new Set<LaunchLanguage>(['zh', 'en']);
export const ValidLaunchAspectRatios = new Set<LaunchAspectRatio>(['16:9', '9:16']);
export const ValidLaunchActs = new Set<LaunchAct>(LaunchActOrder);
export const ValidLaunchAssetKinds = new Set<LaunchAssetKind>([
  'logo',
  'screenshot',
  'ui_capture',
  'product_photo',
  'icon',
  'font',
  'other',
]);
export const ValidLaunchAssetSources = new Set<LaunchAssetSource>([
  'user_upload',
  'brand_kit',
  'official_site',
  'captured',
]);
export const ValidLaunchSfxKinds = new Set<LaunchSfxKind>([
  'whoosh',
  'click',
  'impact',
  'riser',
  'chime',
  'type',
  'custom',
]);

/** 项目根 launch.yaml 的默认初始内容（默认 24 秒纯音乐+音效快切，中文；可按需切换为短口播或英文）。 */
export const DefaultLaunchConfig = [
  'schema: 1',
  'audio_mode: music_sfx',
  'language: zh',
  'duration_seconds: 24',
  '',
].join('\n');

/** launch.yaml 解析后的项目配置。 */
export interface LaunchConfig {
  schema: 1;
  production_mode?: LaunchProductionMode;
  audio_mode: LaunchAudioMode;
  language: LaunchLanguage;
  duration_seconds: number;
  brand_kit_id?: string;
  source_url?: string;
}

/** 经核实的品牌色板（全部使用十六进制色值）。 */
export interface LaunchPalette {
  bg: string;
  surface?: string;
  text: string;
  muted?: string;
  accent: string;
  accent_2?: string;
}

/** 离线可用的字体层级定义（禁止远程字体 URL）。 */
export interface LaunchTypography {
  display_font: string;
  body_font: string;
  mono_font?: string;
}

/** 经核实的真实品牌或产品素材（官方 Logo、真实 UI 截图/录屏、产品图等）。 */
export interface LaunchVerifiedAsset {
  id: string;
  kind: LaunchAssetKind;
  path: string;
  source: LaunchAssetSource;
  label: string;
  verified: boolean;
  sha256?: string;
}

/** 经核实的产品主张或真实数据点（必须附可追溯来源，禁止杜撰）。 */
export interface LaunchVerifiedClaim {
  id: string;
  text: string;
  source: string;
  verified: boolean;
}

/** 片尾行动号召（Brand Lockup & CTA）。 */
export interface LaunchCTA {
  headline: string;
  url?: string;
  action_label?: string;
}

/** 结构化品牌与产品事实简报（production/launch/launch-brief.json，schema: 1）。 */
export interface LaunchBrief {
  schema: 1;
  product_name: string;
  tagline: string;
  target_audience: string;
  duration_seconds: number;
  aspect_ratio: LaunchAspectRatio;
  language: LaunchLanguage;
  audio_mode: LaunchAudioMode;
  production_mode?: LaunchProductionMode;
  source_url?: string;
  brand_kit_id?: string;
  palette: LaunchPalette;
  typography: LaunchTypography;
  assets: LaunchVerifiedAsset[];
  value_props: LaunchVerifiedClaim[];
  cta: LaunchCTA;
  brand_rules?: string[];
  updated_at?: string;
}

/** 镜头内单条音效/转场提示锚点。 */
export interface LaunchSfxCue {
  at_seconds: number;
  cue: string;
  kind?: LaunchSfxKind;
}

/** 五幕快切分镜表中的单个镜头。 */
export interface LaunchShot {
  id: string;
  act: LaunchAct;
  duration_seconds: number;
  headline: string;
  visual_direction: string;
  ui_demo?: string;
  asset_ids?: string[];
  voiceover?: string;
  sfx_cues?: LaunchSfxCue[];
  transition_in?: string;
  transition_out?: string;
  motion_effects?: string[];
}

/** 五幕快切分镜表（production/launch/storyboard.json，schema: 1）。 */
export interface LaunchStoryboard {
  schema: 1;
  production_mode?: LaunchProductionMode;
  title: string;
  audio_mode: LaunchAudioMode;
  language: LaunchLanguage;
  total_duration_seconds: number;
  shots: LaunchShot[];
  updated_at?: string;
}

/** 帧精确换算后的单镜区间记录。 */
export interface LaunchSceneCue {
  id: string;
  act: LaunchAct;
  start_frame: number;
  end_frame_exclusive: number;
  frames: number;
  duration_seconds: number;
  sfx_cues: Array<{
    global_frame: number;
    local_frame: number;
    cue: string;
    kind: LaunchSfxKind;
  }>;
}

/** production/launch/cues.json 结构。 */
export interface LaunchCuesSummary {
  schema: 1;
  fps: number;
  audio_mode: LaunchAudioMode;
  total_frames: number;
  total_duration_seconds: number;
  storyboard_sha256: string;
  scenes: LaunchSceneCue[];
}

/** 统一校验结果。 */
export interface LaunchValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

/** 一镜到底视觉概念三选一中的单条概念。 */
export interface OneTakeConceptOption {
  id: string;
  one_liner: string;
  visual_hook?: string;
}

/** 一镜到底单拍相机聚焦目标。 */
export interface OneTakeCameraTarget {
  x?: number;
  y?: number;
  zoom?: number;
  rotate_deg?: number;
  focus_selector?: string;
}

/** 一镜到底连续舞台中的单个节拍。 */
export interface OneTakeBeat {
  id: string;
  act: LaunchAct;
  duration_seconds: number;
  hold_ms: number;
  headline: string;
  visual_direction: string;
  carry_anchor?: string;
  carry_to_anchor?: string;
  camera?: OneTakeCameraTarget;
  ui_components?: string[];
  asset_ids?: string[];
  sfx_cues?: LaunchSfxCue[];
  recoil_at_seconds?: number[];
}

/** 一镜到底单舞台节拍表（production/launch/onetake-beats.json，schema: 1）。 */
export interface LaunchOneTakeBeatSheet {
  schema: 1;
  mode: 'one_take';
  title: string;
  audio_mode: LaunchAudioMode;
  language: LaunchLanguage;
  total_duration_seconds: number;
  concepts: OneTakeConceptOption[];
  selected_concept_id: string;
  beats: OneTakeBeat[];
  updated_at?: string;
}

/** 一镜到底节拍表量化校验指标。 */
export interface OneTakeValidationMetrics {
  duration_cv: number;
  total_duration_seconds: number;
  beat_count: number;
  rest_beat_count: number;
  total_hold_ms: number;
  boundary_count: number;
  carried_boundaries: number;
}
