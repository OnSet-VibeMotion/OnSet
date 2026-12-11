import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeWavPcm16 } from '../baseassets';
import { removeTree } from '../fsutil';
import { analyzeInterleavedPcm16, computeRecommendedSfxGain, newToolchain } from '../mediaprobe';
import {
  buildFreesoundFilter,
  cacheIndexPath,
  type FetchLike,
  FreesoundApiKeyEnv,
  getSfx,
  getSfxProvider,
  getSfxProviderByPrefix,
  inspectSfxFile,
  isLicenseAllowedForDownload,
  isLicenseAllowedForSearch,
  listSfxProviders,
  normalizeLicenseShort,
  parseCanonicalSfxId,
  parseFreesoundPublicSearchHtml,
  parseFreesoundPublicSoundPage,
  parseLicenseFilter,
  readSfxCacheIndex,
  readSfxCredits,
  registerAcousticCue,
  registerSfxProvider,
  resolveAcousticQuery,
  resolveProxyUrl,
  resolveSfxCacheDir,
  SfxCacheAttributionFile,
  SfxCacheDirEnv,
  SfxLicenseError,
  SfxNetworkError,
  searchSfx,
  sfxCreditsPath,
  upsertSearchItemsInCache,
  withSfxResponse,
} from './index';

const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

const createdDirs: string[] = [];
function makeTempDir(prefix = 'onset-sfx-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!;
    if (fs.existsSync(dir)) removeTree(dir);
  }
});

/** 合成带前后静音、主能量段与自然衰减尾音的 48kHz 单声道测试 WAV（用于真实 FFmpeg 声学检测与规范化测试）。 */
function synthesizePaddedDecayWav(): Buffer {
  const sr = 48_000;
  const leadSamples = Math.round(sr * 0.35);
  const bodySamples = Math.round(sr * 0.6);
  const tailSamples = Math.round(sr * 0.5);
  const trailSamples = Math.round(sr * 0.45);
  const total = leadSamples + bodySamples + tailSamples + trailSamples;
  const ch = new Float64Array(total);
  const amp = 10 ** (-24 / 20);
  for (let i = 0; i < bodySamples; i++) {
    ch[leadSamples + i] = amp * Math.sin((2 * Math.PI * 520 * i) / sr);
  }
  for (let i = 0; i < tailSamples; i++) {
    const decay = Math.exp((-4.5 * i) / tailSamples);
    ch[leadSamples + bodySamples + i] = amp * decay * Math.sin((2 * Math.PI * 520 * (bodySamples + i)) / sr);
  }
  return encodeWavPcm16([ch], sr);
}

/** 合成短促平稳测试 WAV（0.4s，约 -20 dBFS）。 */
function synthesizeShortWav(): Buffer {
  const sr = 48_000;
  const frames = Math.round(sr * 0.4);
  const ch = new Float64Array(frames);
  const amp = 10 ** (-20 / 20);
  for (let i = 0; i < frames; i++) {
    ch[i] = amp * Math.sin((2 * Math.PI * 440 * i) / sr);
  }
  return encodeWavPcm16([ch], sr);
}

const SamplePublicSearchHtml = `
<!doctype html>
<html><body>
  <div class="bw-search__result">
    <div class="bw-player" data-sound-id="1001" data-title="Crisp Paper Page Turn" data-duration="0.82"
         data-mp3="/previews/1/1001_hq.mp3" data-ogg="/previews/1/1001_hq.ogg" data-username="paperartist"></div>
    <a href="/people/paperartist/sounds/1001/">Crisp Paper Page Turn</a>
    <a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0</a>
    <a href="/browse/tags/paper/">paper</a>
    <a href="/browse/tags/foley/">foley</a>
  </div>
  <div class="bw-search__result">
    <div class="bw-player" data-sound-id="1002" data-title="Glass Clink Attribution" data-duration="1.15"
         data-mp3="https://cdn.freesound.org/previews/1/1002_hq.mp3" data-username="glassmaker"></div>
    <a href="/people/glassmaker/sounds/1002/">Glass Clink Attribution</a>
    <a href="https://creativecommons.org/licenses/by/4.0/">Attribution 4.0</a>
  </div>
  <div class="bw-search__result">
    <div class="bw-player" data-sound-id="1003" data-title="NonCommercial Track" data-duration="1.5"
         data-mp3="https://cdn.freesound.org/previews/1/1003_hq.mp3" data-username="ncuser"></div>
    <a href="/people/ncuser/sounds/1003/">NonCommercial Track</a>
    <a href="https://creativecommons.org/licenses/by-nc/4.0/">CC-BY-NC</a>
  </div>
  <div class="bw-search__result">
    <div class="bw-player" data-sound-id="1004" data-title="Unlabeled Sound" data-duration="0.9"
         data-mp3="https://cdn.freesound.org/previews/1/1004_hq.mp3" data-username="mystery"></div>
    <a href="/people/mystery/sounds/1004/">Unlabeled Sound</a>
  </div>
</body></html>
`;

