/**
 * 连载剧情账本（Story Ledger）与跨集连续性记忆推导。
 *
 * 连载模式下以专栏根目录 `<seriesDir>/<seriesId>/story-ledger.json` 为主，
 * 同时可按需写入当前项目 `production/story/story-ledger.json` 快照，支持离线审计与单集独立运行。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { goPathError } from '../gofmt';
import { marshalIndent } from '../gojson';
import * as series from '../series';
import { projectLedgerPath, resolveStorySeriesId, seriesLedgerPath } from './store';
import type {
  StoryBible,
  StoryCharacterState,
  StoryContinuity,
  StoryEpisodeEntry,
  StoryForeshadowing,
  StoryLedger,
  StoryValidationResult,
} from './types';
import { validateEpisodeEntry, validateStoryLedger } from './validate_ledger';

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

export interface ResolvedStoryLedger {
  ledger: StoryLedger;
  source: 'series' | 'project' | 'empty';
  path: string;
  series_id?: string;
  warnings: string[];
}

/** 读取连载剧情账本（优先专栏共享账本，其次项目本地回退账本；不存在则返回空账本）。 */
export function resolveStoryLedger(
  projectRoot: string,
  seriesRoot: string,
  explicitSeriesId = '',
  bible?: StoryBible | null,
): ResolvedStoryLedger {
  const rel = explicitSeriesId
    ? { seriesId: series.validateSeriesId(explicitSeriesId) }
    : resolveStorySeriesId(projectRoot);
  const localFile = projectRoot ? projectLedgerPath(projectRoot) : '';
  if (rel.seriesId && seriesRoot) {
    const sFile = seriesLedgerPath(seriesRoot, rel.seriesId);
    const raw = readJSON(sFile);
    if (raw !== null) {
      const { ledger, result } = validateStoryLedger(raw, bible);
      if (!result.ok || !ledger) {
        throw new Error(`Story Ledger 校验失败（${sFile}）：${result.errors.join('；')}`);
      }
      return { ledger, source: 'series', path: sFile, series_id: rel.seriesId, warnings: result.warnings };
    }
    if (localFile) {
      const localRaw = readJSON(localFile);
      if (localRaw !== null) {
        const { ledger, result } = validateStoryLedger(localRaw, bible);
        if (!result.ok || !ledger) {
          throw new Error(`Story Ledger 校验失败（${localFile}）：${result.errors.join('；')}`);
        }
        const boundSeries = resolveStorySeriesId(projectRoot).seriesId;
        const matchesSeries =
          ledger.series_id === rel.seriesId ||
          (!ledger.series_id && (!explicitSeriesId || boundSeries === rel.seriesId));
        if (matchesSeries) {
          return {
            ledger: { ...ledger, series_id: rel.seriesId },
            source: 'project',
            path: localFile,
            series_id: rel.seriesId,
            warnings: result.warnings,
          };
        }
      }
    }
    return {
      ledger: { schema: 1, series_id: rel.seriesId, episodes: [] },
      source: 'empty',
      path: sFile,
      series_id: rel.seriesId,
      warnings: [],
    };
  }

  const raw = localFile ? readJSON(localFile) : null;
  if (raw !== null) {
    const { ledger, result } = validateStoryLedger(raw, bible);
    if (!result.ok || !ledger) {
      throw new Error(`Story Ledger 校验失败（${localFile}）：${result.errors.join('；')}`);
    }
    return { ledger, source: 'project', path: localFile, warnings: result.warnings };
  }
  return {
    ledger: { schema: 1, episodes: [] },
    source: 'empty',
    path: localFile,
    warnings: [],
  };
}

/**
 * 基于已记录的集数推导出第 N 集开拍前的跨集连续性状态：
 * - prior_episodes：早于 beforeEpisode 的全部集数（未传 beforeEpisode 时取全部）
 * - current_character_states：按集数顺序归并后的最新角色位置、状态、关系与持有道具
 * - open_foreshadowing：前集埋下且尚未回收的伏笔
 * - resolved_foreshadowing：已回收伏笔清单
 * - previous_cliffhanger：上一集的片尾悬念钩子
 */
