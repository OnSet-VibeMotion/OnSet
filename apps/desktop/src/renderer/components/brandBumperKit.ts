import type { SettingRow, SettingsResponse } from '../types';

export interface BrandKitLogoEntry {
  id: string;
  file: string;
  abs_path?: string;
  source?: string;
}

export interface BrandKitRecord {
  id: string;
  name: string;
  source_url?: string;
  style?: { accent?: string };
  effective_style?: { accent?: string };
  logos?: BrandKitLogoEntry[];
}

export interface AppliedBrandKitRecord {
  kit_id: string;
  name: string;
  source_url?: string;
  style?: { accent?: string };
  logos?: string[];
}

export interface BrandKitsPayload {
  dir: string;
  kits: BrandKitRecord[];
  applied: AppliedBrandKitRecord | null;
}

export interface BrandIdentityDraft {
  mode: 'onset' | 'custom';
  logoPath: string;
  title: string;
  tagline: string;
  accentColor: string;
}

export interface BrandIdentityState extends BrandIdentityDraft {
  globalLogo: string;
  projectLogo: string;
  projectOverride: boolean;
  locked: boolean;
}

function isHexAccent(value: string | undefined): string {
  const v = (value ?? '').trim();
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v) ? v.toLowerCase() : '';
}

function taglineFromUrl(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 64);
  }
}

export function readBrandIdentityState(resp: SettingsResponse, scope: 'global' | 'effective'): BrandIdentityState {
  const rowOf = (key: string): SettingRow | undefined => resp.rows.find((r) => r.key === key);
  const logoRow = rowOf('BRAND_LOGO_PATH');
  const titleRow = rowOf('BRAND_TITLE');
  const tagRow = rowOf('BRAND_TAGLINE');
  const accentRow = rowOf('BRAND_ACCENT_COLOR');

  const pick = (row: SettingRow | undefined) => (scope === 'global' ? (row?.global ?? '') : (row?.effective ?? ''));
  const rawLogo = pick(logoRow).trim();
  const title = pick(titleRow).trim();
  const tagline = pick(tagRow).trim();
  const accentColor = pick(accentRow).trim();
  const isOnSetLogo = rawLogo === '' || rawLogo.toLowerCase() === 'onset';
  const hasCustom = !isOnSetLogo || title !== '' || tagline !== '' || accentColor !== '';
  const locked = [logoRow, titleRow, tagRow, accentRow].some((r) => r?.source === 'env' || r?.source === 'dotenv');
  const projectOverride = [logoRow, titleRow, tagRow, accentRow].some((r) => Boolean(r?.project));

  return {
    mode: hasCustom ? 'custom' : 'onset',
    logoPath: isOnSetLogo ? '' : rawLogo,
    title,
    tagline,
    accentColor,
    globalLogo: (logoRow?.global ?? '').trim(),
    projectLogo: (logoRow?.project ?? '').trim(),
    projectOverride,
    locked,
  };
}

export interface BrandKitImportCandidate {
  id: string;
  label: string;
  logoPath: string;
  title: string;
  tagline: string;
  accentColor: string;
}

/** 从 /api/brand-kits 响应中提取可直接导入品牌片头/片尾的候选（项目当前品牌包优先）。 */
export function brandKitImportCandidates(
  payload: BrandKitsPayload,
  includeApplied: boolean,
): BrandKitImportCandidate[] {
  const out: BrandKitImportCandidate[] = [];
  if (includeApplied && payload.applied) {
    const applied = payload.applied;
    out.push({
      id: `applied:${applied.kit_id}`,
      label: `${applied.name}（当前项目品牌包 · Active BrandKit）`,
      logoPath: applied.logos?.[0] ?? '',
      title: applied.name,
      tagline: taglineFromUrl(applied.source_url),
      accentColor: isHexAccent(applied.style?.accent),
    });
  }
  for (const kit of payload.kits ?? []) {
    const firstLogo = kit.logos?.[0];
    const logoPath = firstLogo?.abs_path || '';
    out.push({
      id: kit.id,
      label: `${kit.name}${firstLogo ? '' : '（仅标题与配色）'}`,
      logoPath,
      title: kit.name,
      tagline: taglineFromUrl(kit.source_url),
      accentColor: isHexAccent(kit.effective_style?.accent ?? kit.style?.accent),
    });
  }
  return out;
}