describe('sfx license hygiene, ID validation, taxonomy, and proxy resolution', () => {
  it('enforces strict cc0/by license parsing and never misclassifies NC or unknown licenses', () => {
    expect(parseLicenseFilter()).toBe('cc0');
    expect(parseLicenseFilter('CC0')).toBe('cc0');
    expect(parseLicenseFilter('by')).toBe('by');
    expect(parseLicenseFilter('CC-BY')).toBe('by');
    expect(parseLicenseFilter('cc0,by')).toBe('cc0,by');
    expect(parseLicenseFilter('CC-BY,CC0')).toBe('cc0,by');

    for (const bad of ['cc-by-nc', 'nc', 'any', 'all', 'sampling+', 'mit']) {
      expect(() => parseLicenseFilter(bad), bad).toThrow(SfxLicenseError);
    }

    expect(normalizeLicenseShort('https://creativecommons.org/publicdomain/zero/1.0/')).toBe('CC0');
    expect(normalizeLicenseShort('https://creativecommons.org/licenses/by/4.0/')).toBe('CC-BY');
    expect(normalizeLicenseShort('https://creativecommons.org/licenses/by-nc/4.0/')).toBe('CC-BY-NC');
    expect(normalizeLicenseShort('Attribution Noncommercial')).toBe('CC-BY-NC');
    expect(normalizeLicenseShort('https://creativecommons.org/licenses/sampling+/1.0/')).toBe('Sampling+');
    expect(normalizeLicenseShort('')).toBe('Unknown');
    expect(normalizeLicenseShort('All rights reserved')).toBe('Unknown');

    expect(isLicenseAllowedForSearch('CC0', 'cc0')).toBe(true);
    expect(isLicenseAllowedForSearch('CC-BY', 'cc0')).toBe(false);
    expect(isLicenseAllowedForSearch('CC-BY', 'by')).toBe(true);
    expect(isLicenseAllowedForSearch('CC-BY-NC', 'by')).toBe(false);
    expect(isLicenseAllowedForDownload('CC-BY', 'cc0')).toBe(false);
    expect(isLicenseAllowedForDownload('CC0', 'by')).toBe(true);
    expect(isLicenseAllowedForDownload('CC-BY', 'by')).toBe(true);
    expect(isLicenseAllowedForDownload('CC-BY-NC', 'by')).toBe(false);
    expect(isLicenseAllowedForDownload('Unknown', 'cc0,by')).toBe(false);
  });

  it('validates canonical IDs and rejects path traversal characters', () => {
    expect(parseCanonicalSfxId('fs:12345')).toEqual({
      provider: 'freesound',
      prefix: 'fs',
      provider_id: '12345',
      canonical: 'fs:12345',
      cache_key: 'fs-12345',
    });
    expect(parseCanonicalSfxId('67890').canonical).toBe('fs:67890');

    for (const bad of ['', '../etc', 'fs:../12', 'fs:abc', 'fs:12/34', 'fs:12\\34', 'badid']) {
      expect(() => parseCanonicalSfxId(bad), bad).toThrow();
    }
  });

  it('maps Chinese/English motion-graphics cues to clean English acoustic queries and duration bounds', () => {
    const paper = resolveAcousticQuery('纸张翻页');
    expect(paper.search_query).toBe('paper page turn rustle');
    expect(paper.matched?.category).toBe('paper');
    expect(paper.matched?.recommended_max_duration).toBe(2.0);

    const card = resolveAcousticQuery('卡片飞入');
    expect(card.search_query).toContain('whoosh');
    expect(card.matched?.recommended_min_duration).toBe(0.15);

    const zoom = resolveAcousticQuery('镜头推近');
    expect(zoom.search_query).toContain('whoosh');

    const typing = resolveAcousticQuery('键盘敲击');
    expect(typing.search_query).toContain('keyboard');

    const toggle = resolveAcousticQuery('开关点击');
    expect(toggle.search_query).toContain('click');

    // 带修饰语的中文子串匹配
    const modified = resolveAcousticQuery('轻柔的纸张翻页声');
    expect(modified.matched?.cue).toBe('纸张翻页');

    // 未命中词表时原样透传
    const passthrough = resolveAcousticQuery('vintage projector hum');
    expect(passthrough.search_query).toBe('vintage projector hum');
    expect(passthrough.matched).toBeUndefined();

    // 支持运行时扩展注册
    registerAcousticCue({
      cue: '激光扫描',
      aliases: ['激光扫描', 'laser scan'],
      search_query: 'sci fi laser scanner beep',
      category: 'scifi',
      recommended_min_duration: 0.2,
      recommended_max_duration: 1.8,
    });
    expect(resolveAcousticQuery('激光扫描').search_query).toBe('sci fi laser scanner beep');
  });

  it('resolves proxy env vars with NO_PROXY awareness and exposes pluggable provider registry', () => {
    const env = {
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      HTTP_PROXY: 'http://127.0.0.1:7891',
      NO_PROXY: 'localhost,.internal.example',
    };
    expect(resolveProxyUrl('https://freesound.org/apiv2/search/text/', env)).toBe('http://127.0.0.1:7890');
    expect(resolveProxyUrl('http://example.com/a.mp3', env)).toBe('http://127.0.0.1:7891');
    expect(resolveProxyUrl('https://api.internal.example/v1', env)).toBe('');
    expect(resolveProxyUrl('https://localhost/test', env)).toBe('');

    expect(listSfxProviders()).toContain('freesound');
    expect(getSfxProvider('freesound').id).toBe('freesound');
    expect(getSfxProviderByPrefix('fs').id).toBe('freesound');
    expect(() => getSfxProvider('unknown-source')).toThrow(/未知音效提供方/);
    expect(() => getSfxProviderByPrefix('zz')).toThrow(/未知音效 ID 前缀/);

    // 前缀与另一提供方 ID 同名时，getSfxProviderByPrefix 必须严格按前缀路由，且拒绝重复前缀
    registerSfxProvider({
      id: 'cc',
      prefix: 'pa',
      async search() {
        return { mode: 'api', count: 0, results: [] };
      },
      async fetchItem() {
        throw new Error('not implemented');
      },
    });
    registerSfxProvider({
      id: 'other-cc0',
      prefix: 'cc',
      async search() {
        return { mode: 'api', count: 0, results: [] };
      },
      async fetchItem() {
        throw new Error('not implemented');
      },
    });
    expect(getSfxProvider('cc').id).toBe('cc');
    expect(getSfxProviderByPrefix('cc').id).toBe('other-cc0');
    expect(() =>
      registerSfxProvider({
        id: 'dup-prefix-provider',
        prefix: 'cc',
        async search() {
          return { mode: 'api', count: 0, results: [] };
        },
        async fetchItem() {
          throw new Error('not implemented');
        },
      }),
    ).toThrow(/已被提供方/);
  });
});

