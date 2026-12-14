/**
 * @onset/engine/shotdesign — Unified Visual Shot Design Contract shared across
 * Engine, CLI (`onset shot`), Studio HTTP API, Renderer/Director prompts, and Desktop Storyboard UI.
 */
import type { BilingualText, DisneyPrincipleId, ShotAspectRatio } from '../shotpatterns';

export const SHOT_SUBJECTS = [
  'hero-callout',
  'split-compare',
  'process-flow',
  'data-chart',
  'ui-focus',
  'scene-3d',
  'layered-25d',
  'typography-card',
] as const;
export type ShotSubject = (typeof SHOT_SUBJECTS)[number];

export const CAMERA_MOVES = [
  'static',
  'push-in',
  'pull-out',
  'focus-zoom',
  'orbit',
  'pan-slide',
  'dolly-zoom',
] as const;
export type CameraMove = (typeof CAMERA_MOVES)[number];

export const PACING_MOODS = ['crisp-explainer', 'hypercut', 'cinematic-breath', 'playful-spring'] as const;
export type PacingMood = (typeof PACING_MOODS)[number];

export const TEXT_DENSITIES = ['none', 'minimal', 'balanced'] as const;
export type TextDensity = (typeof TEXT_DENSITIES)[number];

export const TRANSITIONS_IN = ['auto', 'match-cut', 'smooth-evolve', 'hard-cut', 'wipe-pan', 'swirl-colorize'] as const;
export type TransitionIn = (typeof TRANSITIONS_IN)[number];

export const LAYOUT_BLOCK_ROLES = ['hero', 'title', 'bullets', 'callout', 'chart', 'arrow'] as const;
export type LayoutBlockRole = (typeof LAYOUT_BLOCK_ROLES)[number];

export const SHOWCASE_FX_IDS = [
  'fisheye-focus',
  'terminal-typer',
  'candlestick-chart',
  'globe-arcs-3d',
  'vinyl-player',
  'spotlight-reveal',
  'colorize-swirl',
  'dolly-zoom-3d',
  'photo-ticker-3d',
  'layered-25d',
] as const;
export type ShowcaseFxId = (typeof SHOWCASE_FX_IDS)[number];

/** Directory inside a frozen audition contestant workdir holding materialized assets/sketches. */
export const FrozenShotDesignRefsDir = '.onset-shot-refs';

/** Project-relative directory holding per-scene blockout sketch PNG files. */
export const ShotSketchesRelDir = 'production/shot-sketches';

/** Normalized 0..1 bounding rectangle on the scene canvas. */
export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One spatial layout block in normalized 0..1 coordinates (future-proofed for Blockout Canvas). */
export interface ShotLayoutBlock extends NormalizedBox {
  id: string;
  role: LayoutBlockRole;
  label?: string;
}

/** Structured per-scene Shot Design Contract stored in production/shot-designs.json. */
export interface ShotDesign {
  sceneId: string;
  patternId?: string;
  fxComponent?: ShowcaseFxId;
  subject?: ShotSubject;
  cameraMove?: CameraMove;
  pacingMood?: PacingMood;
  textDensity?: TextDensity;
  transitionIn?: TransitionIn;
  layoutBlocks?: ShotLayoutBlock[];
  focusStart?: NormalizedBox;
  focusEnd?: NormalizedBox;
  referenceAssets?: string[];
  /** Safe project-relative path under `production/shot-sketches/<safeSceneId>.png`. */
  sketchPath?: string;
  notes?: string;
  updatedAt?: string;
}

/** On-disk versioned container at `<projectDir>/production/shot-designs.json`. */
export interface ShotDesignsFile {
  schema: 1;
  scenes: Record<string, ShotDesign>;
}

/** Bilingual metadata for a single selectable enum option (UI + CLI + docs). */
export interface EnumOptionMeta<T extends string = string> {
  readonly id: T;
  readonly label: BilingualText;
  readonly description: BilingualText;
}

/** One offline Showcase FX / layered 2.5D entry available in the Shot Designer. */
export interface ShowcaseFxSpec {
  readonly id: ShowcaseFxId;
  readonly title: BilingualText;
  readonly summary: BilingualText;
  readonly intents: readonly string[];
  readonly defaultSubject: ShotSubject;
  readonly defaultCamera: CameraMove;
  readonly defaultMood: PacingMood;
  readonly defaultDensity: TextDensity;
  readonly defaultTransition: TransitionIn;
  readonly needsThree: boolean;
  /** Runtime ESM module path inside scene directory (undefined for pure CSS/SVG layered-25d). */
  readonly modulePath?: string;
  readonly exportName?: string;
  readonly supportedRatios: readonly ShotAspectRatio[];
}

/** Quantitative Disney 12 motion parameters compiled from pacingMood + cameraMove + pattern. */
export interface DisneyMotionMapping {
  pacingMood: PacingMood;
  cameraMove: CameraMove;
  anticipationMs: number;
  primaryEasing: string;
  staggerMs: number;
  overshoot: number;
  holdFloorMs: number;
  settleMs: number;
  cameraGuide: string;
  disneyPrinciples: DisneyPrincipleId[];
}

/** One ranked visual recommendation for a scene. */
export interface ShotRecommendation {
  id: string;
  kind: 'pattern' | 'fx';
  patternId?: string;
  fxComponent?: ShowcaseFxId;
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

/** One of 3 maximally distinct brainstorm directions for a scene. */
export interface ShotBrainstormOption {
  index: 1 | 2 | 3;
  label: BilingualText;
  angle: BilingualText;
  rationale: BilingualText;
  design: ShotDesign;
  asciiPreview: string;
  cliCommand: string;
}

/** Full recommendation + brainstorm response returned by engine & Studio API. */
export interface ShotRecommendResult {
  sceneId: string;
  ratio: ShotAspectRatio;
  narration: string;
  queryUsed: string;
  recommendations: ShotRecommendation[];
  brainstorm: ShotBrainstormOption[];
}
