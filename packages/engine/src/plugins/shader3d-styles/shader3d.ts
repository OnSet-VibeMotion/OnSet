/**
 * Shader 3D 离线风格库（MIT）的目录数据、路径解析与共享运行时清单。
 *
 * 基于跨插件公共离线池（assets/runtime/three + assets/runtime/onset-fx），
 * 零 CDN、安装包仅存单份 three.module.js、开箱即用。
 */
import path from 'node:path';
import { assetsBase } from '../../assets';
import type { EngineContract, SharedRuntimeRef, Style } from '../../filmstyle';
import rawCatalog from './catalog.json';

export const SourceID = 'shader3d';
export const SourceName = 'Shader 3D 离线风格库（MIT）';
export const PluginID = 'shader3d-styles';
export const LicenseName = 'MIT';
export const PinnedVersion = 'shader3d@1.0.0';
export const ThreeVersion = '0.187.0';
export const PinnedStyleCount = 2;
export const SharedRuntimes: readonly SharedRuntimeRef[] = ['three', 'onset-fx'];

export interface Shader3DPalette {
  bg: string;
  surface: string;
  primary: string;
  secondary: string;
  accent: string;
  ink: string;
}

export interface Shader3DEffectRecipes {
  transition: string;
  impact: string;
  camera: string;
  grain: string;
  secondary: string;
}

export interface Shader3DStyleEntry {
  slug: string;
  order: string;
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
  palette: Shader3DPalette;
  typography: string;
  composition: string;
  texture: string;
  motion_grammar: string;
  recipes: Shader3DEffectRecipes;
  taboos: string[];
}

interface CatalogDocument {
  source: string;
  license: string;
  version: string;
  three_version: string;
  styles: Shader3DStyleEntry[];
}

const doc = rawCatalog as CatalogDocument;

export function pluginAssetsDir(): string {
  return path.join(assetsBase(), 'assets', 'plugins', PluginID);
}

export function posterAssetPath(slug: string): string {
  return path.join(pluginAssetsDir(), 'posters', `${slug}.jpg`);
}

export function templateAssetPath(templateFile: string): string {
  return path.join(pluginAssetsDir(), 'templates', templateFile);
}

export function catalog(): Shader3DStyleEntry[] {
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

export function find(slug: string): Shader3DStyleEntry | undefined {
  return doc.styles.find((s) => s.slug === slug);
}

export function entryStyle(entry: Shader3DStyleEntry): Style {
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
    shared_runtimes: [...SharedRuntimes],
  };
}
