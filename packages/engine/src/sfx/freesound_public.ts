/**
 * Freesound 公开搜索页与单条音效页 HTML 元数据解析器：
 * - 搜索卡片仅从独立的许可证字段（license 链接、title="License: ..." 或专用许可图标类）确认许可，
 *   绝不扫描文件名（data-title）或自由正文；字段缺失或存在冲突时一律返回 Unknown；
 * - 单条详情页仅从主音效专用许可区（rel="license" 或主许可容器）读取许可，
 *   绝不用描述正文中的参考链接或全页首个 CC 链接替代。
 */
import {
  canonicalSfxId,
  formatAttribution,
  normalizeLicenseShort,
  type SfxItem,
  type SfxLicenseShort,
  SfxNetworkError,
} from './types';

export const FreesoundPublicBaseUrl = 'https://freesound.org';

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function readAttr(tag: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(tag);
  return m ? decodeHtmlEntities((m[1] ?? m[2] ?? '').trim()) : '';
}

interface LicenseCandidate {
  url: string;
  short: SfxLicenseShort;
}

function classifyLicenseSignal(raw: string): LicenseCandidate | null {
  const short = normalizeLicenseShort(raw);
  if (short === 'Unknown') return null;
  const trimmed = raw.trim();
  const url = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : short === 'CC0'
      ? 'https://creativecommons.org/publicdomain/zero/1.0/'
      : short === 'CC-BY'
        ? 'https://creativecommons.org/licenses/by/4.0/'
        : short === 'CC-BY-NC'
          ? 'https://creativecommons.org/licenses/by-nc/4.0/'
          : 'https://creativecommons.org/licenses/sampling+/1.0/';
  return { url, short };
}

function resolveUniqueCandidate(candidates: readonly LicenseCandidate[]): LicenseCandidate {
  if (candidates.length === 0) return { url: '', short: 'Unknown' };
  const distinct = new Map<SfxLicenseShort, LicenseCandidate>();
  for (const c of candidates) {
    if (!distinct.has(c.short)) distinct.set(c.short, c);
  }
  // 同一区块出现多个相互冲突的许可证信号时一律按 Unknown 保守拒绝。
  if (distinct.size !== 1) return { url: '', short: 'Unknown' };
  return [...distinct.values()][0]!;
}

/**
 * 仅从当前搜索卡片的独立许可证字段提取许可（不扫描 data-title、描述或普通文本）：
 * 1) `title="License: ..."` / `data-license="..."` 属性；
 * 2) `<a ... href="https://creativecommons.org/...">` 独立许可链接；
 * 3) Freesound 专用许可图标类 `bw-icon-cc-zero` / `bw-icon-cc-by` / `bw-icon-cc-nc` / `bw-icon-cc-sampling`。
 */
