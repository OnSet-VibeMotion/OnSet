/**
 * Freesound 公开搜索页与单条音效页 HTML 元数据解析器：
 * 严格限定单张卡片窗口并正向核验许可证（CC0 / CC-BY / CC-BY-NC / Sampling+），
 * 无法确认许可证的卡片一律标为 Unknown 并由上层丢弃，绝不猜测 CC0。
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

function detectLicenseInHtml(snippet: string): { url: string; short: SfxLicenseShort } {
  const urlMatch = /https?:\/\/creativecommons\.org\/[^\s"'<>]+/i.exec(snippet);
  if (urlMatch) {
    const url = urlMatch[0];
    return { url, short: normalizeLicenseShort(url) };
  }
  const lower = snippet.toLowerCase();
  if (lower.includes('by-nc') || lower.includes('noncommercial') || lower.includes('cc-nc')) {
    return { url: 'https://creativecommons.org/licenses/by-nc/4.0/', short: 'CC-BY-NC' };
  }
  if (lower.includes('sampling+')) {
    return { url: 'https://creativecommons.org/licenses/sampling+/1.0/', short: 'Sampling+' };
  }
  if (
    lower.includes('cc-zero') ||
    lower.includes('cc0') ||
    lower.includes('creative commons 0') ||
    lower.includes('publicdomain/zero')
  ) {
    return { url: 'https://creativecommons.org/publicdomain/zero/1.0/', short: 'CC0' };
  }
  if (lower.includes('cc-by') || lower.includes('attribution')) {
    return { url: 'https://creativecommons.org/licenses/by/4.0/', short: 'CC-BY' };
  }
  return { url: '', short: 'Unknown' };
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
    // 严格把窗口限定在当前卡片内，防止向前或向后跨卡片错读上一条/下一条音效的许可证。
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
    const forwardLicense = detectLicenseInHtml(forwardWindow);
    const licenseInfo = forwardLicense.short !== 'Unknown' ? forwardLicense : detectLicenseInHtml(cardWindow);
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

/** 解析 Freesound 单条公开音效页（/s/<id>/）的预览音频、作者、时长与许可证元数据。 */
export function parseFreesoundPublicSoundPage(
  html: string,
  providerId: string,
  publicBaseUrl = FreesoundPublicBaseUrl,
): SfxItem {
  const fromCard = parseFreesoundPublicSearchHtml(html, publicBaseUrl).find((it) => it.provider_id === providerId);
  if (fromCard && fromCard.license_short !== 'Unknown') return fromCard;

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
  const licenseInfo = detectLicenseInHtml(html);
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
