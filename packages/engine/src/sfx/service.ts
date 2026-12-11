/**
 * CC0 实录音效高层服务：串联声学词表解析、双模式检索、严格许可证过滤、本地缓存复用、
 * FFmpeg 声学质检/规范化（经 mediaprobe）与 sfx-credits.json 归属账本。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import {
  DefaultSfxSilenceThresholdDB,
  DefaultSfxTargetLUFS,
  DefaultSfxTruePeakMaxDB,
  type InspectSfxAudioOptions,
  inspectSfxAudio,
  newToolchain,
  normalizeSfxAudio,
  type SfxAcousticProfile,
  type Toolchain,
} from '../mediaprobe';
import {
  detectAudioExt,
  ensureSafeCacheItemDir,
  isSafeFileInside,
  readSfxCacheIndex,
  resolveSfxCacheDir,
  sha256OfBuffer,
  upsertSearchItemsInCache,
  writeCacheAttribution,
  writeSfxCacheIndex,
} from './cache';
import { assertSafeOutDir, resolveSafeOutFile, safeSfxSlug, upsertSfxCredits } from './credits';
import { performSfxFetch, readResponseBytesWithLimit } from './network';
import { getSfxProvider } from './providers';
import { resolveAcousticQuery } from './taxonomy';
import {
  DefaultSfxDownloadTimeoutMs,
  DefaultSfxLimit,
  DefaultSfxMaxBytes,
  isLicenseAllowedForDownload,
  MaxSfxLimit,
  parseCanonicalSfxId,
  parseLicenseFilter,
  type SfxCreditEntry,
  type SfxFetchedItem,
  type SfxGetOptions,
  type SfxGetResult,
  type SfxItem,
  SfxLicenseError,
  SfxNetworkError,
  type SfxSearchOptions,
  type SfxSearchResult,
} from './types';

function tryCreateToolchain(toolchain?: Toolchain, env?: Record<string, string | undefined>): Toolchain | null {
  if (toolchain) return toolchain;
  try {
    const cleanEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(env ?? process.env)) {
      if (v !== undefined) cleanEnv[k] = v;
    }
    return newToolchain(cleanEnv);
  } catch {
    return null;
  }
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

function extFromUrl(rawUrl: string): string {
  try {
    return path.extname(new URL(rawUrl).pathname).toLowerCase() || '.mp3';
  } catch {
    return '.mp3';
  }
}

function assertItemLicense(item: SfxItem, licensePolicy: ReturnType<typeof parseLicenseFilter>): void {
  if (!isLicenseAllowedForDownload(item.license_short, licensePolicy)) {
    const hint =
      item.license_short === 'CC-BY'
        ? '该音效为 CC-BY（需署名），如确认需要请显式传入 license="by"（将自动记录归属信息）。'
        : `该音效许可证为 ${item.license_short}（非公有领域或不可确认商用安全），拒绝静默下载。`;
    throw new SfxLicenseError(`许可证策略（${licensePolicy}）拦截音效 ${item.id}（${item.name}）：${hint}`);
  }
}

/**
 * 获取一条或多条音效：优先命中本地缓存，否则拉取预览音频、严格校验许可证、
 * 写缓存归属 attribution.json、可选执行 FFmpeg 静音裁剪与 -14 LUFS 48kHz 立体声 WAV 规范化，
 * 并在目标目录写出音频与 sfx-credits.json。
 */
