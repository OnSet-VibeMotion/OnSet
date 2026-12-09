/**
 * 火柴人动画风格库（MIT）（stickman-styles）的目录数据、路径解析与运行资源声明。
 *
 * 收录 6 套面向科普、观点解说与叙事短剧的 100% 离线确定性火柴人风格（纯 Canvas2D，零原生依赖与 Three.js 开销）：
 * - minimal-handdrawn（极简手绘火柴人 · B1）
 * - colorful-handdrawn（彩色手绘简笔故事 · B2）
 * - retro-tv-crt（复古电视悬疑简笔 · B3）
 * - survival-drama（求生短剧火柴人 · B4）
 * - character-explainer（角色解说分栏火柴人 · B5）
 * - live-sketch（实时逐笔手绘火柴人 · B9）
 */
import path from 'node:path';
import { assetsBase } from '../../assets';
import type { EngineContract, Style } from '../../filmstyle';
import rawCatalog from './catalog.json';

export const SourceID = 'stickman';
export const SourceName = '火柴人动画风格库（MIT）';
export const PluginID = 'stickman-styles';
export const LicenseName = 'MIT';
export const PinnedVersion = 'stickman@1.0.0';
export const PinnedStyleCount = 6;

export type StickmanArchetype = 'B1' | 'B2' | 'B3' | 'B4' | 'B5' | 'B9';

export interface StickmanPalette {
  bg: string;
  surface: string;
  primary: string;
  secondary: string;
  accent: string;
  ink: string;
}

export interface StickmanRecipes {
  transition: string;
  impact: string;
  camera: string;
  grain: string;
  secondary: string;
}

export interface StickmanStyleEntry {
  slug: string;
  order: string;
  archetype: StickmanArchetype;
  template: string;
  cn: string;
  en: string;
  category_cn: string;
  category_en: string;
  uses: string[];
  summary: string;
  tags: string[];
  engine_contract: EngineContract;
  motion_effects: string[];
  palette: StickmanPalette;
  typography: string;
  composition: string;
  texture: string;
  motion_grammar: string;
  recipes: StickmanRecipes;
  taboos: string[];
}

interface CatalogDocument {
  source: string;
  license: string;
  version: string;
  styles: StickmanStyleEntry[];
}

const doc = rawCatalog as CatalogDocument;

export const STICKMAN_RUNTIME_MODULES = [
  'stickman/stickman-handdrawn.js',
  'stickman/stickman-rig.js',
  'stickman/stickman-stage.js',
  'stickman/onset-stickman-kit.js',
] as const;

export function pluginAssetsDir(): string {
  return path.join(assetsBase(), 'assets', 'plugins', PluginID);
}

export function posterAssetPath(slug: string): string {
  return path.join(pluginAssetsDir(), 'posters', `${slug}.jpg`);
}

/** 每种风格需随安装写入风格目录（并通过 runtimeAssets 自动共享至镜头）的纯离线运行文件。 */
export function runtimeFilesFor(entry: Pick<StickmanStyleEntry, 'template'>): string[] {
  return [...STICKMAN_RUNTIME_MODULES, `stickman/${entry.template}`];
}

export function catalog(): StickmanStyleEntry[] {
  return doc.styles.map((s) => ({
    ...s,
    uses: [...s.uses],
    tags: [...s.tags],
    motion_effects: [...s.motion_effects],
    engine_contract: { ...s.engine_contract, required: [...s.engine_contract.required] },
    palette: { ...s.palette },
    recipes: { ...s.recipes },
    taboos: [...s.taboos],
  }));
}

export function find(slug: string): StickmanStyleEntry | undefined {
  return doc.styles.find((s) => s.slug === slug);
}

export function entryStyle(entry: StickmanStyleEntry): Style {
  return {
    source: SourceID,
    slug: entry.slug,
    order: entry.order,
    cn: entry.cn,
    en: entry.en,
    category_cn: entry.category_cn,
    category_en: entry.category_en,
    uses: [...entry.uses],
    summary: entry.summary,
    tags: entry.tags.length > 0 ? [...entry.tags] : undefined,
    motion_effects: [...entry.motion_effects],
    engine_contract: { ...entry.engine_contract, required: [...entry.engine_contract.required] },
  };
}
