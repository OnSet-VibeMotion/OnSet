/**
 * Freesound 音效提供方（双模式纯 Node 实现）：
 * - 当配置了 FREESOUND_API_KEY 时，优先走官方 Freesound API v2（JSON）；
 * - 未配置 API Key 时，优雅降级到 Freesound 公开网页检索与预览元数据解析；
 * - 两条路径均在解析后二次强校验许可证（cc0 / by / cc0,by）与时长区间，绝不放行未确认许可或非商用音频。
 */
import {
  FreesoundPublicBaseUrl,
  parseFreesoundPublicSearchHtml,
  parseFreesoundPublicSoundPage,
} from './freesound_public';
import { withSfxResponse } from './network';
import {
  canonicalSfxId,
  DefaultSfxSearchTimeoutMs,
  FreesoundApiKeyEnv,
  formatAttribution,
  isLicenseAllowedForSearch,
  normalizeLicenseShort,
  type SfxItem,
  type SfxLicenseFilter,
  SfxNetworkError,
  type SfxProvider,
  type SfxProviderFetchRequest,
  type SfxProviderSearchRequest,
  type SfxProviderSearchResponse,
  type SfxSort,
} from './types';

export { FreesoundPublicBaseUrl, parseFreesoundPublicSearchHtml, parseFreesoundPublicSoundPage };

export const FreesoundApiBaseUrl = 'https://freesound.org/apiv2';

const ApiSearchFields =
  'id,name,tags,description,duration,username,license,url,previews,download,type,filesize,samplerate,channels';
const PublicUserAgent = 'OnSet-SFX/1.0 (+https://github.com/OnSet-VibeMotion/OnSet)';

function resolveOptionalApiKey(apiKey?: string, env?: Record<string, string | undefined>): string {
  const fromOpt = apiKey?.trim();
  if (fromOpt) return fromOpt;
  const src = env ?? process.env;
  return (src[FreesoundApiKeyEnv] ?? '').trim();
}

export function buildFreesoundFilter(opts: {
  license: SfxLicenseFilter;
  minDuration?: number;
  maxDuration?: number;
}): string {
  const clauses: string[] = [];
  const hasMin = opts.minDuration !== undefined && Number.isFinite(opts.minDuration) && opts.minDuration > 0;
  const hasMax = opts.maxDuration !== undefined && Number.isFinite(opts.maxDuration) && opts.maxDuration > 0;
  if (hasMin && hasMax && opts.minDuration! > opts.maxDuration!) {
    throw new Error(`无效时长范围：min_duration（${opts.minDuration}）大于 max_duration（${opts.maxDuration}）`);
  }
  if (hasMin || hasMax) {
    clauses.push(`duration:[${hasMin ? String(opts.minDuration) : '*'} TO ${hasMax ? String(opts.maxDuration) : '*'}]`);
  }
  if (opts.license === 'cc0') {
    clauses.push('license:"Creative Commons 0"');
  } else if (opts.license === 'by') {
    clauses.push('license:"Attribution"');
  } else {
    clauses.push('(license:"Creative Commons 0" OR license:"Attribution")');
  }
  return clauses.join(' ');
}

function mapPublicSort(sort: SfxSort): string {
  switch (sort) {
    case 'duration_asc':
      return 'duration_asc';
    case 'duration_desc':
      return 'duration_desc';
    case 'downloads_desc':
      return 'downloads_desc';
    case 'rating_desc':
      return 'rating_desc';
    case 'created_desc':
      return 'created_desc';
    case 'created_asc':
      return 'created_asc';
    default:
      return 'score';
  }
}

interface RawApiSound {
  id?: unknown;
  name?: unknown;
  duration?: unknown;
  username?: unknown;
  license?: unknown;
  url?: unknown;
  tags?: unknown;
  description?: unknown;
  download?: unknown;
  previews?: Record<string, unknown>;
}