function detectCardLicense(snippet: string): LicenseCandidate {
  const candidates: LicenseCandidate[] = [];

  for (const m of snippet.matchAll(/\btitle\s*=\s*(?:"License:\s*([^"]+)"|'License:\s*([^']+)')/gi)) {
    const val = decodeHtmlEntities((m[1] ?? m[2] ?? '').trim());
    const hit = classifyLicenseSignal(val);
    if (hit) candidates.push(hit);
  }

  for (const m of snippet.matchAll(/\bdata-license\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const val = decodeHtmlEntities((m[1] ?? m[2] ?? '').trim());
    const hit = classifyLicenseSignal(val);
    if (hit) candidates.push(hit);
  }

  for (const m of snippet.matchAll(
    /<a\b[^>]*\bhref\s*=\s*["'](https?:\/\/creativecommons\.org\/[^"'<>]+)["'][^>]*>/gi,
  )) {
    const hit = classifyLicenseSignal(decodeHtmlEntities(m[1]));
    if (hit) candidates.push(hit);
  }

  for (const m of snippet.matchAll(/\bclass\s*=\s*["'][^"']*\b(bw-icon-cc-(?:zero|by|nc|sampling))\b[^"']*["']/gi)) {
    const cls = m[1].toLowerCase();
    if (cls === 'bw-icon-cc-nc')
      candidates.push({ url: 'https://creativecommons.org/licenses/by-nc/4.0/', short: 'CC-BY-NC' });
    else if (cls === 'bw-icon-cc-zero')
      candidates.push({ url: 'https://creativecommons.org/publicdomain/zero/1.0/', short: 'CC0' });
    else if (cls === 'bw-icon-cc-by')
      candidates.push({ url: 'https://creativecommons.org/licenses/by/4.0/', short: 'CC-BY' });
    else if (cls === 'bw-icon-cc-sampling')
      candidates.push({ url: 'https://creativecommons.org/licenses/sampling+/1.0/', short: 'Sampling+' });
  }

  return resolveUniqueCandidate(candidates);
}

/**
 * 仅从单条音效详情页的主音效许可区提取许可（绝不扫描描述正文或全页首个 CC 链接）：
 * 支持 Freesound 的 `rel="license"` 主许可锚点，或专用 `#sound_license` / `.bw-sound-page__license` 容器。
 */
function detectDetailPageLicense(html: string): LicenseCandidate {
  const candidates: LicenseCandidate[] = [];

  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const anchor = m[0];
    if (!/\brel\s*=\s*["'][^"']*\blicense\b[^"']*["']/i.test(anchor)) continue;
    const href = readAttr(anchor, 'href');
    if (!/^https?:\/\/creativecommons\.org\//i.test(href)) continue;
    const hit = classifyLicenseSignal(href);
    if (hit) candidates.push(hit);
  }
  if (candidates.length > 0) return resolveUniqueCandidate(candidates);

  const containerPatterns = [
    /<[^>]+id\s*=\s*["']sound_license["'][^>]*>[\s\S]{0,1200}?<\/(?:div|section|p|span)>/gi,
    /<[^>]+class\s*=\s*["'][^"']*\bbw-sound-page__license\b[^"']*["'][^>]*>[\s\S]{0,1200}?<\/(?:div|section|p|span)>/gi,
  ];
  for (const re of containerPatterns) {
    for (const m of html.matchAll(re)) {
      const hit = detectCardLicense(m[0]);
      if (hit.short !== 'Unknown') candidates.push(hit);
    }
  }
  return resolveUniqueCandidate(candidates);
}

function parseDurationSeconds(raw: string): number {
  const text = raw.trim();
  if (!text) return 0;
  const num = Number(text);
  if (Number.isFinite(num) && num >= 0) return Math.round(num * 1000) / 1000;
  const mmss = /^(\d+):(\d+(?:\.\d+)?)$/.exec(text);
  if (mmss) return Math.round((Number(mmss[1]) * 60 + Number(mmss[2])) * 1000) / 1000;
  return 0;
}

/**
 * 解析 Freesound 公开搜索页 HTML 中的音效卡片元数据（支持 bw-player 与经典卡片 DOM 结构）。
 */
export function parseFreesoundPublicSearchHtml(html: string, publicBaseUrl = FreesoundPublicBaseUrl): SfxItem[] {
  const base = publicBaseUrl.replace(/\/+$/, '');
  const playerRe = /<[^>]*\bclass="[^"]*\bbw-player\b[^"]*"[^>]*>/gi;
  const matches = [...html.matchAll(playerRe)];
  const items: SfxItem[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const tag = match[0];
    const startIdx = match.index ?? 0;
    const prevEnd = i > 0 ? (matches[i - 1].index ?? 0) + matches[i - 1][0].length : 0;
    const rawNextIdx =
      i + 1 < matches.length ? (matches[i + 1].index ?? html.length) : Math.min(html.length, startIdx + 4000);
    const nextCardMarker = html.indexOf('bw-search__result', startIdx + tag.length);
    const nextIdx = nextCardMarker > startIdx && nextCardMarker < rawNextIdx ? nextCardMarker : rawNextIdx;
    const forwardWindow = html.slice(startIdx, Math.min(nextIdx, startIdx + 3500));
    const prevCardMarker = html.lastIndexOf('bw-search__result', startIdx);
    const lookbackStart = prevCardMarker >= prevEnd ? prevCardMarker : i === 0 ? Math.max(0, startIdx - 400) : startIdx;
    const cardWindow = html.slice(lookbackStart, Math.min(nextIdx, startIdx + 3500));

    const resolveAssetUrl = (raw: string): string => {
      if (!raw) return '';
      try {
        return new URL(raw, `${base}/`).toString();
      } catch {
        return '';
      }
    };
    const mp3 = resolveAssetUrl(readAttr(tag, 'data-mp3'));
    const ogg = resolveAssetUrl(readAttr(tag, 'data-ogg'));
    const previewUrl = mp3 || ogg;
    if (!previewUrl) continue;

    let providerId = readAttr(tag, 'data-sound-id');
    const soundLink = /href="(\/people\/([^/"']+)\/sounds\/(\d+)\/)"/i.exec(cardWindow);
    if (!providerId && soundLink) providerId = soundLink[3];
    if (!providerId || !/^\d+$/.test(providerId) || seen.has(providerId)) continue;
    seen.add(providerId);

    const author =
      readAttr(tag, 'data-username') ||
      (soundLink ? decodeURIComponent(soundLink[2]) : '') ||
      (/href="\/people\/([^/"']+)\/"/i.exec(cardWindow)?.[1] ?? 'unknown');
    const title =
      readAttr(tag, 'data-title') ||
      (soundLink
        ? decodeHtmlEntities(
            new RegExp(`href="${soundLink[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>([^<]+)<`, 'i').exec(
              cardWindow,
            )?.[1] ?? '',
          ).trim()
        : '') ||
      `sound-${providerId}`;
    const duration = parseDurationSeconds(readAttr(tag, 'data-duration'));
    const forwardLicense = detectCardLicense(forwardWindow);
    const licenseInfo = forwardLicense.short !== 'Unknown' ? forwardLicense : detectCardLicense(cardWindow);
    const sourceUrl = soundLink
      ? `${base}${soundLink[1]}`
      : `${base}/people/${encodeURIComponent(author)}/sounds/${providerId}/`;

    const tags = [...cardWindow.matchAll(/href="\/browse\/tags\/([^/"']+)\/"/gi)].map((m) => decodeURIComponent(m[1]));

    items.push({
      id: canonicalSfxId('fs', providerId),
      provider: 'freesound',
      provider_id: providerId,
      name: title,
      duration_seconds: duration,
      author,
      license: licenseInfo.url,
      license_short: licenseInfo.short,
      attribution: formatAttribution({ name: title, author, license_short: licenseInfo.short, source_url: sourceUrl }),
      attribution_required: licenseInfo.short === 'CC-BY',
      source_url: sourceUrl,
      preview_url: previewUrl,
      ...(mp3 ? { preview_hq_mp3: mp3 } : {}),
      ...(ogg ? { preview_hq_ogg: ogg } : {}),
      tags: [...new Set(tags)],
      description: '',
    });
  }
  return items;
}

/**
 * 解析 Freesound 单条公开音效页（/s/<id>/）的预览音频、作者、时长与主音效许可证元数据。
 * 许可证严格取自详情页主音效专用许可区（rel="license" / #sound_license / .bw-sound-page__license）。
 */
export function parseFreesoundPublicSoundPage(
  html: string,
  providerId: string,
  publicBaseUrl = FreesoundPublicBaseUrl,
): SfxItem {
  const fromCard = parseFreesoundPublicSearchHtml(html, publicBaseUrl).find((it) => it.provider_id === providerId);
  const base = publicBaseUrl.replace(/\/+$/, '');
  const ogAudio =
    /<meta[^>]+property="og:audio"[^>]+content="([^"]+)"/i.exec(html)?.[1] ??
    /<meta[^>]+content="([^"]+)"[^>]+property="og:audio"/i.exec(html)?.[1] ??
    fromCard?.preview_url ??
    '';
  const previewUrl = decodeHtmlEntities(ogAudio.trim());
  if (!previewUrl) {
    throw new SfxNetworkError(`无法从 Freesound 公开页面解析音效 #${providerId} 的预览地址`, 'parse');
  }

  const ogTitle =
    /<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(html)?.[1] ??
    /<title>([^<]+)<\/title>/i.exec(html)?.[1] ??
    fromCard?.name ??
    `sound-${providerId}`;
  const cleanTitle = decodeHtmlEntities(ogTitle)
    .replace(/\s+by\s+.+$/i, '')
    .replace(/\s*-\s*Freesound.*$/i, '')
    .trim();
  const soundLink = /href="(\/people\/([^/"']+)\/sounds\/(\d+)\/)"/i.exec(html);
  const author =
    fromCard?.author && fromCard.author !== 'unknown'
      ? fromCard.author
      : soundLink
        ? decodeURIComponent(soundLink[2])
        : 'unknown';
  const licenseInfo = detectDetailPageLicense(html);
  const sourceUrl = soundLink ? `${base}${soundLink[1]}` : `${base}/s/${providerId}/`;

  return {
    id: canonicalSfxId('fs', providerId),
    provider: 'freesound',
    provider_id: providerId,
    name: cleanTitle || `sound-${providerId}`,
    duration_seconds: fromCard?.duration_seconds ?? 0,
    author,
    license: licenseInfo.url,
    license_short: licenseInfo.short,
    attribution: formatAttribution({
      name: cleanTitle || `sound-${providerId}`,
      author,
      license_short: licenseInfo.short,
      source_url: sourceUrl,
    }),
    attribution_required: licenseInfo.short === 'CC-BY',
    source_url: sourceUrl,
    preview_url: previewUrl,
    ...(previewUrl.endsWith('.mp3') ? { preview_hq_mp3: previewUrl } : {}),
    ...(previewUrl.endsWith('.ogg') ? { preview_hq_ogg: previewUrl } : {}),
    tags: fromCard?.tags ?? [],
    description: '',
  };
}
