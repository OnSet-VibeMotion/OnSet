/**
 * 故事剧场风格库（MIT）（story-theater-styles）的目录数据、路径解析与运行资源声明。
 *
 * 收录 4 套面向叙事与连载剧场的 100% 离线确定性风格：
 * - voxel-theater-3d（方块体素剧场 3D，复用公共 three + onset-fx + klipp）
 * - clay-stopmotion-3d（粘土定格微缩 3D，复用公共 three + onset-fx + klipp）
 * - noir-comic-2d（黑白悬疑漫剧 2D，纯 Canvas2D 零 3D 开销）
 * - watercolor-storybook-2d（水彩手绘绘本 2D，纯 Canvas2D 零 3D 开销）
 */
import path from 'node:path';
import { assetsBase } from '../../assets';
import type { EngineContract, SharedRuntimeRef, Style } from '../../filmstyle';
import rawCatalog from './catalog.json';

export const SourceID = 'story-theater';
export const SourceName = '故事剧场风格库（MIT）';
export const PluginID = 'story-theater-styles';
export const LicenseName = 'MIT';
export const PinnedVersion = 'story-theater@1.0.0';
export const ThreeVersion = '0.187.0';
export const PinnedStyleCount = 4;

export type StoryTheaterMode = 'voxel-3d' | 'clay-3d' | 'noir-2d' | 'watercolor-2d';

export const SharedRuntimes3D: readonly SharedRuntimeRef[] = ['three', 'onset-fx', 'klipp'];

export interface StoryTheaterPalette {
  bg: string;
  surface: string;
  primary: string;
  secondary: string;
  accent: string;
  ink: string;
}

export interface StoryTheaterRecipes {
  transition: string;
  impact: string;
  camera: string;
  grain: string;
  secondary: string;
}

export interface StoryTheaterStyleEntry {
  slug: string;
  order: string;
  mode: StoryTheaterMode;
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
  palette: StoryTheaterPalette;
  typography: string;
  composition: string;
  texture: string;
  motion_grammar: string;
  recipes: StoryTheaterRecipes;
  taboos: string[];
}

interface CatalogDocument {
  source: string;
  license: string;
  version: string;
  three_version: string;
  styles: StoryTheaterStyleEntry[];
}

const doc = rawCatalog as CatalogDocument;

export function pluginAssetsDir(): string {
  return path.join(assetsBase(), 'assets', 'plugins', PluginID);
}

export function posterAssetPath(slug: string): string {
  return path.join(pluginAssetsDir(), 'posters', `${slug}.jpg`);
}

export function is3DMode(mode: StoryTheaterMode): boolean {
  return mode === 'voxel-3d' || mode === 'clay-3d';
}

export function sharedRuntimesFor(mode: StoryTheaterMode): SharedRuntimeRef[] | undefined {
  return is3DMode(mode) ? [...SharedRuntimes3D] : undefined;
}

/** 每种风格需随安装写入风格目录（并通过 runtimeAssets 自动共享至镜头）的轻量运行文件。 */
export function runtimeFilesFor(entry: Pick<StoryTheaterStyleEntry, 'mode' | 'template'>): string[] {
  const tmpl = `story-theater/${entry.template}`;
  if (entry.mode === 'voxel-3d') {
    return [
      'story-theater/voxel-textures.js',
      'story-theater/voxel-character.js',
      'story-theater/voxel-world.js',
      'story-theater/onset-voxel-kit.js',
      tmpl,
    ];
  }
  if (entry.mode === 'clay-3d') {
    return ['story-theater/onset-clay-kit.js', tmpl];
  }
  if (entry.mode === 'noir-2d') {
    return ['story-theater/onset-noir-comic.js', tmpl];
  }
  return ['story-theater/onset-watercolor-kit.js', tmpl];
}

export function catalog(): StoryTheaterStyleEntry[] {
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

export function find(slug: string): StoryTheaterStyleEntry | undefined {
  return doc.styles.find((s) => s.slug === slug);
}

export function entryStyle(entry: StoryTheaterStyleEntry): Style {
  const shared = sharedRuntimesFor(entry.mode);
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
    ...(shared ? { shared_runtimes: shared } : {}),
  };
}
