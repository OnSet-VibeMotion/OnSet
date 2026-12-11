/**
 * 自定义品牌 Logo 统一加载、校验、内容寻址哈希与分析入口。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hasCustomBrandIdentity, normalizeBrandHexColor, type ResolvedBrandIdentity } from '../config';
import { rejectSymlinkPath } from '../project';
import { contained } from '../scene';
import { DefaultBrandAccent } from './logo_color';
import { inspectRasterLogo } from './logo_raster';
import { type SvgSemanticPart, sanitizeBrandSvg } from './logo_svg';

export const MaxBrandLogoBytes = 8 * 1024 * 1024;
export const SupportedBrandLogoExts: ReadonlySet<string> = new Set(['.svg', '.png', '.jpg', '.jpeg', '.webp']);

export interface CustomBrandAsset {
  /** 'svg'：矢量分块编排；'raster'：光栅轮廓与高光揭幕；'none'：片场官方图标配自定义标题/配色。 */
  logoKind: 'svg' | 'raster' | 'none';
  /** 原始 Logo 文件的 SHA-256（无自定义文件时为空串）。 */
  logoSha256: string;
  mimeType: string;
  width: number;
  height: number;
  aspectRatio: number;
  sanitizedSvg?: string;
  svgParts?: SvgSemanticPart[];
  dataUri: string;
  /** 最终或初始强调色（#rrggbb）；当 accentResolved=false 且未显式指定时，渲染模板会在 Canvas2D 中确定性提取。 */
  accentColor: string;
  /** true 表示强调色已由用户显式指定或已在 Node 端确定性提取。 */
  accentResolved: boolean;
  /** true 表示用户通过 BRAND_ACCENT_COLOR 显式锁定强调色。 */
  accentExplicit: boolean;
  isDarkLogo: boolean;
  title: string;
  tagline: string;
}

export interface LoadBrandLogoOptions {
  projectRoot?: string;
  title?: string;
  tagline?: string;
  accentColor?: string;
}

function resolveLogoFilePath(logoPath: string, projectRoot?: string): string {
  const trimmed = logoPath.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) {
    throw new Error('无效的品牌 Logo 路径');
  }
  if (path.isAbsolute(trimmed)) {
    return path.resolve(trimmed);
  }
  if (projectRoot && projectRoot.trim() !== '') {
    const realRoot = fs.realpathSync(projectRoot);
    const resolved = contained(realRoot, trimmed, '自定义品牌 Logo');
    rejectSymlinkPath(realRoot, resolved);
    return resolved;
  }
  return path.resolve(trimmed);
}

/** 读取、校验并分析单个自定义品牌 Logo 文件（.svg / .png / .jpg / .webp）。 */
export function loadBrandLogoFile(logoPath: string, opts: LoadBrandLogoOptions = {}): CustomBrandAsset {
  const absPath = resolveLogoFilePath(logoPath, opts.projectRoot);
  const ext = path.extname(absPath).toLowerCase();
  if (!SupportedBrandLogoExts.has(ext)) {
    throw new Error(`不支持的品牌 Logo 格式：${ext || '无扩展名'}（仅支持 .svg / .png / .jpg / .webp）`);
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
  } catch {
    throw new Error(`找不到自定义品牌 Logo 文件：${logoPath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`自定义品牌 Logo 必须是常规文件：${logoPath}`);
  }
  if (stat.size <= 0) {
    throw new Error(`自定义品牌 Logo 文件为空：${logoPath}`);
  }
  if (stat.size > MaxBrandLogoBytes) {
    throw new Error(`自定义品牌 Logo 文件超过 8 MiB 上限：${logoPath}`);
  }

  const bytes = fs.readFileSync(absPath);
  const logoSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const explicitAccent = normalizeBrandHexColor(opts.accentColor ?? '');
  const title = (opts.title ?? '').trim();
  const tagline = (opts.tagline ?? '').trim();

  if (ext === '.svg') {
    const svg = sanitizeBrandSvg(bytes.toString('utf8'));
    const accentColor = explicitAccent || svg.detectedAccent || DefaultBrandAccent;
    return {
      logoKind: 'svg',
      logoSha256,
      mimeType: 'image/svg+xml',
      width: svg.width,
      height: svg.height,
      aspectRatio: svg.aspectRatio,
      sanitizedSvg: svg.sanitizedSvg,
      svgParts: svg.parts,
      dataUri: svg.dataUri,
      accentColor,
      accentResolved: true,
      accentExplicit: explicitAccent !== '',
      isDarkLogo: svg.isDarkLogo,
      title,
      tagline,
    };
  }

  const raster = inspectRasterLogo(bytes, ext);
  const accentColor = explicitAccent || raster.detectedAccent || DefaultBrandAccent;
  return {
    logoKind: 'raster',
    logoSha256,
    mimeType: raster.mimeType,
    width: raster.width,
    height: raster.height,
    aspectRatio: raster.aspectRatio,
    dataUri: raster.dataUri,
    accentColor,
    accentResolved: explicitAccent !== '' || raster.accentResolved,
    accentExplicit: explicitAccent !== '',
    isDarkLogo: raster.isDarkLogo,
    title,
    tagline,
  };
}

/**
 * 将解析后的品牌身份转为可供缓存键与渲染模板使用的 CustomBrandAsset；
 * 若处于默认片场官方模式且未设自定义标题/副标题/强调色，返回 undefined（100% 走原版方案 C 路径）。
 */
export function resolveCustomBrandAsset(
  identity: ResolvedBrandIdentity,
  projectRoot?: string,
): CustomBrandAsset | undefined {
  if (!hasCustomBrandIdentity(identity)) return undefined;
  if (identity.logoMode === 'custom' && identity.logoPath !== '') {
    return loadBrandLogoFile(identity.logoPath, {
      projectRoot,
      title: identity.title,
      tagline: identity.tagline,
      accentColor: identity.accentColor,
    });
  }
  const explicitAccent = normalizeBrandHexColor(identity.accentColor);
  return {
    logoKind: 'none',
    logoSha256: '',
    mimeType: '',
    width: 240,
    height: 240,
    aspectRatio: 1,
    dataUri: '',
    accentColor: explicitAccent || DefaultBrandAccent,
    accentResolved: true,
    accentExplicit: explicitAccent !== '',
    isDarkLogo: false,
    title: identity.title,
    tagline: identity.tagline,
  };
}