export function computeContinuity(ledger: StoryLedger, beforeEpisode?: number): StoryContinuity {
  const sorted = [...ledger.episodes].sort((a, b) => a.episode - b.episode);
  const prior =
    beforeEpisode !== undefined && Number.isInteger(beforeEpisode) && beforeEpisode >= 1
      ? sorted.filter((ep) => ep.episode < beforeEpisode)
      : sorted;

  const currentCharacterStates: Record<string, StoryCharacterState & { updated_in_episode: number }> = {};
  const plantedMap = new Map<string, StoryForeshadowing & { planted_in_episode: number }>();
  const resolvedList: StoryContinuity['resolved_foreshadowing'] = [];
  const resolvedIds = new Set<string>();

  for (const ep of prior) {
    for (const st of ep.character_states ?? []) {
      const prev = currentCharacterStates[st.character_id];
      currentCharacterStates[st.character_id] = {
        character_id: st.character_id,
        location_id: st.location_id ?? prev?.location_id,
        status: st.status ?? prev?.status,
        relationships: st.relationships ?? prev?.relationships,
        props_held: st.props_held ?? prev?.props_held,
        updated_in_episode: ep.episode,
      };
    }
    for (const f of ep.foreshadowing_planted ?? []) {
      plantedMap.set(f.id, { ...f, planted_in_episode: ep.episode });
      resolvedIds.delete(f.id);
    }
    for (const r of ep.foreshadowing_resolved ?? []) {
      const planted = plantedMap.get(r.id);
      resolvedIds.add(r.id);
      resolvedList.push({
        id: r.id,
        resolution: r.resolution,
        resolved_in_episode: ep.episode,
        ...(planted ? { planted_in_episode: planted.planted_in_episode, summary: planted.summary } : {}),
      });
    }
  }

  const openForeshadowing = [...plantedMap.values()].filter((f) => !resolvedIds.has(f.id));
  const lastPrior = prior.length > 0 ? prior[prior.length - 1] : undefined;
  const previousCliffhanger = lastPrior?.cliffhanger
    ? { episode: lastPrior.episode, title: lastPrior.title, text: lastPrior.cliffhanger }
    : undefined;

  return {
    prior_episodes: prior,
    current_character_states: currentCharacterStates,
    open_foreshadowing: openForeshadowing,
    resolved_foreshadowing: resolvedList,
    ...(previousCliffhanger ? { previous_cliffhanger: previousCliffhanger } : {}),
  };
}

export interface RecordEpisodeOptions {
  seriesRoot: string;
  seriesId?: string;
  replace?: boolean;
  bible?: StoryBible | null;
}

export interface RecordEpisodeResult {
  entry: StoryEpisodeEntry;
  ledger: StoryLedger;
  continuity: StoryContinuity;
  written_paths: string[];
  replaced: boolean;
  validation: StoryValidationResult;
}

