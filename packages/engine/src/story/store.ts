/**
 * 讲故事赛道的原子持久化与专栏继承同步：
 * - story.yaml（项目模式配置）
 * - story-bible.json（单集在 production/story/；连载共享在专栏目录并同步本地快照）
 * - outline.json + outline.md（单集戏剧大纲与节拍表）
 */
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { atomicWrite } from '../fsutil';
import { goPathError } from '../gofmt';
import { marshalIndent } from '../gojson';
import * as series from '../series';
import {
  ProjectStoryLedgerFile,
  SeriesStoryBibleFile,
  SeriesStoryLedgerFile,
  type StoryBible,
  StoryBibleFile,
  type StoryConfig,
  StoryConfigFile,
  type StoryValidationResult,
} from './types';
import { parseStoryConfig, validateStoryBible } from './validate_bible';

function readJSON(file: string): unknown {
  let body: string;
  try {
    body = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`读取 ${file} 失败：${goPathError('open', file, err)}`, { cause: err });
  }
  try {
    return JSON.parse(body);
  } catch (err) {
    throw new Error(`解析 ${file} 失败：${(err as Error).message}`, { cause: err });
  }
}

/** 项目根是否存在 story.yaml。 */
export function storyEnabled(projectRoot: string): boolean {
  return fs.existsSync(path.join(projectRoot, StoryConfigFile));
}

/** 读取并校验项目根目录的 story.yaml；不存在时返回 null。 */
export function readStoryConfig(projectRoot: string): StoryConfig | null {
  const file = path.join(projectRoot, StoryConfigFile);
  let body: string;
  try {
    body = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`读取 ${StoryConfigFile} 失败：${goPathError('open', file, err)}`, { cause: err });
  }
  const parsed = YAML.parse(body) as unknown;
  return parseStoryConfig(parsed);
}

/** 将 StoryConfig 序列化为标准 YAML（用 yaml 包保留如 "true"/"false"/"null" 等字符串 slug 类型）。 */
export function formatStoryConfig(config: StoryConfig): string {
  const validated = parseStoryConfig(config);
  const doc: Record<string, unknown> = {
    schema: validated.schema,
    mode: validated.mode,
    input_mode: validated.input_mode,
    ...(validated.series_id ? { series_id: validated.series_id } : {}),
    ...(validated.episode !== undefined ? { episode: validated.episode } : {}),
    recap_opening: validated.recap_opening,
    cliffhanger_ending: validated.cliffhanger_ending,
  };
  return YAML.stringify(doc);
}

/** 原子写入 story.yaml。 */
export function writeStoryConfig(projectRoot: string, config: StoryConfig): StoryConfig {
  const validated = parseStoryConfig(config);
  const file = path.join(projectRoot, StoryConfigFile);
  atomicWrite(file, formatStoryConfig(validated), 0o644);
  return validated;
}

/** 专栏目录下的共享 story-bible.json 路径。 */
export function seriesBiblePath(seriesRoot: string, seriesId: string): string {
  return path.join(series.seriesDir(seriesRoot, seriesId), SeriesStoryBibleFile);
}

/** 专栏目录下的连载 story-ledger.json 路径。 */
export function seriesLedgerPath(seriesRoot: string, seriesId: string): string {
  return path.join(series.seriesDir(seriesRoot, seriesId), SeriesStoryLedgerFile);
}

/** 项目本地 story-bible.json 路径。 */
export function projectBiblePath(projectRoot: string): string {
  return path.join(projectRoot, StoryBibleFile);
}

/** 项目本地 story-ledger.json 路径。 */
export function projectLedgerPath(projectRoot: string): string {
  return path.join(projectRoot, ProjectStoryLedgerFile);
}

/** 解析项目关联的专栏 ID（优先 onset.series.json，其次 story.yaml）。 */
export function resolveStorySeriesId(projectRoot: string): { seriesId?: string; episode?: number } {
  try {
    const binding = series.readBinding(projectRoot);
    if (binding) return { seriesId: binding.series_id, episode: binding.episode };
  } catch {
    // 忽略损坏绑定，退回 story.yaml。
  }
  try {
    const cfg = readStoryConfig(projectRoot);
    if (cfg?.series_id) return { seriesId: cfg.series_id, episode: cfg.episode };
  } catch {
    // 忽略。
  }
  return {};
}

export interface ResolvedStoryBible {
  bible: StoryBible | null;
  source: 'series' | 'project' | 'none';
  path: string;
  series_id?: string;
  in_sync?: boolean;
  warnings: string[];
}

function readValidatedBibleFile(file: string): { bible: StoryBible; warnings: string[] } | null {
  const raw = readJSON(file);
  if (raw === null) return null;
  const { bible, result } = validateStoryBible(raw);
  if (!result.ok || !bible) {
    throw new Error(`Story Bible 校验失败（${file}）：${result.errors.join('；')}`);
  }
  return { bible, warnings: result.warnings };
}

