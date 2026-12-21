/**
 * 模拟胶片与故障后处理（MIT）（analog-fx-styles）的目录数据、路径解析与离线运行资源清单。
 *
 * 收录 4 套基于统一离线 WebGL 2 多 Pass 信号链（带确定性 Canvas 2D 回退）的模拟风格模板：
 * - retro-vhs-tape（复古记录带）
 * - cyber-crt-terminal（赛博 CRT 终端）
 * - cinema-film-narrative（胶片叙事）
 * - glitch-wipe-opener（故障切换开场）
 *
 * 零 Three.js 依赖、零外网 CDN、支持 16:9 与 9:16 原生双画幅，随内置资产开箱即用。
 */
import path from 'node:path';
import { assetsBase } from '../../assets';
import type { EngineContract, Style } from '../../filmstyle';
import rawCatalog from './catalog.json';

export const SourceID = 'analog-fx';
export const SourceName = '模拟胶片与故障后处理（MIT）';
export const PluginID = 'analog-fx-styles';
export const LicenseName = 'MIT';
export const PinnedVersion = 'analog-fx@1.0.0';
export const PinnedStyleCount = 4;

export interface AnalogFxPalette {
  bg: string;
  surface: string;
  primary: string;
  secondary: string;
  accent: string;
  ink: string;
}

export interface AnalogFxRecipes {
  transition: string;
  impact: string;
  camera: string;
  grain: string;
  secondary: string;
}

export interface AnalogFxStyleEntry {
  slug: string;
  order: string;
  template: string;
  filter_chain: string;
  cn: string;
  en: string;
  category_cn: string;
  category_en: string;
  uses: string[];
  summary: string;
  tags: string[];
  engine_contract: EngineContract;
  motion_effects: string[];
  palette: AnalogFxPalette;
  typography: string;
  composition: string;
  texture: string;
  motion_grammar: string;
  recipes: AnalogFxRecipes;
  taboos: string[];
}

interface CatalogDocument {
  source: string;
  license: string;
  version: string;
  styles: AnalogFxStyleEntry[];
}

const doc = rawCatalog as CatalogDocument;

export const ANALOG_FX_RUNTIME_MODULES = [
  'analog-fx/filters.json',
  'analog-fx/dsl.js',
  'analog-fx/shaders.js',
  'analog-fx/fallback2d.js',
  'analog-fx/engine.js',
] as const;

export function pluginAssetsDir(): string {
  return path.join(assetsBase(), 'assets', 'plugins', PluginID);
}

export function posterAssetPath(slug: string): string {
  return path.join(pluginAssetsDir(), 'posters', `${slug}.jpg`);
}

export function runtimeFilesFor(entry: Pick<AnalogFxStyleEntry, 'template'>): string[] {
  return [...ANALOG_FX_RUNTIME_MODULES, `analog-fx/${entry.template}`];
}

export function catalog(): AnalogFxStyleEntry[] {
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

export function find(slug: string): AnalogFxStyleEntry | undefined {
  return doc.styles.find((s) => s.slug === slug);
}

export function entryStyle(entry: AnalogFxStyleEntry): Style {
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