export async function getSfx(opts: SfxGetOptions): Promise<SfxGetResult> {
  if (!opts.ids || opts.ids.length === 0) {
    throw new Error('请至少提供一个音效 ID（如 fs:12345）');
  }
  const licensePolicy = parseLicenseFilter(opts.license);
  const outDir = assertSafeOutDir(opts.outDir);
  const cacheDir = resolveSfxCacheDir({ cacheDir: opts.cacheDir, env: opts.env });
  const shouldNormalize = opts.normalize ?? false;
  const shouldTrim = opts.trimSilence ?? false;
  const needsFfmpegProcessing = shouldNormalize || shouldTrim;
  const silenceThresholdDb = opts.silenceThresholdDb ?? DefaultSfxSilenceThresholdDB;
  const targetLufs = opts.targetLufs ?? DefaultSfxTargetLUFS;
  const ceilingDb = opts.ceilingDb ?? DefaultSfxTruePeakMaxDB;
  const maxBytes = opts.maxBytes ?? DefaultSfxMaxBytes;
  const isDefaultProcessSpec =
    silenceThresholdDb === DefaultSfxSilenceThresholdDB &&
    targetLufs === DefaultSfxTargetLUFS &&
    ceilingDb === DefaultSfxTruePeakMaxDB;

  const tc = tryCreateToolchain(opts.toolchain, opts.env);
  if (needsFfmpegProcessing && !tc) {
    throw new Error('缺少必需工具：ffmpeg / ffprobe（启用 normalize 或 trim_silence 需要可用的 FFmpeg 工具链）');
  }

  const index = readSfxCacheIndex(cacheDir);
  const fetchedItems: SfxFetchedItem[] = [];
  const creditEntries: SfxCreditEntry[] = [];

  for (const rawId of opts.ids) {
    const parsed = parseCanonicalSfxId(rawId);
    let cachedEntry = index.entries[parsed.canonical];
    let item = cachedEntry?.item;

    if (!item) {
      const provider = getSfxProvider(parsed.provider);
      item = await provider.fetchItem({
        providerId: parsed.provider_id,
        apiKey: opts.apiKey,
        baseUrl: opts.baseUrl,
        publicBaseUrl: opts.publicBaseUrl,
        env: opts.env,
        fetch: opts.fetch,
        timeoutMs: opts.timeoutMs,
        signal: opts.signal,
      });
    }

    // 严格许可证守卫：下载与拷贝前强制拦截不符合当前策略的音频
    assertItemLicense(item, licensePolicy);

    const itemCacheDir = ensureSafeCacheItemDir(cacheDir, parsed.cache_key);
    let rawAbsPath = cachedEntry?.raw_file ? path.resolve(cacheDir, cachedEntry.raw_file) : '';
    let fromCache = false;
    let rawBytes: Buffer | null = null;

    if (rawAbsPath && isSafeFileInside(cacheDir, rawAbsPath)) {
      const diskBuf = fs.readFileSync(rawAbsPath);
      if (!cachedEntry?.sha256 || sha256OfBuffer(diskBuf) === cachedEntry.sha256) {
        rawBytes = diskBuf;
        fromCache = true;
      }
    }

    if (!rawBytes) {
      if (!item.preview_url) {
        throw new SfxNetworkError(`音效 ${item.id} 缺少可下载的预览音频地址`, 'http');
      }
      const res = await performSfxFetch(item.preview_url, {
        fetch: opts.fetch,
        env: opts.env,
        timeoutMs: opts.timeoutMs ?? DefaultSfxDownloadTimeoutMs,
        signal: opts.signal,
        context: `下载音效 ${item.id}`,
      });
      if (res.status === 429) {
        throw new SfxNetworkError(`下载音效 ${item.id} 触发速率限制（HTTP 429），请稍后重试。`, 'rate_limit');
      }
      if (!res.ok) {
        throw new SfxNetworkError(`下载音效 ${item.id} 失败（HTTP ${res.status} ${res.statusText}）`, 'http');
      }
      rawBytes = await readResponseBytesWithLimit(res, item.id, maxBytes);
      const ext = detectAudioExt(rawBytes, extFromUrl(item.preview_url));
      rawAbsPath = path.join(itemCacheDir, `raw${ext}`);
      if (fs.existsSync(rawAbsPath) && fs.lstatSync(rawAbsPath).isSymbolicLink()) {
        throw new Error(`音效缓存文件不允许是符号链接：${rawAbsPath}`);
      }
      atomicWrite(rawAbsPath, rawBytes, 0o644);
    }

    const rawSha = sha256OfBuffer(rawBytes);
    const attribution = writeCacheAttribution(cacheDir, parsed.cache_key, item, rawSha);
    const rawRel = path.relative(cacheDir, rawAbsPath).split(path.sep).join('/');

    let deliveredSourceAbs = rawAbsPath;
    let deliveredExt = path.extname(rawAbsPath).toLowerCase() || '.wav';
    let appliedGainDb = 0;
    let trimmed = false;
    let acoustic: SfxAcousticProfile | undefined = cachedEntry?.acoustic;
    let normalizedRel = cachedEntry?.normalized_file;
    let trimmedNormalizedRel = cachedEntry?.trimmed_normalized_file;

    if (needsFfmpegProcessing && tc) {
      const processedName = shouldNormalize
        ? shouldTrim
          ? 'normalized-48k-trimmed.wav'
          : 'normalized-48k.wav'
        : 'trimmed-48k.wav';
      const processedAbs = path.join(itemCacheDir, processedName);
      if (fs.existsSync(processedAbs) && fs.lstatSync(processedAbs).isSymbolicLink()) {
        throw new Error(`音效缓存文件不允许是符号链接：${processedAbs}`);
      }
      const canReuseProcessed = fromCache && isDefaultProcessSpec && isSafeFileInside(cacheDir, processedAbs);

      if (canReuseProcessed) {
        deliveredSourceAbs = processedAbs;
        deliveredExt = '.wav';
        trimmed = shouldTrim;
        acoustic = inspectSfxAudio(tc, processedAbs, { silenceThresholdDb, targetLufs, ceilingDb });
      } else {
        const result = await normalizeSfxAudio(tc, rawAbsPath, processedAbs, {
          normalize: shouldNormalize,
          trimSilence: shouldTrim,
          silenceThresholdDb,
          targetLufs,
          ceilingDb,
          signal: opts.signal,
        });
        deliveredSourceAbs = processedAbs;
        deliveredExt = '.wav';
        appliedGainDb = result.applied_gain_db;
        trimmed = result.trimmed;
        acoustic = result.after;
      }

      if (shouldNormalize && isDefaultProcessSpec) {
        const relProc = path.relative(cacheDir, processedAbs).split(path.sep).join('/');
        if (shouldTrim) trimmedNormalizedRel = relProc;
        else normalizedRel = relProc;
      }
    } else if (tc) {
      try {
        acoustic = inspectSfxAudio(tc, rawAbsPath, { silenceThresholdDb, targetLufs, ceilingDb });
      } catch {
        // 未要求转码且分析失败时不阻断落盘
      }
    }

    const stem = safeSfxSlug(opts.ids.length === 1 && opts.name ? opts.name : item.name);
    const outFileName = `${stem}-${parsed.cache_key}${deliveredExt}`;
    const outFileAbs = resolveSafeOutFile(outDir, outFileName);
    const deliveredBytes = fs.readFileSync(deliveredSourceAbs);
    const deliveredSha = sha256OfBuffer(deliveredBytes);
    atomicWrite(outFileAbs, deliveredBytes, 0o644);

    const now = new Date().toISOString();
    cachedEntry = {
      item,
      raw_file: rawRel,
      ...(normalizedRel ? { normalized_file: normalizedRel } : {}),
      ...(trimmedNormalizedRel ? { trimmed_normalized_file: trimmedNormalizedRel } : {}),
      attribution_file: attribution.relPath,
      sha256: rawSha,
      ...(acoustic ? { acoustic } : {}),
      updated_at: now,
    };
    index.entries[item.id] = cachedEntry;

    fetchedItems.push({
      id: item.id,
      name: item.name,
      file: outFileName,
      file_path: outFileAbs,
      cache_file: deliveredSourceAbs,
      attribution_file: attribution.absPath,
      from_cache: fromCache,
      normalized: shouldNormalize,
      trimmed_silence: trimmed,
      applied_gain_db: appliedGainDb,
      license_short: item.license_short,
      attribution_required: item.attribution_required,
      attribution: item.attribution,
      source_url: item.source_url,
      author: item.author,
      sha256: deliveredSha,
      ...(acoustic ? { acoustic } : {}),
    });

    creditEntries.push({
      id: item.id,
      provider: item.provider,
      name: item.name,
      file: outFileName,
      license: item.license,
      license_short: item.license_short,
      author: item.author,
      source_url: item.source_url,
      attribution: item.attribution,
      attribution_required: item.attribution_required,
      normalized: shouldNormalize,
      trimmed_silence: trimmed,
      sha256: deliveredSha,
      duration_seconds: acoustic?.duration_seconds ?? item.duration_seconds,
      integrated_lufs: acoustic?.integrated_lufs ?? null,
      true_peak_dbtp: acoustic?.true_peak_dbtp ?? null,
      fetched_at: now,
    });
  }

  writeSfxCacheIndex(cacheDir, index);
  const creditsPath = upsertSfxCredits(outDir, creditEntries);

  return {
    out_dir: outDir,
    credits_path: creditsPath,
    license_policy: licensePolicy,
    items: fetchedItems,
  };
}

export interface InspectSfxFileOptions extends InspectSfxAudioOptions {
  toolchain?: Toolchain;
  env?: Record<string, string | undefined>;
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
