/**
 * 品牌片头/片尾开关与自定义品牌标识（Logo / 标题 / 副标题 / 强调色）五层优先级解析。
 *
 * 优先级：显式 CLI/调用参数 > 环境变量 > 项目 .env > 项目 onset.conf > 全局 settings.conf > 内置默认。
 */
import path from 'node:path';
import { envMap } from '../envutil';
import { parseConfFile, type SettingRow } from './config';
import { settingsFile, validateSetting } from './global';

/** 显式切回片场官方标识的保留值（用于在项目级覆盖全局自定义 Logo）。 */
export const BrandLogoOnSetSentinel = 'onset';

export interface BrandBumperOverrides {
  brandIntro?: boolean;
  brandOutro?: boolean;
}

export interface ResolvedBrandBumpers {
  brandIntro: boolean;
  brandOutro: boolean;
  introSource: 'explicit' | SettingRow['source'];
  outroSource: 'explicit' | SettingRow['source'];
}

export interface BrandIdentityOverrides {
  logoPath?: string;
  title?: string;
  tagline?: string;
  accentColor?: string;
}

export interface ResolvedBrandIdentity {
  /** 'onset' 表示片场官方标识；'custom' 表示使用自定义 Logo 文件。 */
  logoMode: 'onset' | 'custom';
  /** 原始配置值（可能为空或 'onset'）。 */
  rawLogoPath: string;
  /** 仅当 logoMode === 'custom' 时非空；否则为空串。 */
  logoPath: string;
  title: string;
  tagline: string;
  /** 规范化后的小写 #rrggbb 十六进制颜色，未配置时为空串。 */
  accentColor: string;
  logoSource: 'explicit' | SettingRow['source'];
  titleSource: 'explicit' | SettingRow['source'];
  taglineSource: 'explicit' | SettingRow['source'];
  accentSource: 'explicit' | SettingRow['source'];
}

/** 将 #RGB 或 #RRGGBB 规范化为小写 #rrggbb；空串原样返回。 */
export function normalizeBrandHexColor(value: string): string {
  const v = value.trim();
  if (v === '') return '';
  if (/^#[0-9a-fA-F]{3}$/.test(v)) {
    const [, r, g, b] = v;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toLowerCase();
  throw new Error(`BRAND_ACCENT_COLOR 必须是十六进制颜色（如 #e5a948 或 #fa0），收到：${value}`);
}

/** 判断解析后的品牌标识是否启用了任何自定义品牌覆盖（自定义 Logo / 标题 / 副标题 / 强调色）。 */
export function hasCustomBrandIdentity(identity: ResolvedBrandIdentity): boolean {
  return (
    identity.logoMode === 'custom' || identity.title !== '' || identity.tagline !== '' || identity.accentColor !== ''
  );
}

function parseOnOff(key: 'BRAND_INTRO' | 'BRAND_OUTRO', raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  if (lower === 'on' || lower === 'true' || lower === '1') return true;
  if (lower === 'off' || lower === 'false' || lower === '0' || lower === '') return false;
  throw new Error(`无效的 ${key}: ${raw}（可选：on off）`);
}

function readBrandLayers(root: string, environ?: Record<string, string> | null) {
  const env = environ ?? envMap();
  const file = settingsFile(env);
  const global = file === '' ? {} : parseConfFile(file);
  const dotenv = root === '' ? {} : parseConfFile(path.join(root, '.env'));
  const conf = root === '' ? {} : parseConfFile(path.join(root, 'onset.conf'));
  return { env, dotenv, conf, global };
}

/**
 * 解析品牌片头/片尾开关。优先级：
 * 显式 CLI/调用参数 > 环境变量 > 项目 .env > 项目 onset.conf > 全局设置 > 默认 false。
 * 脱离项目使用时（root 为空或不含 onset.conf）仍正确遵循显式参数 > 环境变量 > 全局设置 > false。
 */
export function resolveBrandBumpers(
  root: string,
  environ?: Record<string, string> | null,
  overrides: BrandBumperOverrides = {},
): ResolvedBrandBumpers {
  const { env, dotenv, conf, global } = readBrandLayers(root, environ);
  const pick = (
    key: 'BRAND_INTRO' | 'BRAND_OUTRO',
    explicit: boolean | undefined,
  ): { enabled: boolean; source: 'explicit' | SettingRow['source'] } => {
    if (explicit !== undefined) return { enabled: explicit, source: 'explicit' };
    const layers: [SettingRow['source'], string | undefined][] = [
      ['env', env[key]],
      ['dotenv', dotenv[key]],
      ['project', conf[key]],
      ['global', global[key]],
    ];
    const hit = layers.find(([, v]) => v && v.trim() !== '');
    if (!hit) return { enabled: false, source: 'default' };
    return { enabled: parseOnOff(key, hit[1]!), source: hit[0] };
  };
  const intro = pick('BRAND_INTRO', overrides.brandIntro);
  const outro = pick('BRAND_OUTRO', overrides.brandOutro);
  return {
    brandIntro: intro.enabled,
    brandOutro: outro.enabled,
    introSource: intro.source,
    outroSource: outro.source,
  };
}

/**
 * 解析自定义品牌标识配置（Logo 路径、品牌标题、副标题、强调色）。
 * 优先级与 BRAND_INTRO/BRAND_OUTRO 严格一致：
 * 显式 CLI/调用参数 > 环境变量 > 项目 .env > 项目 onset.conf > 全局设置 > 默认空（片场官方标识）。
 */
export function resolveBrandIdentity(
  root: string,
  environ?: Record<string, string> | null,
  overrides: BrandIdentityOverrides = {},
): ResolvedBrandIdentity {
  const { env, dotenv, conf, global } = readBrandLayers(root, environ);
  const pickText = (
    key: 'BRAND_LOGO_PATH' | 'BRAND_TITLE' | 'BRAND_TAGLINE' | 'BRAND_ACCENT_COLOR',
    explicit: string | undefined,
  ): { value: string; source: 'explicit' | SettingRow['source'] } => {
    if (explicit !== undefined) {
      const trimmed = explicit.trim();
      const problem = validateSetting(key, trimmed);
      if (problem !== '') throw new Error(problem);
      return { value: trimmed, source: 'explicit' };
    }
    const layers: [SettingRow['source'], string | undefined][] = [
      ['env', env[key]],
      ['dotenv', dotenv[key]],
      ['project', conf[key]],
      ['global', global[key]],
    ];
    const hit = layers.find(([, v]) => v !== undefined && v.trim() !== '');
    if (!hit) return { value: '', source: 'default' };
    const trimmed = hit[1]!.trim();
    const problem = validateSetting(key, trimmed);
    if (problem !== '') throw new Error(problem);
    return { value: trimmed, source: hit[0] };
  };

  const logo = pickText('BRAND_LOGO_PATH', overrides.logoPath);
  const title = pickText('BRAND_TITLE', overrides.title);
  const tagline = pickText('BRAND_TAGLINE', overrides.tagline);
  const accent = pickText('BRAND_ACCENT_COLOR', overrides.accentColor);
  const isOnSet = logo.value === '' || logo.value.toLowerCase() === BrandLogoOnSetSentinel;

  return {
    logoMode: isOnSet ? 'onset' : 'custom',
    rawLogoPath: logo.value,
    logoPath: isOnSet ? '' : logo.value,
    title: title.value,
    tagline: tagline.value,
    accentColor: normalizeBrandHexColor(accent.value),
    logoSource: logo.source,
    titleSource: title.source,
    taglineSource: tagline.source,
    accentSource: accent.source,
  };
}