function normalizeApiItem(raw: RawApiSound): SfxItem | null {
  const numId = Number(raw.id);
  if (!Number.isSafeInteger(numId) || numId <= 0) return null;
  const providerId = String(numId);
  const license = typeof raw.license === 'string' ? raw.license.trim() : '';
  const licenseShort = normalizeLicenseShort(license);
  const previews = raw.previews && typeof raw.previews === 'object' ? raw.previews : {};
  const strOrUndef = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const previewHqMp3 = strOrUndef(previews['preview-hq-mp3']);
  const previewHqOgg = strOrUndef(previews['preview-hq-ogg']);
  const previewLqMp3 = strOrUndef(previews['preview-lq-mp3']);
  const previewUrl = previewHqMp3 ?? previewHqOgg ?? previewLqMp3 ?? '';
  if (!previewUrl) return null;

  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `sound-${providerId}`;
  const author = typeof raw.username === 'string' && raw.username.trim() ? raw.username.trim() : 'unknown';
  const sourceUrl =
    typeof raw.url === 'string' && raw.url.trim()
      ? raw.url.trim()
      : `${FreesoundPublicBaseUrl}/people/${encodeURIComponent(author)}/sounds/${providerId}/`;
  const duration = typeof raw.duration === 'number' && Number.isFinite(raw.duration) ? raw.duration : 0;

  return {
    id: canonicalSfxId('fs', providerId),
    provider: 'freesound',
    provider_id: providerId,
    name,
    duration_seconds: Math.round(duration * 1000) / 1000,
    author,
    license,
    license_short: licenseShort,
    attribution: formatAttribution({ name, author, license_short: licenseShort, source_url: sourceUrl }),
    attribution_required: licenseShort === 'CC-BY',
    source_url: sourceUrl,
    preview_url: previewUrl,
    ...(previewHqMp3 ? { preview_hq_mp3: previewHqMp3 } : {}),
    ...(previewHqOgg ? { preview_hq_ogg: previewHqOgg } : {}),
    ...(previewLqMp3 ? { preview_lq_mp3: previewLqMp3 } : {}),
    ...(strOrUndef(raw.download) ? { download_url: strOrUndef(raw.download) } : {}),
    tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t)) : [],
    description: typeof raw.description === 'string' ? raw.description : '',
  };
}

function filterCompliantItems(
  items: SfxItem[],
  license: SfxLicenseFilter,
  minDuration?: number,
  maxDuration?: number,
): SfxItem[] {
  return items.filter((item) => {
    if (!isLicenseAllowedForSearch(item.license_short, license)) return false;
    if (minDuration !== undefined && Number.isFinite(minDuration) && minDuration > 0 && item.duration_seconds > 0) {
      if (item.duration_seconds < minDuration - 0.05) return false;
    }
    if (maxDuration !== undefined && Number.isFinite(maxDuration) && maxDuration > 0 && item.duration_seconds > 0) {
      if (item.duration_seconds > maxDuration + 0.05) return false;
    }
    return true;
  });
}

function handleHttpFailure(res: Response, context: string): never {
  if (res.status === 401 || res.status === 403) {
    throw new SfxNetworkError(
      `${context}鉴权失败（HTTP ${res.status}）：请检查 ${FreesoundApiKeyEnv} 是否有效，或移除后改用公开检索模式。`,
      'auth',
    );
  }
  if (res.status === 429) {
    const retry = res.headers.get('retry-after');
    const retryHint = retry ? `（建议 ${retry} 秒后重试）` : '';
    throw new SfxNetworkError(
      `${context}触发 Freesound 速率限制（HTTP 429）${retryHint}；离线期间可先使用片场内置程序化拟音 sfx_render_events。`,
      'rate_limit',
    );
  }
  throw new SfxNetworkError(`${context}失败（HTTP ${res.status} ${res.statusText}）`, 'http');
}