describe('Freesound dual-mode search (API v2 + public HTML parser) and cache index', () => {
  it('uses Freesound API v2 when FREESOUND_API_KEY is set, filters strictly to CC0, and persists index.json', async () => {
    const cacheDir = makeTempDir('onset-sfx-cache-');
    let capturedUrl = '';
    let capturedAuth = '';
    const mockFetch: FetchLike = async (input, init) => {
      capturedUrl = String(input);
      capturedAuth = new Headers(init?.headers).get('authorization') ?? '';
      return new Response(
        JSON.stringify({
          count: 3,
          results: [
            {
              id: 201,
              name: 'Paper Turn Clean',
              duration: 0.85,
              username: 'alice',
              license: 'https://creativecommons.org/publicdomain/zero/1.0/',
              url: 'https://freesound.org/people/alice/sounds/201/',
              tags: ['paper'],
              description: 'Clean paper rustle',
              previews: { 'preview-hq-mp3': 'https://cdn.freesound.org/previews/0/201_hq.mp3' },
            },
            {
              id: 202,
              name: 'Sneaky CC-BY Item',
              duration: 0.9,
              username: 'bob',
              license: 'https://creativecommons.org/licenses/by/4.0/',
              url: 'https://freesound.org/people/bob/sounds/202/',
              previews: { 'preview-hq-mp3': 'https://cdn.freesound.org/previews/0/202_hq.mp3' },
            },
            {
              id: 203,
              name: 'Sneaky NC Item',
              duration: 1.0,
              username: 'carol',
              license: 'https://creativecommons.org/licenses/by-nc/4.0/',
              url: 'https://freesound.org/people/carol/sounds/203/',
              previews: { 'preview-hq-mp3': 'https://cdn.freesound.org/previews/0/203_hq.mp3' },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const res = await searchSfx({
      query: '纸张翻页',
      limit: 8,
      maxDuration: 5,
      env: { [FreesoundApiKeyEnv]: 'test-key', [SfxCacheDirEnv]: cacheDir },
      fetch: mockFetch,
    });

    expect(res.mode).toBe('api');
    expect(res.license).toBe('cc0');
    expect(res.resolved_query).toBe('paper page turn rustle');
    expect(capturedAuth).toBe('Token test-key');
    const url = new URL(capturedUrl);
    expect(url.pathname).toBe('/apiv2/search/text/');
    expect(url.searchParams.get('filter')).toBe(
      buildFreesoundFilter({ license: 'cc0', minDuration: 0.2, maxDuration: 5 }),
    );
    // 即使服务端混入了 CC-BY 与 CC-BY-NC，默认 cc0 模式严格过滤后只保留 fs:201
    expect(res.results.map((r) => r.id)).toEqual(['fs:201']);
    expect(res.results[0].attribution_required).toBe(false);
    expect(res.cache_index_path).toBe(cacheIndexPath(cacheDir));

    const index = readSfxCacheIndex(cacheDir);
    expect(index.version).toBe(1);
    expect(index.entries['fs:201']?.item.name).toBe('Paper Turn Clean');
  });

  it('falls back to clean public Freesound HTML search when FREESOUND_API_KEY is absent and drops NC/unverified cards', async () => {
    const cacheDir = makeTempDir('onset-sfx-pub-');
    const parsedAll = parseFreesoundPublicSearchHtml(SamplePublicSearchHtml);
    expect(parsedAll.map((i) => [i.id, i.license_short])).toEqual([
      ['fs:1001', 'CC0'],
      ['fs:1002', 'CC-BY'],
      ['fs:1003', 'CC-BY-NC'],
      ['fs:1004', 'Unknown'],
    ]);
    expect(parsedAll[0].preview_url).toBe('https://freesound.org/previews/1/1001_hq.mp3');

    const mockFetch: FetchLike = async () =>
      new Response(SamplePublicSearchHtml, { status: 200, headers: { 'content-type': 'text/html' } });

    const cc0Res = await searchSfx({
      query: 'paper page turn',
      env: { [SfxCacheDirEnv]: cacheDir },
      fetch: mockFetch,
    });
    expect(cc0Res.mode).toBe('public');
    expect(cc0Res.results.map((r) => r.id)).toEqual(['fs:1001']);

    const byRes = await searchSfx({
      query: 'glass clink',
      license: 'by',
      env: { [SfxCacheDirEnv]: cacheDir },
      fetch: mockFetch,
    });
    expect(byRes.mode).toBe('public');
    expect(byRes.results.map((r) => r.id)).toEqual(['fs:1002']);
    expect(byRes.results[0].attribution_required).toBe(true);

    // 单页解析严格从主音效专用许可区（rel="license"）提取，绝不被描述里的参考 CC0 链接欺骗
    const singleHtml = `<html><head>
      <meta property="og:title" content="Rain Ambience by rainmaker" />
      <meta property="og:audio" content="https://cdn.freesound.org/previews/5/5050_hq.mp3" />
    </head><body>
      <a href="/people/rainmaker/sounds/5050/">Rain Ambience</a>
      <a rel="license" href="https://creativecommons.org/publicdomain/zero/1.0/">CC0</a>
    </body></html>`;
    const single = parseFreesoundPublicSoundPage(singleHtml, '5050');
    expect(single.id).toBe('fs:5050');
    expect(single.license_short).toBe('CC0');
    expect(single.author).toBe('rainmaker');
    expect(single.preview_url).toBe('https://cdn.freesound.org/previews/5/5050_hq.mp3');

    // 回归：文件名含 "CC0" 但无独立许可字段，或同卡许可冲突，一律判 Unknown；详情页描述里夹带参考 CC0 链接不得覆盖主许可
    const spoofedSearchHtml = `
      <div class="bw-search__result">
        <div class="bw-player" data-sound-id="2001" data-title="My CC0 Pack (actually BY)" data-duration="1.0"
             data-mp3="https://cdn.freesound.org/previews/2/2001_hq.mp3" data-username="spoofer"></div>
        <a href="/people/spoofer/sounds/2001/">My CC0 Pack (actually BY)</a>
      </div>
      <div class="bw-search__result">
        <div class="bw-player" data-sound-id="2002" data-title="Conflicting License" data-duration="1.0"
             data-mp3="https://cdn.freesound.org/previews/2/2002_hq.mp3" data-username="conflicter"></div>
        <a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0</a>
        <a href="https://creativecommons.org/licenses/by/4.0/">CC-BY</a>
      </div>
      <div class="bw-search__result">
        <div class="bw-player" data-sound-id="2003" data-title="Title Attr CC0" data-duration="0.8"
             data-mp3="https://cdn.freesound.org/previews/2/2003_hq.mp3" data-username="realcc0"></div>
        <span title="License: Creative Commons 0"></span>
      </div>`;
    const spoofed = parseFreesoundPublicSearchHtml(spoofedSearchHtml);
    expect(spoofed.map((i) => [i.id, i.license_short])).toEqual([
      ['fs:2001', 'Unknown'],
      ['fs:2002', 'Unknown'],
      ['fs:2003', 'CC0'],
    ]);

    const detailWithRefLink = `<html><head>
      <meta property="og:title" content="Main NC Sound by artist" />
      <meta property="og:audio" content="https://cdn.freesound.org/previews/5/5051_hq.mp3" />
    </head><body>
      <div class="description">Inspired by <a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0 sample</a></div>
      <div id="sound_license"><a rel="license" href="https://creativecommons.org/licenses/by-nc/4.0/">BY-NC</a></div>
    </body></html>`;
    expect(parseFreesoundPublicSoundPage(detailWithRefLink, '5051').license_short).toBe('CC-BY-NC');
  });

  it('keeps timeout and abort active until response body consumption finishes', async () => {
    const stalledFetch: FetchLike = async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          // 故意不 close，模拟服务端发送响应头与首包后卡死
        },
      });
      return new Response(stream, { status: 200 });
    };
    await expect(
      withSfxResponse(
        'https://freesound.org/test',
        { fetch: stalledFetch, timeoutMs: 120, context: '卡死正文测试' },
        async (res) => await res.text(),
      ),
    ).rejects.toMatchObject({ name: 'SfxNetworkError', code: 'timeout' });
  });

  it('surfaces clear offline and rate-limit errors without crashing builds', async () => {
    const cacheDir = makeTempDir('onset-sfx-err-');
    const offlineFetch: FetchLike = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(
      searchSfx({ query: 'whoosh', env: { [SfxCacheDirEnv]: cacheDir }, fetch: offlineFetch }),
    ).rejects.toThrow(SfxNetworkError);
    await expect(
      searchSfx({ query: 'whoosh', env: { [SfxCacheDirEnv]: cacheDir }, fetch: offlineFetch }),
    ).rejects.toThrow(/sfx_render_events/);

    const rateLimitFetch: FetchLike = async () =>
      new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '12' } });
    await expect(
      searchSfx({ query: 'whoosh', env: { [SfxCacheDirEnv]: cacheDir }, fetch: rateLimitFetch }),
    ).rejects.toThrow(/429[\s\S]*12/);
  });
});

