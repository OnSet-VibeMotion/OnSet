/** Frontend types mirroring `@onset/engine/shotdesign` and Studio `/api/shot-design/*` APIs. */

export interface BilingualText {
  zh: string;
  en: string;
}

export type ShotSubject =
  | 'hero-callout'
  | 'split-compare'
  | 'process-flow'
  | 'data-chart'
  | 'ui-focus'
  | 'scene-3d'
  | 'layered-25d'
  | 'typography-card';

export type CameraMove = 'static' | 'push-in' | 'pull-out' | 'focus-zoom' | 'orbit' | 'pan-slide' | 'dolly-zoom';

export type PacingMood = 'crisp-explainer' | 'hypercut' | 'cinematic-breath' | 'playful-spring';
export type TextDensity = 'none' | 'minimal' | 'balanced';
export type TransitionIn = 'auto' | 'match-cut' | 'smooth-evolve' | 'hard-cut' | 'wipe-pan' | 'swirl-colorize';
export type LayoutBlockRole = 'hero' | 'title' | 'bullets' | 'callout' | 'chart' | 'arrow';
export type ShotAspectRatio = '16:9' | '9:16' | '1:1' | '3:4';

export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ShotLayoutBlock extends NormalizedBox {
  id: string;
  role: LayoutBlockRole;
  label?: string;
}

export interface ShotDesign {
  sceneId: string;
  patternId?: string;
  fxComponent?: string;
  subject?: ShotSubject;
  cameraMove?: CameraMove;
  pacingMood?: PacingMood;
  textDensity?: TextDensity;
  transitionIn?: TransitionIn;
  layoutBlocks?: ShotLayoutBlock[];
  focusStart?: NormalizedBox;
  focusEnd?: NormalizedBox;
  referenceAssets?: string[];
  sketchPath?: string;
  notes?: string;
  updatedAt?: string;
}

export interface EnumOptionMeta<T extends string = string> {
  id: T;
  label: BilingualText;
  description: BilingualText;
}

export interface CatalogPatternItem {
  id: string;
  title: BilingualText;
  category: string;
  summary: BilingualText;
  intents: string[];
  supportedRatios: ShotAspectRatio[];
  recommendedDurationSec: [number, number];
  renderTech: string;
  defaultSubject: ShotSubject;
}

export interface CatalogCategoryItem {
  id: string;
  title: BilingualText;
  description: BilingualText;
  count: number;
}

export interface CatalogFxItem {
  id: string;
  title: BilingualText;
  summary: BilingualText;
  intents: string[];
  defaultSubject: ShotSubject;
  defaultCamera: CameraMove;
  defaultMood: PacingMood;
  defaultDensity: TextDensity;
  defaultTransition: TransitionIn;
  needsThree: boolean;
}

export interface ShotDesignCatalogResponse {
  totalPatterns: number;
  totalFx: number;
  categories: CatalogCategoryItem[];
  patterns: CatalogPatternItem[];
  fx: CatalogFxItem[];
  enums: {
    subjects: EnumOptionMeta<ShotSubject>[];
    cameraMoves: EnumOptionMeta<CameraMove>[];
    pacingMoods: EnumOptionMeta<PacingMood>[];
    textDensities: EnumOptionMeta<TextDensity>[];
    transitionsIn: EnumOptionMeta<TransitionIn>[];
  };
}

export interface ShotRecommendationItem {
  id: string;
  kind: 'pattern' | 'fx';
  patternId?: string;
  fxComponent?: string;
  title: BilingualText;
  category: string;
  summary: BilingualText;
  score: number;
  matchedTerms: string[];
  rationale: BilingualText;
  suggestedDesign: ShotDesign;
  asciiPreview: string;
  cliCommand: string;
}

export interface ShotBrainstormOption {
  index: 1 | 2 | 3;
  label: BilingualText;
  angle: BilingualText;
  rationale: BilingualText;
  design: ShotDesign;
  asciiPreview: string;
  cliCommand: string;
}

export interface ShotPreviewVideoInfo {
  previewPath: string;
  url: string;
  width?: number;
  height?: number;
  durationSec?: number;
  elapsedMs?: number;
}

export interface ShotDesignRecommendResponse {
  sceneId: string;
  ratio: ShotAspectRatio;
  narration: string;
  queryUsed: string;
  recommendations: ShotRecommendationItem[];
  brainstorm: ShotBrainstormOption[];
  current: ShotDesign | null;
  sketchUrl?: string | null;
  hasHtml?: boolean;
  previewVideo?: ShotPreviewVideoInfo | null;
}

export interface ShotDesignSaveResponse {
  ok: boolean;
  design: ShotDesign;
  promptSection: string;
}

export interface ShotSketchUploadResponse {
  ok: boolean;
  sceneId: string;
  sketchPath: string;
  url: string;
  design: ShotDesign;
}

export interface ShotPreviewRenderResponse {
  ok: boolean;
  sceneId: string;
  previewPath: string;
  url: string;
  width: number;
  height: number;
  durationSec: number;
  elapsedMs: number;
  fps?: number;
  frames?: number;
  method?: string;
}
