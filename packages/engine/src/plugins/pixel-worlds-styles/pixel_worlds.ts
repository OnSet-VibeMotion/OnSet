/**
 * 像素微缩浮岛（MIT）的目录数据、路径解析与共享运行时清单。
 *
 * 概念源自 aimrdy/pixel-worlds（MIT），清洁室重写为离线 Three.js 浮岛立方体 + 双管线
 * （cel-outline + 3D pixelart 量化）。复用公共离线池 assets/runtime/three + assets/runtime/onset-fx，
 * 单份 three.module.js 不变量由 shader3d-styles 同款共享机制保证。
 */
import path from 'node:path';
import { assetsBase } from '../../assets';
import type { EngineContract, SharedRuntimeRef, Style } from '../../filmstyle';
import rawCatalog from './catalog.json';

export const SourceID = 'pixel-worlds';
export const SourceName = '像素微缩浮岛（MIT）';
export const PluginID = 'pixel-worlds-styles';
export const UpstreamRepo = 'aimrdy/pixel-worlds';
export const UpstreamVersion = '0.1.0';
export const PinnedCommit = '6a45cad2c6d171f6ebcdc3279285c9bfb8f9ff08';
export const LicenseName = 'MIT';
export const PinnedVersion = 'pixel-worlds@0.1.0';
export const ThreeVersion = '0.187.0';
export const PinnedStyleCount = 2;
export const SharedRuntimes: readonly SharedRuntimeRef[] = ['three', 'onset-fx'];

export interface PixelWorldsPalette {
  bg: string;
  surface: string;
  primary: string;
  secondary: string;
  accent: string;
  ink: string;
}

export interface PixelWorldsEffectRecipes {
  transition: string;
  impact: string;
  camera: string;
  grain: string;
  secondary: string;
}

export interface PixelWorldsStyleEntry {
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
  palette: PixelWorldsPalette;
  typography: string;
  composition: string;
  texture: string;
  motion_grammar: string;
  recipes: PixelWorldsEffectRecipes;
  taboos: string[];
}

interface CatalogDocument {
  source: string;
  license: string;
  upstream: string;
  version: string;
  commit: string;
  three_version: string;
  styles: PixelWorldsStyleEntry[];
}

const doc = rawCatalog as CatalogDocument;

/** 所有 pixel-worlds 风格共用的离线辅助运行时（不含 three / onset-fx / node_modules）。 */
export const CoreRuntimeFiles: readonly string[] = [
  'pixel-worlds/diorama-cave.js',
  'pixel-worlds/diorama-kit.js',
  'pixel-worlds/pixelart-pass.js',
];

export function runtimeFilesFor(entry: Pick<PixelWorldsStyleEntry, 'template'>): readonly string[] {
  return [...CoreRuntimeFiles, `pixel-worlds/${entry.template}`];
}

export function pluginAssetsDir(): string {
  return path.join(assetsBase(), 'assets', 'plugins', PluginID);
}

export function posterAssetPath(slug: string): string {
  return path.join(pluginAssetsDir(), 'posters', `${slug}.jpg`);
}

export function templateAssetPath(templateFile: string): string {
  return path.join(pluginAssetsDir(), 'pixel-worlds', templateFile);
}

export function catalog(): PixelWorldsStyleEntry[] {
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

export function find(slug: string): PixelWorldsStyleEntry | undefined {
  return doc.styles.find((s) => s.slug === slug);
}

export function entryStyle(entry: PixelWorldsStyleEntry): Style {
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