describe('sfx get: caching, strict license guard, credits ledger, and path safety', () => {
  it('downloads once, writes attribution.json + sfx-credits.json, and reuses local cache offline across projects', async () => {
    const cacheDir = makeTempDir('onset-sfx-cache-');
    const outDirA = makeTempDir('onset-sfx-out-a-');
    const outDirB = makeTempDir('onset-sfx-out-b-');
    const wavBytes = synthesizeShortWav();
    let fetchCount = 0;

    upsertSearchItemsInCache(cacheDir, [
      {
        id: 'fs:3001',
        provider: 'freesound',
        provider_id: '3001',
        name: 'Soft Switch Click',
        duration_seconds: 0.4,
        author: 'ui_craft',
        license: 'https://creativecommons.org/publicdomain/zero/1.0/',
        license_short: 'CC0',
        attribution: '"Soft Switch Click" by ui_craft (CC0) - https://freesound.org/people/ui_craft/sounds/3001/',
        attribution_required: false,
        source_url: 'https://freesound.org/people/ui_craft/sounds/3001/',
        preview_url: 'https://cdn.freesound.org/previews/3/3001_hq.wav',
        tags: ['ui', 'click'],
        description: '',
      },
      {
        id: 'fs:3002',
        provider: 'freesound',
        provider_id: '3002',
        name: 'Glass Bell BY',
        duration_seconds: 0.4,
        author: 'bellmaker',
        license: 'https://creativecommons.org/licenses/by/4.0/',
        license_short: 'CC-BY',
        attribution: '"Glass Bell BY" by bellmaker (CC-BY) - https://freesound.org/people/bellmaker/sounds/3002/',
        attribution_required: true,
        source_url: 'https://freesound.org/people/bellmaker/sounds/3002/',
        preview_url: 'https://cdn.freesound.org/previews/3/3002_hq.wav',
        tags: ['glass'],
        description: '',
      },
    ]);

    const mockFetch: FetchLike = async () => {
      fetchCount++;
      return new Response(new Uint8Array(wavBytes), { status: 200, headers: { 'content-type': 'audio/wav' } });
    };

    // 默认 cc0 严禁静默下载 CC-BY 音效
    await expect(getSfx({ ids: ['fs:3002'], outDir: outDirA, cacheDir, fetch: mockFetch })).rejects.toThrow(
      SfxLicenseError,
    );
    expect(fetchCount).toBe(0);

    // CC0 下载成功并写入缓存 attribution.json 与目标 sfx-credits.json
    const first = await getSfx({ ids: ['fs:3001'], outDir: outDirA, cacheDir, fetch: mockFetch });
    expect(fetchCount).toBe(1);
    expect(first.items).toHaveLength(1);
    expect(first.items[0].from_cache).toBe(false);
    expect(fs.existsSync(first.items[0].file_path)).toBe(true);
    expect(fs.existsSync(first.items[0].attribution_file)).toBe(true);
    expect(path.basename(first.items[0].attribution_file)).toBe(SfxCacheAttributionFile);
    expect(fs.existsSync(sfxCreditsPath(outDirA))).toBe(true);
    expect(readSfxCredits(outDirA).entries[0].license_short).toBe('CC0');

    // 第二次跨项目获取命中本地缓存，离线 0 网络请求
    const offlineFetch: FetchLike = async () => {
      throw new Error('should not touch network on cache hit');
    };
    const second = await getSfx({ ids: ['3001'], outDir: outDirB, cacheDir, fetch: offlineFetch });
    expect(second.items[0].from_cache).toBe(true);
    expect(fs.existsSync(second.items[0].file_path)).toBe(true);

    // 显式传 license: 'by' 时允许下载 CC-BY，并自动保存 attribution_required: true
    const byRes = await getSfx({ ids: ['fs:3002'], outDir: outDirB, license: 'by', cacheDir, fetch: mockFetch });
    expect(byRes.items[0].license_short).toBe('CC-BY');
    expect(byRes.items[0].attribution_required).toBe(true);
    const cacheAttr = JSON.parse(fs.readFileSync(byRes.items[0].attribution_file, 'utf8'));
    expect(cacheAttr.attribution_required).toBe(true);
    expect(cacheAttr.author).toBe('bellmaker');
    const creditsB = readSfxCredits(outDirB);
    expect(creditsB.entries.map((e) => e.id)).toEqual(['fs:3001', 'fs:3002']);
    expect(creditsB.entries[1].attribution_required).toBe(true);

    // 回归：批次后续条目失败时，先前已交付到目标目录的 CC-BY 音频仍已写入 sfx-credits.json
    const outDirPartial = makeTempDir('onset-sfx-partial-');
    await expect(
      getSfx({
        ids: ['fs:3002', 'fs:bad-id'],
        outDir: outDirPartial,
        license: 'by',
        cacheDir,
        fetch: offlineFetch,
      }),
    ).rejects.toThrow();
    const partialCredits = readSfxCredits(outDirPartial);
    expect(partialCredits.entries.map((e) => e.id)).toEqual(['fs:3002']);
    expect(partialCredits.entries[0].attribution_required).toBe(true);
  });

  it('rejects symlink output dirs, traversal names, and oversized audio streams', async () => {
    const cacheDir = makeTempDir('onset-sfx-sec-cache-');
    const outside = makeTempDir('onset-sfx-outside-');
    const parent = makeTempDir('onset-sfx-parent-');
    const symOut = path.join(parent, 'sym-out');
    fs.symlinkSync(outside, symOut, process.platform === 'win32' ? 'junction' : 'dir');

    upsertSearchItemsInCache(cacheDir, [
      {
        id: 'fs:4001',
        provider: 'freesound',
        provider_id: '4001',
        name: 'Huge Stream',
        duration_seconds: 1.0,
        author: 'u',
        license: 'https://creativecommons.org/publicdomain/zero/1.0/',
        license_short: 'CC0',
        attribution: '"Huge Stream" by u (CC0) - https://freesound.org/s/4001/',
        attribution_required: false,
        source_url: 'https://freesound.org/s/4001/',
        preview_url: 'https://cdn.freesound.org/previews/4/4001_hq.wav',
        tags: [],
        description: '',
      },
    ]);

    await expect(getSfx({ ids: ['fs:4001'], outDir: symOut, cacheDir })).rejects.toThrow(/符号链接/);

    const safeOut = makeTempDir('onset-sfx-safe-');
    const hugeFetch: FetchLike = async () =>
      new Response(new Uint8Array(256), { status: 200, headers: { 'content-type': 'audio/wav' } });
    await expect(
      getSfx({ ids: ['fs:4001'], outDir: safeOut, cacheDir, fetch: hugeFetch, maxBytes: 128 }),
    ).rejects.toThrow(/超过上限/);

    const tinyWav = synthesizeShortWav();
    const okFetch: FetchLike = async () =>
      new Response(new Uint8Array(tinyWav), { status: 200, headers: { 'content-type': 'audio/wav' } });
    await expect(
      getSfx({ ids: ['fs:4001'], outDir: safeOut, cacheDir, name: '../evil', fetch: okFetch }),
    ).rejects.toThrow(/路径穿越/);

    // resolveSfxCacheDir respects XDG_DATA_HOME
    expect(resolveSfxCacheDir({ env: { XDG_DATA_HOME: '/tmp/xdg-test' } })).toBe(
      path.join('/tmp/xdg-test', 'onset', 'cache', 'sfx'),
    );
  });
});

