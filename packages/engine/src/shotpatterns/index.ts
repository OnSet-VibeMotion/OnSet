/**
 * @onset/engine/shotpatterns — 60+ Intent-Searchable Deterministic Shot Pattern Catalog
 * & Disney 12 Animation Principles Quantitative Rules for OnSet (片场).
 *
 * Clean-room TypeScript implementation tailored to OnSet's offline HTML/Canvas/SVG/Three.js
 * + SceneKit / motion-kit rendering pipeline.
 * Shot-catalog & quantitative motion-rules workflow inspired by MIT-licensed
 * `vibe-motion/remotion-code-motion-explainer` and `vibe-motion/remotion-starter`.
 */
export { SHOT_PATTERNS } from './catalog';
export { DISNEY_PRINCIPLES, DISNEY_TIMING_BUDGET_MS, getDisneyPrinciple, listDisneyPrinciples } from './disney';
export {
  getShotPattern,
  listShotPatternCategories,
  listShotPatterns,
  normalizeRatio,
  resolveCategoryFilter,
  searchShotPatterns,
} from './search';
export { buildDeterministicSnippet, type SnippetSpec } from './snippets';
export {
  type BilingualText,
  type DisneyPrincipleId,
  type DisneyPrincipleRule,
  SHOT_PATTERN_CATEGORIES,
  type ShotAspectRatio,
  type ShotLayoutSpec,
  type ShotMotionTokens,
  type ShotPattern,
  type ShotPatternCategoryId,
  type ShotPatternCategorySpec,
  type ShotPatternCategorySummary,
  type ShotPatternSearchHit,
  type ShotPatternSearchOptions,
  type ShotRenderTech,
} from './types';
