/**
 * Pixelcore 动态像素光影（MIT）的目录数据、路径解析与离线运行文件清单。
 *
 * 源自 MIT 许可项目 xikhar/pixelcore（v0.3.0），纯 WebGL2 延迟二维光照 + Canvas2D 确定性降级，
 * 不依赖 Three.js，全部运行时与起步模板随内置插件下发（assets/plugins/pixelcore-styles/），
 * 零 CDN、不联网、静音无音轨、开箱即用。
 */
import path from 'node:path';
import { assetsBase } from '../../assets';
import type { EngineContract, Style } from '../../filmstyle';
import rawCatalog from './catalog.json';

export const SourceID = 'pixelcore';
export const SourceName = 'Pixelcore 动态像素光影（MIT）';
export const PluginID = 'pixelcore-styles';
export const UpstreamRepo = 'xikhar/pixelcore';
export const UpstreamVersion = '0.3.0';
export const PinnedCommit = '8c77ab403d5a7bcc9e23e34b65d0e24f82d043ac';
export const LicenseName = 'MIT';
export const PinnedVersion = 'pixelcore@0.3.0';
export const PinnedStyleCount = 2;

export interface PixelcorePalette {
  bg: string;
  surface: string;
  primary: string;
  secondary: string;
  accent: string;
  ink: string;
}

export interface PixelcoreEffectRecipes {
  transition: string;
  impact: string;
  camera: string;
  grain: string;
  secondary: string;
}

export interface PixelcoreStyleEntry {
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
  palette: PixelcorePalette;
  typography: string;
  composition: string;
  texture: string;
  motion_grammar: string;
  recipes: PixelcoreEffectRecipes;
  taboos: string[];
}

interface CatalogDocument {
  source: string;
  license: string;
  upstream: string;
  version: string;
  commit: string;
  styles: PixelcoreStyleEntry[];
}

const doc = rawCatalog as CatalogDocument;

/** 所有 pixelcore 风格共用的零依赖离线核心运行库（不含 audio，不含 three.js）。 */
export const CoreRuntimeFiles: readonly string[] = [
  'pixelcore/pixelcore-engine.js',
  'pixelcore/onset-pixelcore.js',
  'pixelcore/canvas2d-fallback.js',
  'pixelcore/pixelcore-compat.js',
];

export function runtimeFilesFor(entry: Pick<PixelcoreStyleEntry, 'template'>): readonly string[] {
  return [...CoreRuntimeFiles, `pixelcore/${entry.template}`];
}

/** 内置插件的磁盘资产目录：assets/plugins/pixelcore-styles/。 */
export function pluginAssetsDir(): string {
  return path.join(assetsBase(), 'assets', 'plugins', PluginID);
}

export function posterAssetPath(slug: string): string {
  return path.join(pluginAssetsDir(), 'posters', `${slug}.jpg`);
}

export function catalog(): PixelcoreStyleEntry[] {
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

export function find(slug: string): PixelcoreStyleEntry | undefined {
  return doc.styles.find((s) => s.slug === slug);
}

export function entryStyle(entry: PixelcoreStyleEntry): Style {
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