export const freesoundProvider: SfxProvider = {
  id: 'freesound',
  prefix: 'fs',

  async search(req: SfxProviderSearchRequest): Promise<SfxProviderSearchResponse> {
    const apiKey = resolveOptionalApiKey(req.apiKey, req.env);
    const filter = buildFreesoundFilter({
      license: req.license,
      minDuration: req.minDuration,
      maxDuration: req.maxDuration,
    });
    const timeoutMs = req.timeoutMs ?? DefaultSfxSearchTimeoutMs;

    if (apiKey) {
      const base = (req.baseUrl ?? FreesoundApiBaseUrl).replace(/\/+$/, '');
      const params = new URLSearchParams({
        query: req.query,
        fields: ApiSearchFields,
        page_size: String(req.limit),
        page: String(req.page),
        filter,
        sort: req.sort,
      });
      const raw = await withSfxResponse(
        `${base}/search/text/?${params.toString()}`,
        {
          fetch: req.fetch,
          env: req.env,
          headers: { Authorization: `Token ${apiKey}`, Accept: 'application/json' },
          timeoutMs,
          signal: req.signal,
          context: 'Freesound API 音效检索',
        },
        async (res) => {
          if (!res.ok) handleHttpFailure(res, 'Freesound API 音效检索');
          return (await res.json()) as { count?: unknown; results?: unknown };
        },
      );
      const parsed = Array.isArray(raw?.results)
        ? raw.results.map((r) => normalizeApiItem(r as RawApiSound)).filter((v): v is SfxItem => v !== null)
        : [];
      const compliant = filterCompliantItems(parsed, req.license, req.minDuration, req.maxDuration).slice(0, req.limit);
      const count = typeof raw?.count === 'number' && Number.isFinite(raw.count) ? raw.count : compliant.length;
      return { mode: 'api', count, results: compliant };
    }

    const publicBase = (req.publicBaseUrl ?? FreesoundPublicBaseUrl).replace(/\/+$/, '');
    const params = new URLSearchParams({
      q: req.query,
      f: filter,
      s: mapPublicSort(req.sort),
      page: String(req.page),
    });
    const html = await withSfxResponse(
      `${publicBase}/search/?${params.toString()}`,
      {
        fetch: req.fetch,
        env: req.env,
        headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': PublicUserAgent },
        timeoutMs,
        signal: req.signal,
        context: 'Freesound 公开音效检索',
      },
      async (res) => {
        if (!res.ok) handleHttpFailure(res, 'Freesound 公开音效检索');
        return await res.text();
      },
    );
    const parsed = parseFreesoundPublicSearchHtml(html, publicBase);
    const compliant = filterCompliantItems(parsed, req.license, req.minDuration, req.maxDuration).slice(0, req.limit);
    return { mode: 'public', count: compliant.length, results: compliant };
  },

  async fetchItem(req: SfxProviderFetchRequest): Promise<SfxItem> {
    const apiKey = resolveOptionalApiKey(req.apiKey, req.env);
    const timeoutMs = req.timeoutMs ?? DefaultSfxSearchTimeoutMs;
    if (apiKey) {
      const base = (req.baseUrl ?? FreesoundApiBaseUrl).replace(/\/+$/, '');
      const params = new URLSearchParams({ fields: ApiSearchFields });
      const raw = await withSfxResponse(
        `${base}/sounds/${req.providerId}/?${params.toString()}`,
        {
          fetch: req.fetch,
          env: req.env,
          headers: { Authorization: `Token ${apiKey}`, Accept: 'application/json' },
          timeoutMs,
          signal: req.signal,
          context: `Freesound API 获取音效 #${req.providerId}`,
        },
        async (res) => {
          if (!res.ok) handleHttpFailure(res, `Freesound API 获取音效 #${req.providerId}`);
          return (await res.json()) as RawApiSound;
        },
      );
      const item = normalizeApiItem(raw);
      if (!item) throw new SfxNetworkError(`Freesound API 返回了无效的音效数据（#${req.providerId}）`, 'parse');
      return item;
    }

    const publicBase = (req.publicBaseUrl ?? FreesoundPublicBaseUrl).replace(/\/+$/, '');
    const html = await withSfxResponse(
      `${publicBase}/s/${req.providerId}/`,
      {
        fetch: req.fetch,
        env: req.env,
        headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': PublicUserAgent },
        timeoutMs,
        signal: req.signal,
        context: `Freesound 公开页面获取音效 #${req.providerId}`,
      },
      async (res) => {
        if (!res.ok) handleHttpFailure(res, `Freesound 公开页面获取音效 #${req.providerId}`);
        return await res.text();
      },
    );
    return parseFreesoundPublicSoundPage(html, req.providerId, publicBase);
  },
};
