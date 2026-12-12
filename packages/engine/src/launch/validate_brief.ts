/**
 * 产品发布赛道品牌简报校验器：严格校验 launch-brief.json（品牌事实核查与真实素材审计门禁）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  type LaunchAspectRatio,
  type LaunchAssetKind,
  type LaunchAssetSource,
  type LaunchAudioMode,
  type LaunchBrief,
  type LaunchCTA,
  LaunchHexColorPattern,
  LaunchIdPattern,
  type LaunchLanguage,
  LaunchMaxDurationSeconds,
  LaunchMinDurationSeconds,
  type LaunchPalette,
  type LaunchTypography,
  type LaunchValidationResult,
  type LaunchVerifiedAsset,
  type LaunchVerifiedClaim,
  ValidLaunchAspectRatios,
  ValidLaunchAssetKinds,
  ValidLaunchAssetSources,
  ValidLaunchAudioModes,
  ValidLaunchLanguages,
} from './types';

const FontStackPattern = /^[a-zA-Z0-9\u4e00-\u9fff ,"'_-]{1,180}$/;
const RemoteUrlPattern = /^(?:https?:|data:|\/\/)/i;
const PlaceholderPattern =
  /(?:^|[\s/_.-])(?:placeholder|dummy|mock[-_ ]?logo|fake[-_ ]?logo|lorem|ipsum|tbd|todo)(?:$|[\s/_.-])/i;

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function trimStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function checkFontStack(name: string, raw: unknown, errors: string[]): string {
  const v = trimStr(raw);
  if (!v) {
    errors.push(`typography.${name} 不能为空`);
    return '';
  }
  if (!FontStackPattern.test(v) || /url\s*\(|@import|expression\s*\(|https?:/i.test(v)) {
    errors.push(`typography.${name} 不合法或包含远程引用（禁止在线字体）：${v}`);
  }
  return v;
}

function checkHexColor(name: string, raw: unknown, required: boolean, errors: string[]): string | undefined {
  const v = trimStr(raw);
  if (!v) {
    if (required) errors.push(`palette.${name} 不能为空`);
    return undefined;
  }
  if (!LaunchHexColorPattern.test(v)) {
    errors.push(`palette.${name} 必须是合法的十六进制色值（#RGB / #RRGGBB / #RRGGBBAA）：${v}`);
    return undefined;
  }
  return v;
}

function checkSafeRelativeAssetPath(rel: string, label: string, errors: string[]): string {
  if (!rel) {
    errors.push(`${label}.path 不能为空`);
    return '';
  }
  if (RemoteUrlPattern.test(rel)) {
    errors.push(`${label}.path 必须是已落盘的项目内相对路径，禁止远程 URL：${rel}`);
    return '';
  }
  const normalized = rel.replaceAll('\\', '/');
  if (path.isAbsolute(normalized) || /^[a-zA-Z]:/.test(normalized)) {
    errors.push(`${label}.path 必须是相对路径，不能是绝对路径：${rel}`);
    return '';
  }
  const parts = normalized.split('/');
  if (parts.some((p) => p === '..' || p === '')) {
    errors.push(`${label}.path 不得包含 .. 越界或空路径段：${rel}`);
    return '';
  }
  return normalized;
}

function verifyAssetFileOnDisk(projectRoot: string, relPath: string, label: string, errors: string[]): void {
  const rootReal = fs.realpathSync(projectRoot);
  const full = path.resolve(rootReal, relPath);
  if (!fs.existsSync(full)) {
    errors.push(`${label} 指向的真实素材文件不存在：${relPath}`);
    return;
  }
  const realTarget = fs.realpathSync(full);
  const relative = path.relative(rootReal, realTarget);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    errors.push(`${label} 指向的文件越出了项目根目录：${relPath}`);
    return;
  }
  if (!fs.statSync(realTarget).isFile()) {
    errors.push(`${label} 必须是普通文件：${relPath}`);
  }
}

export interface ValidateBriefOptions {
  projectRoot?: string;
  checkFiles?: boolean;
}

/** 严格校验 launch-brief.json（品牌事实与真实素材审计门禁）。 */
export function validateLaunchBrief(
  raw: unknown,
  opts: ValidateBriefOptions = {},
): { brief: LaunchBrief | null; result: LaunchValidationResult } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(raw)) {
    return { brief: null, result: { ok: false, errors: ['launch-brief 必须是 JSON 对象'], warnings } };
  }
  if (raw.schema !== 1) errors.push('launch-brief.schema 必须为 1');

  const productName = trimStr(raw.product_name);
  if (!productName) errors.push('launch-brief.product_name 不能为空');
  else if (PlaceholderPattern.test(productName))
    errors.push(`product_name 疑似占位符，请使用真实产品名：${productName}`);

  const tagline = trimStr(raw.tagline);
  if (!tagline) errors.push('launch-brief.tagline 不能为空');

  const targetAudience = trimStr(raw.target_audience);
  if (!targetAudience) errors.push('launch-brief.target_audience 不能为空');

  const duration = typeof raw.duration_seconds === 'number' ? raw.duration_seconds : Number.NaN;
  if (!Number.isFinite(duration) || duration < LaunchMinDurationSeconds || duration > LaunchMaxDurationSeconds) {
    errors.push(`launch-brief.duration_seconds 必须在 ${LaunchMinDurationSeconds}–${LaunchMaxDurationSeconds} 秒之间`);
  }

  const aspectRatio = trimStr(raw.aspect_ratio) as LaunchAspectRatio;
  if (!ValidLaunchAspectRatios.has(aspectRatio)) {
    errors.push(`launch-brief.aspect_ratio 必须为 16:9 或 9:16（收到：${aspectRatio || '空'}）`);
  }

  const language = trimStr(raw.language) as LaunchLanguage;
  if (!ValidLaunchLanguages.has(language)) {
    errors.push(`launch-brief.language 必须为 zh 或 en（收到：${language || '空'}）`);
  }

  const audioMode = (trimStr(raw.audio_mode) || 'music_sfx') as LaunchAudioMode;
  if (!ValidLaunchAudioModes.has(audioMode)) {
    errors.push(`launch-brief.audio_mode 必须为 music_sfx 或 voiceover（收到：${audioMode}）`);
  }

  let palette: LaunchPalette = { bg: '#0b0d12', text: '#f5f5f7', accent: '#3b82f6' };
  if (!isRecord(raw.palette)) {
    errors.push('launch-brief.palette 必须是对象（包含 bg、text、accent 十六进制色值）');
  } else {
    const bg = checkHexColor('bg', raw.palette.bg, true, errors);
    const surface = checkHexColor('surface', raw.palette.surface, false, errors);
    const text = checkHexColor('text', raw.palette.text, true, errors);
    const muted = checkHexColor('muted', raw.palette.muted, false, errors);
    const accent = checkHexColor('accent', raw.palette.accent, true, errors);
    const accent2 = checkHexColor('accent_2', raw.palette.accent_2, false, errors);
    palette = {
      bg: bg ?? '#0b0d12',
      ...(surface ? { surface } : {}),
      text: text ?? '#f5f5f7',
      ...(muted ? { muted } : {}),
      accent: accent ?? '#3b82f6',
      ...(accent2 ? { accent_2: accent2 } : {}),
    };
  }

  let typography: LaunchTypography = {
    display_font: 'Noto Sans SC, sans-serif',
    body_font: 'Noto Sans SC, sans-serif',
  };
  if (!isRecord(raw.typography)) {
    errors.push('launch-brief.typography 必须是对象（包含 display_font 与 body_font）');
  } else {
    const displayFont = checkFontStack('display_font', raw.typography.display_font, errors);
    const bodyFont = checkFontStack('body_font', raw.typography.body_font, errors);
    const monoRaw = trimStr(raw.typography.mono_font);
    const monoFont = monoRaw ? checkFontStack('mono_font', monoRaw, errors) : undefined;
    typography = {
      display_font: displayFont,
      body_font: bodyFont,
      ...(monoFont ? { mono_font: monoFont } : {}),
    };
  }

  const assets: LaunchVerifiedAsset[] = [];
  const assetIds = new Set<string>();
  if (!Array.isArray(raw.assets) || raw.assets.length === 0) {
    errors.push('launch-brief.assets 必须包含至少 1 项经核实的真实品牌或产品素材（禁止使用占位图或假 Logo）');
  } else {
    for (let i = 0; i < raw.assets.length; i++) {
      const item = raw.assets[i];
      const tag = `assets[${i}]`;
      if (!isRecord(item)) {
        errors.push(`${tag} 必须是对象`);
        continue;
      }
      const id = trimStr(item.id);
      if (!LaunchIdPattern.test(id)) errors.push(`${tag}.id 必须是小写字母开头的 slug（收到：${id || '空'}）`);
      else if (assetIds.has(id)) errors.push(`${tag}.id 重复：${id}`);
      else assetIds.add(id);

      const kind = trimStr(item.kind) as LaunchAssetKind;
      if (!ValidLaunchAssetKinds.has(kind)) errors.push(`${tag}.kind 不合法：${kind || '空'}`);

      const source = trimStr(item.source) as LaunchAssetSource;
      if (!ValidLaunchAssetSources.has(source)) errors.push(`${tag}.source 不合法：${source || '空'}`);

      const label = trimStr(item.label);
      if (!label) errors.push(`${tag}.label 不能为空`);

      const relPath = checkSafeRelativeAssetPath(trimStr(item.path), tag, errors);
      if (PlaceholderPattern.test(relPath) || PlaceholderPattern.test(label)) {
        errors.push(`${tag} 疑似占位素材或伪造 Logo（禁止占位符）：${relPath || label}`);
      }
      if (item.verified !== true) {
        errors.push(`${tag}（${id || relPath}）必须经过真实性核验并显式标记 verified: true`);
      }
      if (relPath && opts.checkFiles && opts.projectRoot) {
        verifyAssetFileOnDisk(opts.projectRoot, relPath, tag, errors);
      }
      const sha256 = trimStr(item.sha256);
      assets.push({
        id,
        kind,
        path: relPath,
        source,
        label,
        verified: item.verified === true,
        ...(sha256 ? { sha256 } : {}),
      });
    }
    if (!assets.some((a) => a.kind === 'logo')) {
      warnings.push('assets 中未登记官方 logo 素材，片尾 Brand Lockup 建议提供真实官方 Logo');
    }
    if (!assets.some((a) => a.kind === 'screenshot' || a.kind === 'ui_capture' || a.kind === 'product_photo')) {
      warnings.push('assets 中未登记真实产品截图或界面素材（screenshot / ui_capture），建议补充真实 UI 参考');
    }
  }

  const valueProps: LaunchVerifiedClaim[] = [];
  const claimIds = new Set<string>();
  if (!Array.isArray(raw.value_props) || raw.value_props.length === 0) {
    errors.push('launch-brief.value_props 必须包含至少 1 条经核实的核心卖点或产品事实');
  } else {
    for (let i = 0; i < raw.value_props.length; i++) {
      const item = raw.value_props[i];
      const tag = `value_props[${i}]`;
      if (!isRecord(item)) {
        errors.push(`${tag} 必须是对象`);
        continue;
      }
      const id = trimStr(item.id);
      if (!LaunchIdPattern.test(id)) errors.push(`${tag}.id 必须是小写字母开头的 slug（收到：${id || '空'}）`);
      else if (claimIds.has(id)) errors.push(`${tag}.id 重复：${id}`);
      else claimIds.add(id);

      const text = trimStr(item.text);
      if (!text) errors.push(`${tag}.text 不能为空`);
      const source = trimStr(item.source);
      if (!source) errors.push(`${tag}.source 不能为空（每条产品主张与数据必须标明可追溯来源，禁止杜撰）`);
      if (item.verified !== true) {
        errors.push(`${tag}（${id || text}）未核验通过（verified 必须为 true），禁止将未核实指标写入宣传片`);
      }
      valueProps.push({ id, text, source, verified: item.verified === true });
    }
  }

  let cta: LaunchCTA = { headline: '' };
  if (!isRecord(raw.cta)) {
    errors.push('launch-brief.cta 必须是对象（至少包含 headline）');
  } else {
    const headline = trimStr(raw.cta.headline);
    if (!headline) errors.push('launch-brief.cta.headline 不能为空');
    const url = trimStr(raw.cta.url);
    const actionLabel = trimStr(raw.cta.action_label);
    cta = {
      headline,
      ...(url ? { url } : {}),
      ...(actionLabel ? { action_label: actionLabel } : {}),
    };
  }

  const brandRules: string[] = [];
  if (raw.brand_rules !== undefined) {
    if (!Array.isArray(raw.brand_rules)) {
      errors.push('launch-brief.brand_rules 必须是字符串数组');
    } else {
      for (const r of raw.brand_rules) {
        const s = trimStr(r);
        if (s) brandRules.push(s);
      }
    }
  }

  if (errors.length > 0) {
    return { brief: null, result: { ok: false, errors, warnings } };
  }

  const sourceUrl = trimStr(raw.source_url);
  const brandKitId = trimStr(raw.brand_kit_id);
  const updatedAt = trimStr(raw.updated_at);
  const brief: LaunchBrief = {
    schema: 1,
    product_name: productName,
    tagline,
    target_audience: targetAudience,
    duration_seconds: duration,
    aspect_ratio: aspectRatio,
    language,
    audio_mode: audioMode,
    ...(sourceUrl ? { source_url: sourceUrl } : {}),
    ...(brandKitId ? { brand_kit_id: brandKitId } : {}),
    palette,
    typography,
    assets,
    value_props: valueProps,
    cta,
    ...(brandRules.length > 0 ? { brand_rules: brandRules } : {}),
    ...(updatedAt ? { updated_at: updatedAt } : {}),
  };
  return { brief, result: { ok: true, errors: [], warnings } };
}
