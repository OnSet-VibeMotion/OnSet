/**
 * Aggregated deterministic Shot Pattern Catalog (67 patterns across 7 categories).
 */
import type { ShotPattern } from '../types';
import { AI_AGENT_PATTERNS } from './ai_agents';
import { ALGORITHMS_SYSTEMS_PATTERNS } from './algorithms_systems';
import { DATA_FINANCE_PATTERNS } from './data_finance';
import { NARRATIVE_EDITORIAL_PATTERNS } from './narrative_editorial';
import { SCIENCE_MATH_PATTERNS } from './science_math';
import { STORYTELLING_COMPARISON_PATTERNS } from './storytelling_comparison';
import { STORYTELLING_TRANSITION_PATTERNS } from './storytelling_transitions';
import { UI_PRODUCT_PATTERNS } from './ui_product';

export const SHOT_PATTERNS: readonly ShotPattern[] = [
  ...AI_AGENT_PATTERNS,
  ...UI_PRODUCT_PATTERNS,
  ...DATA_FINANCE_PATTERNS,
  ...ALGORITHMS_SYSTEMS_PATTERNS,
  ...SCIENCE_MATH_PATTERNS,
  ...NARRATIVE_EDITORIAL_PATTERNS,
  ...STORYTELLING_COMPARISON_PATTERNS,
  ...STORYTELLING_TRANSITION_PATTERNS,
];