/** 仅读取项目本地 production/story/story-bible.json（不回退专栏版本）；不存在返回 null。 */
export function readProjectStoryBible(projectRoot: string): { bible: StoryBible; warnings: string[] } | null {
  return readValidatedBibleFile(projectBiblePath(projectRoot));
}

/**
 * 解析当前项目的 Story Bible：
 * - 若绑定了专栏且专栏存在 story-bible.json，优先以专栏版本为准（不因损坏的本地副本阻断共享读取与同步恢复）；
 * - 否则读取项目级 production/story/story-bible.json。
 */
export function resolveStoryBible(projectRoot: string, seriesRoot: string, explicitSeriesId = ''): ResolvedStoryBible {
  const rel = explicitSeriesId
    ? { seriesId: series.validateSeriesId(explicitSeriesId) }
    : resolveStorySeriesId(projectRoot);
  const localFile = projectBiblePath(projectRoot);

  if (rel.seriesId && seriesRoot) {
    const sFile = seriesBiblePath(seriesRoot, rel.seriesId);
    const shared = readValidatedBibleFile(sFile);
    if (shared) {
      let localBytes = '';
      try {
        localBytes = fs.readFileSync(localFile, 'utf8');
      } catch {
        localBytes = '';
      }
      const sharedBytes = fs.readFileSync(sFile, 'utf8');
      return {
        bible: shared.bible,
        source: 'series',
        path: sFile,
        series_id: rel.seriesId,
        in_sync: localBytes === sharedBytes,
        warnings: shared.warnings,
      };
    }
  }

  const local = readValidatedBibleFile(localFile);
  if (local) {
    return {
      bible: local.bible,
      source: 'project',
      path: localFile,
      ...(rel.seriesId ? { series_id: rel.seriesId } : {}),
      warnings: local.warnings,
    };
  }
  return {
    bible: null,
    source: 'none',
    path: localFile,
    ...(rel.seriesId ? { series_id: rel.seriesId } : {}),
    warnings: [],
  };
}

function upsertById<T extends { id: string }>(base: readonly T[], incoming: readonly T[]): T[] {
  const out = base.map((item) => ({ ...item }));
  const indexById = new Map(out.map((item, idx) => [item.id, idx]));
  for (const item of incoming) {
    const at = indexById.get(item.id);
    if (at !== undefined) out[at] = { ...item };
    else {
      indexById.set(item.id, out.length);
      out.push({ ...item });
    }
  }
  return out;
}

/** 将局部 Story Bible 补丁合并到已有 Story Bible（按 id 更新或追加角色/场景/道具）。 */
export function mergeStoryBible(existing: StoryBible, patch: Record<string, unknown>): Record<string, unknown> {
  const existingWorld = existing.world ?? {};
  const patchWorld =
    patch.world && typeof patch.world === 'object' && !Array.isArray(patch.world)
      ? (patch.world as Record<string, unknown>)
      : undefined;
  return {
    ...existing,
    ...patch,
    schema: 1,
    world: patchWorld ? { ...existingWorld, ...patchWorld } : existingWorld,
    characters: Array.isArray(patch.characters)
      ? upsertById(existing.characters, patch.characters as StoryBible['characters'])
      : existing.characters,
    locations: Array.isArray(patch.locations)
      ? upsertById(existing.locations, patch.locations as StoryBible['locations'])
      : existing.locations,
    props: Array.isArray(patch.props) ? upsertById(existing.props, patch.props as StoryBible['props']) : existing.props,
  };
}

export interface SaveStoryBibleOptions {
  seriesRoot: string;
  scope?: 'auto' | 'project' | 'series';
  seriesId?: string;
}

export interface SaveStoryBibleResult {
  bible: StoryBible;
  written_paths: string[];
  scope: 'project' | 'series';
  series_id?: string;
  validation: StoryValidationResult;
}