describe('pure PCM acoustic helpers and real FFmpeg inspection + -14 LUFS normalization', () => {
  it('computes silence bounds, tail decay profile, and safe gain deterministically on PCM', () => {
    const sr = 48_000;
    const pcm = Buffer.alloc(sr * 2 * 2); // 1s stereo silent
    const silent = analyzeInterleavedPcm16(pcm, sr, 2, -45);
    expect(silent.tail.character).toBe('silent');
    expect(silent.silence.trim_recommended).toBe(false);
    expect(computeRecommendedSfxGain(silent.rms_db, null, silent.sample_peak_db)).toBe(0);

    // 峰值安全夹取：输入 -28 LUFS / 峰值 -3 dBTP，拉到 -14 LUFS 原需 +14 dB，但必须夹取到 ≤ +2.0 dB
    const clamped = computeRecommendedSfxGain(-28, -28, -3.0, -14, -1.0);
    expect(clamped).toBeLessThanOrEqual(2.0);
    expect(-3.0 + clamped).toBeLessThanOrEqual(-1.0);
  });

  it.skipIf(!hasFfmpeg)(
    'inspects silence/tail/loudness and normalizes+trims SFX to 48kHz stereo WAV via mediaprobe',
    async () => {
      const workDir = makeTempDir('onset-sfx-ffmpeg-');
      const cacheDir = makeTempDir('onset-sfx-ffmpeg-cache-');
      const outDir = makeTempDir('onset-sfx-ffmpeg-out-');
      const fixtureWav = path.join(workDir, 'padded-decay.wav');
      const wavBytes = synthesizePaddedDecayWav();
      fs.writeFileSync(fixtureWav, wavBytes);

      const tc = newToolchain(process.env as Record<string, string>);
      const inspected = inspectSfxFile(fixtureWav, { toolchain: tc });
      expect(inspected.duration_seconds).toBeCloseTo(1.9, 1);
      expect(inspected.sample_rate).toBe(48_000);
      expect(inspected.silence.leading_silence_seconds).toBeGreaterThan(0.3);
      expect(inspected.silence.trailing_silence_seconds).toBeGreaterThan(0.4);
      expect(inspected.silence.trim_recommended).toBe(true);
      expect(inspected.tail.segments).toHaveLength(4);
      expect(inspected.tail.decay_db_per_second).toBeGreaterThan(5);
      expect(inspected.tail.character).toBe('clean-decay');

      upsertSearchItemsInCache(cacheDir, [
        {
          id: 'fs:5001',
          provider: 'freesound',
          provider_id: '5001',
          name: 'Padded Paper Whoosh',
          duration_seconds: 1.9,
          author: 'foley_lab',
          license: 'https://creativecommons.org/publicdomain/zero/1.0/',
          license_short: 'CC0',
          attribution: '"Padded Paper Whoosh" by foley_lab (CC0) - https://freesound.org/s/5001/',
          attribution_required: false,
          source_url: 'https://freesound.org/s/5001/',
          preview_url: 'https://cdn.freesound.org/previews/5/5001_hq.wav',
          tags: ['paper', 'whoosh'],
          description: '',
        },
      ]);

      const mockFetch: FetchLike = async () =>
        new Response(new Uint8Array(wavBytes), { status: 200, headers: { 'content-type': 'audio/wav' } });

      const got = await getSfx({
        ids: ['fs:5001'],
        outDir,
        normalize: true,
        trimSilence: true,
        cacheDir,
        toolchain: tc,
        fetch: mockFetch,
      });

      const item = got.items[0];
      expect(item.normalized).toBe(true);
      expect(item.trimmed_silence).toBe(true);
      expect(item.file.endsWith('.wav')).toBe(true);
      expect(item.acoustic).toBeDefined();
      expect(item.acoustic!.sample_rate).toBe(48_000);
      expect(item.acoustic!.channels).toBe(2);
      expect(item.acoustic!.duration_seconds).toBeLessThan(inspected.duration_seconds - 0.5);
      expect(item.acoustic!.true_peak_dbtp).toBeLessThanOrEqual(-0.9);
      if (item.acoustic!.integrated_lufs !== null) {
        expect(item.acoustic!.integrated_lufs).toBeGreaterThan(-18);
        expect(item.acoustic!.integrated_lufs).toBeLessThan(-10);
      }

      // 再次获取复用已规范化缓存（0 网络请求）
      const outDir2 = makeTempDir('onset-sfx-ffmpeg-out2-');
      const reused = await getSfx({
        ids: ['fs:5001'],
        outDir: outDir2,
        normalize: true,
        trimSilence: true,
        cacheDir,
        toolchain: tc,
        fetch: async () => {
          throw new Error('must reuse cached normalized wav');
        },
      });
      expect(reused.items[0].from_cache).toBe(true);
      expect(fs.existsSync(reused.items[0].file_path)).toBe(true);

      // 回归：不同 targetLufs 配置必须按完整配置隔离缓存文件，绝不互相污染或错误复用
      const outCustom = makeTempDir('onset-sfx-ffmpeg-custom-');
      const customLufs = await getSfx({
        ids: ['fs:5001'],
        outDir: outCustom,
        normalize: true,
        targetLufs: -24,
        cacheDir,
        toolchain: tc,
        fetch: async () => {
          throw new Error('must reuse raw cache');
        },
      });
      const outDefault = makeTempDir('onset-sfx-ffmpeg-default-');
      const defaultLufs = await getSfx({
        ids: ['fs:5001'],
        outDir: outDefault,
        normalize: true,
        cacheDir,
        toolchain: tc,
        fetch: async () => {
          throw new Error('must reuse raw cache');
        },
      });
      expect(customLufs.items[0].cache_file).not.toBe(defaultLufs.items[0].cache_file);
      expect(defaultLufs.items[0].acoustic!.integrated_lufs!).toBeGreaterThan(
        customLufs.items[0].acoustic!.integrated_lufs! + 3,
      );
    },
  );
});
