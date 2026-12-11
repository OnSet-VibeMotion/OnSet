/**
 * 本地音效声学质检与检索入口（从 service.ts 拆出以保持单文件精简）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  type InspectSfxAudioOptions,
  inspectSfxAudio,
  newToolchain,
  type SfxAcousticProfile,
  type Toolchain,
} from '../mediaprobe';
import { resolveSfxCacheDir, upsertSearchItemsInCache } from './cache';
import { getSfxProvider } from './providers';
import { resolveAcousticQuery } from './taxonomy';
import { DefaultSfxLimit, MaxSfxLimit, parseLicenseFilter, type SfxSearchOptions, type SfxSearchResult } from './types';

export interface InspectSfxFileOptions extends InspectSfxAudioOptions {
  toolchain?: Toolchain;
  env?: Record<string, string | undefined>;
}

/** 检索 CC0/CC-BY 实录音效并写入本地跨项目缓存索引。 */
export async function searchSfx(opts: SfxSearchOptions): Promise<SfxSearchResult> {
  const rawQuery = opts.query.trim();
  if (!rawQuery) throw new Error('检索关键词 query 不能为空');

  const license = parseLicenseFilter(opts.license);
  const resolved = resolveAcousticQuery(rawQuery);
  const minDuration = opts.minDuration ?? resolved.matched?.recommended_min_duration;
  const maxDuration = opts.maxDuration ?? resolved.matched?.recommended_max_duration;
  const limit = Math.max(1, Math.min(MaxSfxLimit, Math.floor(opts.limit ?? DefaultSfxLimit)));
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const sort = opts.sort ?? 'score';

  const provider = getSfxProvider(opts.provider ?? 'freesound');
  const response = await provider.search({
    query: resolved.search_query,
    license,
    minDuration,
    maxDuration,
    limit,
    page,
    sort,
    apiKey: opts.apiKey,
    baseUrl: opts.baseUrl,
    publicBaseUrl: opts.publicBaseUrl,
    env: opts.env,
    fetch: opts.fetch,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
  });

  const cacheDir = resolveSfxCacheDir({ cacheDir: opts.cacheDir, env: opts.env });
  let cacheIndexFile: string | undefined;
  if (response.results.length > 0) {
    cacheIndexFile = upsertSearchItemsInCache(cacheDir, response.results);
  }

  return {
    query: rawQuery,
    resolved_query: resolved.search_query,
    ...(resolved.matched ? { taxonomy_match: resolved.matched } : {}),
    provider: provider.id,
    mode: response.mode,
    license,
    ...(minDuration !== undefined ? { min_duration: minDuration } : {}),
    ...(maxDuration !== undefined ? { max_duration: maxDuration } : {}),
    page,
    limit,
    count: response.count,
    results: response.results,
    ...(cacheIndexFile ? { cache_index_path: cacheIndexFile } : {}),
  };
}

/** 经 mediaprobe 全面分析本地音频文件（时长、峰值、积分响度、首尾静音与尾音衰减曲线）。 */
export function inspectSfxFile(filePath: string, opts: InspectSfxFileOptions = {}): SfxAcousticProfile {
  const trimmed = filePath.trim();
  if (!trimmed) throw new Error('文件路径不能为空');
  const resolved = path.resolve(trimmed);
  if (!fs.existsSync(resolved)) throw new Error(`音频文件不存在：${resolved}`);
  if (!fs.statSync(resolved).isFile()) throw new Error(`目标路径不是普通文件：${resolved}`);

  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.env ?? process.env)) {
    if (v !== undefined) cleanEnv[k] = v;
  }
  const tc = opts.toolchain ?? newToolchain(cleanEnv);
  return inspectSfxAudio(tc, resolved, {
    silenceThresholdDb: opts.silenceThresholdDb,
    targetLufs: opts.targetLufs,
    ceilingDb: opts.ceilingDb,
  });
}
