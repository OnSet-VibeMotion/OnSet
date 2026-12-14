/**
 * @onset/engine/shotdesign — Unified Visual Shot Design Contract, narration-driven
 * recommender, 3-option brainstormer, Disney 12 motion mapper, 0-token wireframe
 * preview generator, and prompt compiler.
 */
export { formatShotDesignCliCommand, renderAsciiWireframe } from './ascii';
export { brainstormShotDesigns, buildShotRecommendResult } from './brainstorm';
export {
  BLOCK_POSITION_PRESETS,
  blockRoleLabel,
  CAMERA_MOVE_META,
  defaultLayoutBlocksFor,
  getShowcaseFx,
  inferSubjectForPattern,
  PACING_MOOD_META,
  SHOT_DESIGN_ENUMS,
  SHOT_SUBJECT_META,
  SHOWCASE_FX_CATALOG,
  searchShowcaseFx,
  suggestEnumValue,
  TEXT_DENSITY_META,
  TRANSITION_IN_META,
} from './catalog';
export {
  FrozenShotDesignFile,
  FrozenShotDesignRefsDir,
  freezeSceneShotDesign,
  resolveEffectiveShotDesign,
  shotDesignDigest,
  withShotDesignLock,
} from './freeze';
export { mapShotDesignMotion } from './motion_map';
export { renderShotPreviewHtml, type ShotPreviewOptions } from './preview';
export {
  formatProjectShotDesignsBrief,
  formatShotDesignForPrompt,
  shotDesignNeedsThree,
  shotDesignNeedsThreeForDir,
  shotDesignPromptSection,
  shotDesignPromptSectionForDir,
  shotDesignUsesShowcaseFx,
  shotDesignUsesShowcaseFxForDir,
} from './prompt';
export {
  buildDesignFromFx,
  buildDesignFromPattern,
  type RecommendOptions,
  readSceneVisualContext,
  recommendShotDesigns,
  type SceneVisualContext,
} from './recommend';
export {
  clearSceneShotDesign,
  readSceneShotDesign,
  readShotDesigns,
  ShotDesignsRelPath,
  ShotDesignValidationError,
  shotDesignsFilePath,
  validateLayoutBlocks,
  validateNormalizedBox,
  validateReferenceAsset,
  validateSceneId,
  validateShotDesign,
  validateSketchPath,
  writeSceneShotDesign,
} from './schema';
export {
  decodeSketchDataUrl,
  defaultSketchRelPath,
  deleteSceneSketch,
  MaxSketchBytes,
  resolveSketchAbsPath,
  ShotSketchesRelDir,
  safeSketchFileName,
  saveSceneSketch,
  stageSceneSketchFile,
  verifyPngBuffer,
  writeSceneShotDesignWithSketch,
} from './sketch';
export {
  CAMERA_MOVES,
  type CameraMove,
  type DisneyMotionMapping,
  type EnumOptionMeta,
  LAYOUT_BLOCK_ROLES,
  type LayoutBlockRole,
  type NormalizedBox,
  PACING_MOODS,
  type PacingMood,
  SHOT_SUBJECTS,
  SHOWCASE_FX_IDS,
  type ShotBrainstormOption,
  type ShotDesign,
  type ShotDesignsFile,
  type ShotLayoutBlock,
  type ShotRecommendation,
  type ShotRecommendResult,
  type ShotSubject,
  type ShowcaseFxId,
  type ShowcaseFxSpec,
  TEXT_DENSITIES,
  type TextDensity,
  TRANSITIONS_IN,
  type TransitionIn,
} from './types';