/** 校验并原子写入 Story Bible（连载模式下同时写入专栏共享文件与项目本地副本）。 */
export function saveStoryBible(projectRoot: string, raw: unknown, opts: SaveStoryBibleOptions): SaveStoryBibleResult {
  const { bible, result } = validateStoryBible(raw);
  if (!result.ok || !bible) {
    throw new Error(`Story Bible 校验失败：${result.errors.join('；')}`);
  }
  const stamped: StoryBible = { ...bible, updated_at: new Date().toISOString() };
  const payload = marshalIndent(stamped) + '\n';

  const rel = opts.seriesId ? { seriesId: series.validateSeriesId(opts.seriesId) } : resolveStorySeriesId(projectRoot);
  const scope = opts.scope ?? 'auto';
  const useSeries =
    scope === 'series' ||
    (scope === 'auto' &&
      Boolean(rel.seriesId) &&
      Boolean(opts.seriesRoot) &&
      Boolean(series.getSeries(opts.seriesRoot, rel.seriesId!)));

  if (scope === 'series' && (!rel.seriesId || !opts.seriesRoot || !series.getSeries(opts.seriesRoot, rel.seriesId))) {
    throw new Error(`找不到要写入 Story Bible 的专栏：${rel.seriesId ?? '（未绑定专栏）'}`);
  }

  const written: string[] = [];
  if (useSeries && rel.seriesId) {
    const sFile = seriesBiblePath(opts.seriesRoot, rel.seriesId);
    fs.mkdirSync(path.dirname(sFile), { recursive: true });
    atomicWrite(sFile, payload, 0o644);
    written.push(sFile);
  }
  if (projectRoot) {
    const localFile = projectBiblePath(projectRoot);
    fs.mkdirSync(path.dirname(localFile), { recursive: true });
    atomicWrite(localFile, payload, 0o644);
    written.push(localFile);
  }

  return {
    bible: stamped,
    written_paths: written,
    scope: useSeries ? 'series' : 'project',
    ...(useSeries && rel.seriesId ? { series_id: rel.seriesId } : {}),
    validation: result,
  };
}

/** 从专栏把共享 story-bible.json 同步到项目本地 production/story/story-bible.json。 */
export function syncSeriesBibleToProject(
  seriesRoot: string,
  projectRoot: string,
  seriesId: string,
  replace = false,
): { synced: boolean; path: string } {
  const sFile = seriesBiblePath(seriesRoot, seriesId);
  if (!fs.existsSync(sFile)) return { synced: false, path: projectBiblePath(projectRoot) };
  const localFile = projectBiblePath(projectRoot);
  if (fs.existsSync(localFile) && !replace) {
    return { synced: false, path: localFile };
  }
  const shared = readValidatedBibleFile(sFile);
  if (!shared) return { synced: false, path: localFile };
  fs.mkdirSync(path.dirname(localFile), { recursive: true });
  atomicWrite(localFile, fs.readFileSync(sFile, 'utf8'), 0o644);
  return { synced: true, path: localFile };
}

/**
 * 项目绑定到专栏（onset init --series / Desktop 新建 / series bind）时的故事联动：
 * - 若项目是讲故事项目（有 story.yaml）或专栏已有共享 story-bible.json，自动同步 story.yaml 的连载字段并拷入 story-bible.json。
 */
export function syncSeriesStoryOnBind(
  seriesRoot: string,
  projectRoot: string,
  binding: series.ProjectSeriesBinding,
): { updated_config: boolean; synced_bible: boolean } {
  const hasStoryConfig = storyEnabled(projectRoot);
  const hasSeriesBible = fs.existsSync(seriesBiblePath(seriesRoot, binding.series_id));
  if (!hasStoryConfig && !hasSeriesBible) return { updated_config: false, synced_bible: false };

  let updatedConfig = false;
  if (hasStoryConfig) {
    const current = readStoryConfig(projectRoot);
    const next: StoryConfig = {
      schema: 1,
      mode: 'series',
      input_mode: current?.input_mode ?? 'source',
      series_id: binding.series_id,
      ...(binding.episode !== undefined
        ? { episode: binding.episode }
        : current?.episode
          ? { episode: current.episode }
          : {}),
      recap_opening: current?.recap_opening ?? (binding.episode !== undefined && binding.episode > 1),
      cliffhanger_ending: current?.cliffhanger_ending ?? true,
    };
    writeStoryConfig(projectRoot, next);
    updatedConfig = true;
  }

  const synced = syncSeriesBibleToProject(seriesRoot, projectRoot, binding.series_id, false).synced;
  return { updated_config: updatedConfig, synced_bible: synced };
}

/**
 * 项目从专栏解绑时的故事联动：
 * 清除 story.yaml 中的 series_id / episode 并将 mode 切回 single，同时保留本地 Story Bible 与大纲/账本文件。
 */
export function clearSeriesStoryOnUnbind(projectRoot: string): { updated_config: boolean } {
  if (!storyEnabled(projectRoot)) return { updated_config: false };
  const current = readStoryConfig(projectRoot);
  if (!current || (!current.series_id && current.mode !== 'series')) return { updated_config: false };
  const next: StoryConfig = {
    schema: 1,
    mode: 'single',
    input_mode: current.input_mode,
    recap_opening: current.recap_opening,
    cliffhanger_ending: current.cliffhanger_ending,
  };
  writeStoryConfig(projectRoot, next);
  return { updated_config: true };
}