const LedgerLockTimeoutMs = 5000;
const LedgerLockStaleMs = 30_000;

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 用跨进程排他锁文件保护账本的完整「读取 → 查重 → 原子写入」，防止并发 CLI 进程互相覆盖集数。 */
function withLedgerLock<T>(lockFile: string, fn: () => T): T {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const token = `${process.pid}:${Date.now()}:${crypto.randomBytes(6).toString('hex')}\n`;
  const deadline = Date.now() + LedgerLockTimeoutMs;
  let attempt = 0;
  for (;;) {
    try {
      const fd = fs.openSync(lockFile, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
      try {
        fs.writeFileSync(fd, token, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      try {
        const stat = fs.statSync(lockFile);
        if (Date.now() - stat.mtimeMs > LedgerLockStaleMs) {
          fs.rmSync(lockFile, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`获取 Story Ledger 写入锁超时（${lockFile}），请确认无并发写入后重试`);
      }
      attempt++;
      sleepSync(Math.min(remaining, Math.min(25, 5 * attempt)));
    }
  }
  try {
    return fn();
  } finally {
    try {
      if (fs.readFileSync(lockFile, 'utf8') === token) fs.rmSync(lockFile, { force: true });
    } catch {
      // 忽略已被清理的锁文件。
    }
  }
}

/** 校验并原子记录单集剧情摘要、角色状态变化、伏笔埋设/回收与片尾悬念。 */
export function recordEpisodeRecap(
  projectRoot: string,
  rawEntry: unknown,
  opts: RecordEpisodeOptions,
): RecordEpisodeResult {
  const { entry, result } = validateEpisodeEntry(rawEntry, opts.bible);
  if (!result.ok || !entry) {
    throw new Error(`单集剧情记忆校验失败：${result.errors.join('；')}`);
  }
  const rel = opts.seriesId ? { seriesId: series.validateSeriesId(opts.seriesId) } : resolveStorySeriesId(projectRoot);
  const hasSeries = Boolean(rel.seriesId && opts.seriesRoot && series.getSeries(opts.seriesRoot, rel.seriesId));
  if (opts.seriesId && !hasSeries) {
    throw new Error(`找不到专栏：${opts.seriesId}`);
  }

  const lockFile =
    hasSeries && rel.seriesId
      ? path.join(series.seriesDir(opts.seriesRoot, rel.seriesId), '.story-ledger.lock')
      : projectRoot
        ? path.join(path.dirname(projectLedgerPath(projectRoot)), '.story-ledger.lock')
        : '';

  const runRmw = (): RecordEpisodeResult => {
    const resolved = resolveStoryLedger(projectRoot, opts.seriesRoot, rel.seriesId ?? '', opts.bible);
    const existingIdx = resolved.ledger.episodes.findIndex((e) => e.episode === entry.episode);
    if (existingIdx >= 0 && !opts.replace) {
      throw new Error(`第 ${entry.episode} 集的剧情记录已存在，如需更新覆盖请传 replace: true`);
    }

    // 核对本集回收的伏笔是否在之前或本集埋设过（未找到时记为警告，不阻塞手工补录）。
    const knownForeshadow = new Set<string>();
    for (const ep of resolved.ledger.episodes) {
      if (ep.episode === entry.episode) continue;
      for (const f of ep.foreshadowing_planted ?? []) knownForeshadow.add(f.id);
    }
    for (const f of entry.foreshadowing_planted ?? []) knownForeshadow.add(f.id);
    const warnings = [...result.warnings];
    for (const r of entry.foreshadowing_resolved ?? []) {
      if (!knownForeshadow.has(r.id)) {
        warnings.push(`foreshadowing_resolved 中的「${r.id}」未在历史埋设伏笔中找到`);
      }
    }

    const episodes = resolved.ledger.episodes.filter((e) => e.episode !== entry.episode);
    episodes.push(entry);
    episodes.sort((a, b) => a.episode - b.episode);

    const nextLedger: StoryLedger = {
      schema: 1,
      ...(rel.seriesId ? { series_id: rel.seriesId } : {}),
      episodes,
      updated_at: new Date().toISOString(),
    };
    const payload = marshalIndent(nextLedger) + '\n';
    const written: string[] = [];

    if (hasSeries && rel.seriesId) {
      const sFile = seriesLedgerPath(opts.seriesRoot, rel.seriesId);
      fs.mkdirSync(path.dirname(sFile), { recursive: true });
      atomicWrite(sFile, payload, 0o644);
      written.push(sFile);
    }
    if (projectRoot) {
      const localFile = projectLedgerPath(projectRoot);
      fs.mkdirSync(path.dirname(localFile), { recursive: true });
      atomicWrite(localFile, payload, 0o644);
      written.push(localFile);
    }

    return {
      entry,
      ledger: nextLedger,
      continuity: computeContinuity(nextLedger),
      written_paths: written,
      replaced: existingIdx >= 0,
      validation: { ok: true, errors: [], warnings },
    };
  };

  return lockFile ? withLedgerLock(lockFile, runRmw) : runRmw();
}
