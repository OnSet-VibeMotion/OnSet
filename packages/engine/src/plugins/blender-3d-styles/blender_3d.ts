/** Catalog and asset paths for the curated MIT Blender film-style source. */
import path from 'node:path';
import { assetsBase } from '../../assets';
import type { EngineContract, SharedRuntimeRef, Style } from '../../filmstyle';
import rawCatalog from './catalog.json';

export const SourceID = 'blender-3d';
export const SourceName = 'Blender 3D 电影风格库（MIT）';
export const PluginID = 'blender-3d-styles';
export const LicenseName = 'MIT';
export const UpstreamRepo = 'EL4CTEO/blender-skills';
export const PinnedCommit = '04fbfe6f4e93a9c9df623144e4ba64e43645a58b';
export const PinnedVersion = 'blender-3d-styles@1.0.0';
export const ThreeVersion = '0.187.0';
export const PinnedStyleCount = 3;
export const SharedRuntimes: readonly SharedRuntimeRef[] = ['three', 'onset-fx', 'stage'];
export const GuideFiles = [
  'guides/core-workflow.md',
  'guides/modeling-pbr.md',
  'guides/lighting-camera.md',
  'guides/render-export-qa.md',
] as const;

export interface BlenderPalette {
  bg: string;
  surface: string;
  primary: string;
  secondary: string;
  accent: string;
  ink: string;
}

export interface BlenderStyleEntry {
  slug: 'blender-product-cycles' | 'blender-npr-grease-pencil' | 'blender-ink-wash';
  order: string;
  template: 'template-fallback.html';
  cn: string;
  en: string;
  category_cn: string;
  category_en: string;
  uses: string[];
  summary: string;
  tags: string[];
  engine_contract: EngineContract;
  motion_effects: string[];
  palette: BlenderPalette;
  typography: string;
  composition: string;
  texture: string;
  motion_grammar: string;
  taboos: string[];
}

interface CatalogDocument {
  source: string;
  license: string;
  version: string;
  upstream: string;
  upstream_commit: string;
  three_version: string;
  styles: BlenderStyleEntry[];
}

const doc = rawCatalog as CatalogDocument;

export function pluginAssetsDir(): string {
  return path.join(assetsBase(), 'assets', 'plugins', PluginID);
}

export function posterAssetPath(slug: string): string {
  return path.join(pluginAssetsDir(), 'posters', `${slug}.jpg`);
}

export function templateAssetPath(): string {
  return path.join(pluginAssetsDir(), 'templates', 'template-fallback.html');
}

export function catalog(): BlenderStyleEntry[] {
  return doc.styles.map((entry) => ({
    ...entry,
    uses: [...entry.uses],
    tags: [...entry.tags],
    motion_effects: [...entry.motion_effects],
    engine_contract: { ...entry.engine_contract, required: [...entry.engine_contract.required] },
    palette: { ...entry.palette },
    taboos: [...entry.taboos],
  }));
}

export function find(slug: string): BlenderStyleEntry | undefined {
  return catalog().find((entry) => entry.slug === slug);
}

export function entryStyle(entry: BlenderStyleEntry): Style {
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
    tags: [...entry.tags],
    motion_effects: [...entry.motion_effects],
    engine_contract: { ...entry.engine_contract, required: [...entry.engine_contract.required] },
    shared_runtimes: [...SharedRuntimes],
  };
}
