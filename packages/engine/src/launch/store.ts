/**
 * 产品发布赛道配置（launch.yaml）、品牌简报（launch-brief.json）与五幕分镜表（storyboard.json）存储层。
 */
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { readProjectBrandKit } from '../brandkit';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import {
  type LaunchAspectRatio,
  type LaunchAudioMode,
  type LaunchBrief,
  LaunchBriefFile,
  type LaunchConfig,
  LaunchConfigFile,
  LaunchHexColorPattern,
  type LaunchLanguage,
  LaunchMaxDurationSeconds,
  LaunchMinDurationSeconds,
  type LaunchProductionMode,
  type LaunchStoryboard,
  LaunchStoryboardFile,
  LaunchStoryboardMdFile,
  type LaunchValidationResult,
  type LaunchVerifiedAsset,
  ValidLaunchAudioModes,
  ValidLaunchLanguages,
  ValidLaunchProductionModes,
} from './types';
import { type ValidateBriefOptions, validateLaunchBrief } from './validate_brief';
import { validateLaunchStoryboard } from './validate_storyboard';

export function launchConfigPath(root: string): string {
  return path.join(root, LaunchConfigFile);
}

export function launchBriefPath(root: string): string {
  return path.join(root, LaunchBriefFile);
}

export function launchStoryboardPath(root: string): string {
  return path.join(root, LaunchStoryboardFile);
}

export function launchStoryboardMdPath(root: string): string {
  return path.join(root, LaunchStoryboardMdFile);
}

/** 目录是否启用了产品发布模式（存在 launch.yaml）。 */
export function launchEnabled(root: string): boolean {
  try {
    return fs.statSync(launchConfigPath(root)).isFile();
  } catch {
    return false;
  }
}

function yamlStr(value: string): string {
  return /^[A-Za-z0-9_./:@-]+$/.test(value) ? value : JSON.stringify(value);
}

export function formatLaunchConfig(cfg: LaunchConfig): string {
  const lines = [
    `schema: ${cfg.schema}`,
    ...(cfg.production_mode ? [`production_mode: ${cfg.production_mode}`] : []),
    `audio_mode: ${cfg.audio_mode}`,
    `language: ${cfg.language}`,
    `duration_seconds: ${cfg.duration_seconds}`,
  ];
  if (cfg.brand_kit_id) lines.push(`brand_kit_id: ${yamlStr(cfg.brand_kit_id)}`);
  if (cfg.source_url) lines.push(`source_url: ${yamlStr(cfg.source_url)}`);
  lines.push('');
  return lines.join('\n');
}

/** 读取并校验项目根 launch.yaml；文件不存在时返回 null，格式损坏时抛错。 */
export function readLaunchConfig(root: string): LaunchConfig | null {
  const file = launchConfigPath(root);
  if (!fs.existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = YAML.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${LaunchConfigFile} 不是合法 YAML：${(err as Error).message}`, { cause: err });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${LaunchConfigFile} 必须是 YAML 映射对象`);
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== undefined && obj.schema !== 1) {
    throw new Error(`${LaunchConfigFile} 的 schema 必须为 1`);
  }
  const rawProductionMode = typeof obj.production_mode === 'string' ? obj.production_mode.trim() : '';
  if (rawProductionMode && !ValidLaunchProductionModes.has(rawProductionMode as LaunchProductionMode)) {
    throw new Error(`${LaunchConfigFile} 的 production_mode 必须为 hypercut 或 one_take`);
  }
  const productionMode = (rawProductionMode || undefined) as LaunchProductionMode | undefined;
  const audioMode = (typeof obj.audio_mode === 'string' ? obj.audio_mode.trim() : 'music_sfx') as LaunchAudioMode;
  if (!ValidLaunchAudioModes.has(audioMode)) {
    throw new Error(`${LaunchConfigFile} 的 audio_mode 必须为 music_sfx 或 voiceover`);
  }
  const language = (typeof obj.language === 'string' ? obj.language.trim() : 'zh') as LaunchLanguage;
  if (!ValidLaunchLanguages.has(language)) {
    throw new Error(`${LaunchConfigFile} 的 language 必须为 zh 或 en`);
  }
  const dur = obj.duration_seconds === undefined ? 24 : Number(obj.duration_seconds);
  if (!Number.isFinite(dur) || dur < LaunchMinDurationSeconds || dur > LaunchMaxDurationSeconds) {
    throw new Error(
      `${LaunchConfigFile} 的 duration_seconds 必须在 ${LaunchMinDurationSeconds}–${LaunchMaxDurationSeconds} 之间`,
    );
  }
  const brandKitId = typeof obj.brand_kit_id === 'string' ? obj.brand_kit_id.trim() : '';
  const sourceUrl = typeof obj.source_url === 'string' ? obj.source_url.trim() : '';
  return {
    schema: 1,
    ...(productionMode ? { production_mode: productionMode } : {}),
    audio_mode: audioMode,
    language,
    duration_seconds: dur,
    ...(brandKitId ? { brand_kit_id: brandKitId } : {}),
    ...(sourceUrl ? { source_url: sourceUrl } : {}),
  };
}

export function writeLaunchConfig(root: string, cfg: LaunchConfig): LaunchConfig {
  atomicWrite(launchConfigPath(root), formatLaunchConfig(cfg), 0o644);
  return cfg;
}

/** 若项目已应用 BrandKit，提取已核实的配色、字体与官方 Logo 资产作为 launch-brief 预填建议。 */
export function prefillBriefFromBrandKit(
  root: string,
  aspectRatio: LaunchAspectRatio = '16:9',
): Partial<LaunchBrief> | null {
  const applied = readProjectBrandKit(root);
  if (!applied) return null;
  const style = applied.style;
  const pickHex = (v: string | undefined, fallback: string) => (v && LaunchHexColorPattern.test(v) ? v : fallback);
  const assets: LaunchVerifiedAsset[] = [];
  for (let i = 0; i < (applied.logos ?? []).length; i++) {
    const logoRel = applied.logos[i];
    if (!logoRel) continue;
    const rel = logoRel.replaceAll('\\', '/');
    const disk = path.join(root, rel);
    if (!fs.existsSync(disk)) continue;
    assets.push({
      id: `brand-logo-${i + 1}`,
      kind: 'logo',
      path: rel,
      source: 'brand_kit',
      label: `${applied.name} Official Logo`,
      verified: true,
    });
  }
  return {
    schema: 1,
    product_name: applied.name,
    aspect_ratio: aspectRatio,
    brand_kit_id: applied.kit_id,
    ...(applied.source_url ? { source_url: applied.source_url } : {}),
    palette: {
      bg: pickHex(style.bg, '#0f1115'),
      surface: pickHex(style.surface, '#181b22'),
      text: pickHex(style.text, '#f5f2eb'),
      muted: pickHex(style.muted, '#9ca3af'),
      accent: pickHex(style.accent, '#d4a359'),
    },
    typography: {
      display_font: style.display_font,
      body_font: style.body_font,
      ...(style.mono_font ? { mono_font: style.mono_font } : {}),
    },
    assets,
    ...(applied.rules.length > 0 ? { brand_rules: [...applied.rules] } : {}),
  };
}

/** 读取并校验项目级 launch-brief.json；文件不存在时返回 null。 */
export function readLaunchBrief(
  root: string,
  opts: Omit<ValidateBriefOptions, 'projectRoot'> = {},
): { brief: LaunchBrief | null; result: LaunchValidationResult; path: string } {
  const file = launchBriefPath(root);
  if (!fs.existsSync(file)) {
    return { brief: null, result: { ok: false, errors: [], warnings: [] }, path: file };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return {
      brief: null,
      result: { ok: false, errors: [`${LaunchBriefFile} 不是合法 JSON：${(err as Error).message}`], warnings: [] },
      path: file,
    };
  }
  const checked = validateLaunchBrief(parsed, { projectRoot: root, checkFiles: opts.checkFiles });
  return { ...checked, path: file };
}

/** 按 id 合并局部补丁到已有 launch-brief。 */
export function mergeLaunchBrief(existing: LaunchBrief, patch: Record<string, unknown>): Record<string, unknown> {
  const mergeById = <T extends { id: string }>(base: readonly T[], incoming: unknown): T[] => {
    if (!Array.isArray(incoming)) return [...base];
    const map = new Map<string, T>(base.map((item) => [item.id, item]));
    const order = base.map((item) => item.id);
    for (const rawItem of incoming) {
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
      const rec = rawItem as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      if (!id) continue;
      const prev = map.get(id);
      map.set(id, prev ? ({ ...prev, ...rec, id } as T) : (rec as T));
      if (!order.includes(id)) order.push(id);
    }
    return order.map((id) => map.get(id)!);
  };
  return {
    ...existing,
    ...patch,
    schema: 1,
    palette:
      patch.palette && typeof patch.palette === 'object' && !Array.isArray(patch.palette)
        ? { ...existing.palette, ...(patch.palette as Record<string, unknown>) }
        : existing.palette,
    typography:
      patch.typography && typeof patch.typography === 'object' && !Array.isArray(patch.typography)
        ? { ...existing.typography, ...(patch.typography as Record<string, unknown>) }
        : existing.typography,
    cta:
      patch.cta && typeof patch.cta === 'object' && !Array.isArray(patch.cta)
        ? { ...existing.cta, ...(patch.cta as Record<string, unknown>) }
        : existing.cta,
    assets: patch.assets !== undefined ? mergeById(existing.assets, patch.assets) : existing.assets,
    value_props:
      patch.value_props !== undefined ? mergeById(existing.value_props, patch.value_props) : existing.value_props,
  };
}

/** 校验并原子保存 production/launch/launch-brief.json。 */
export function saveLaunchBrief(
  root: string,
  raw: unknown,
  opts: { checkFiles?: boolean } = {},
): { brief: LaunchBrief; validation: LaunchValidationResult; path: string } {
  const { brief, result } = validateLaunchBrief(raw, { projectRoot: root, checkFiles: opts.checkFiles });
  if (!result.ok || !brief) {
    throw new Error(`launch-brief 校验未通过：\n  - ${result.errors.join('\n  - ')}`);
  }
  const stamped: LaunchBrief = { ...brief, updated_at: new Date().toISOString() };
  const target = launchBriefPath(root);
  atomicWrite(target, marshalIndent(stamped) + '\n', 0o644);
  return { brief: stamped, validation: result, path: target };
}

const ActLabel: Record<string, string> = {
  hook: 'Act 1 · Hook 开场钩子',
  contrast: 'Act 2 · Pain / Contrast 痛点反差',
  reveal: 'Act 3 · Product UI Reveal & Live Demo 真实产品演示',
  proof: 'Act 4 · Proof & Velocity Montage 能力与证据快切',
  cta: 'Act 5 · Brand Lockup & CTA 品牌收尾',
};

/** 将五幕快切分镜表渲染为可读 Markdown（production/launch/storyboard.md）。 */
export function renderStoryboardMarkdown(sb: LaunchStoryboard): string {
  const lines: string[] = [
    `# ${sb.title}`,
    '',
    `- 声音模式：${sb.audio_mode === 'voiceover' ? '短口播 + 配乐音效（voiceover）' : '纯音乐 + 节奏音效无旁白（music_sfx）'}`,
    `- 语言：${sb.language.toUpperCase()}`,
    `- 总时长：${sb.total_duration_seconds}s · 共 ${sb.shots.length} 镜`,
    '',
  ];
  let cursor = 0;
  for (const shot of sb.shots) {
    const start = cursor.toFixed(2);
    cursor += shot.duration_seconds;
    const end = cursor.toFixed(2);
    lines.push(`## ${shot.id} · ${ActLabel[shot.act] ?? shot.act}（${start}s – ${end}s · ${shot.duration_seconds}s）`);
    lines.push('');
    lines.push(`- **动态主标题**：${shot.headline}`);
    lines.push(`- **画面构图与动作**：${shot.visual_direction}`);
    if (shot.ui_demo) lines.push(`- **真实 UI 交互**：${shot.ui_demo}`);
    if (shot.asset_ids?.length) lines.push(`- **引用核实素材**：${shot.asset_ids.map((id) => `\`${id}\``).join('、')}`);
    if (shot.voiceover) lines.push(`- **短口播**：${shot.voiceover}`);
    if (shot.sfx_cues?.length) {
      const sfx = shot.sfx_cues.map((c) => `+${c.at_seconds}s [${c.kind ?? 'custom'}] ${c.cue}`).join('；');
      lines.push(`- **音效锚点**：${sfx}`);
    }
    if (shot.transition_in || shot.transition_out) {
      lines.push(`- **转场交接**：入场 ${shot.transition_in ?? '硬切'} → 出场 ${shot.transition_out ?? '硬切'}`);
    }
    if (shot.motion_effects?.length) {
      lines.push(`- **动效选型**：${shot.motion_effects.map((m) => `\`${m}\``).join('、')}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** 读取并校验五幕快切分镜表。 */
export function readLaunchStoryboard(
  root: string,
  brief?: LaunchBrief | null,
): { storyboard: LaunchStoryboard | null; result: LaunchValidationResult; path: string } {
  const file = launchStoryboardPath(root);
  if (!fs.existsSync(file)) {
    return { storyboard: null, result: { ok: false, errors: [], warnings: [] }, path: file };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return {
      storyboard: null,
      result: { ok: false, errors: [`${LaunchStoryboardFile} 不是合法 JSON：${(err as Error).message}`], warnings: [] },
      path: file,
    };
  }
  const checked = validateLaunchStoryboard(parsed, brief);
  return { ...checked, path: file };
}

/** 校验并原子保存 storyboard.json 及可读 storyboard.md。 */
export function saveLaunchStoryboard(
  root: string,
  raw: unknown,
  brief?: LaunchBrief | null,
): { storyboard: LaunchStoryboard; validation: LaunchValidationResult; json_path: string; md_path: string } {
  const { storyboard, result } = validateLaunchStoryboard(raw, brief);
  if (!result.ok || !storyboard) {
    throw new Error(`storyboard 校验未通过：\n  - ${result.errors.join('\n  - ')}`);
  }
  const stamped: LaunchStoryboard = { ...storyboard, updated_at: new Date().toISOString() };
  const jsonPath = launchStoryboardPath(root);
  const mdPath = launchStoryboardMdPath(root);
  atomicWrite(jsonPath, marshalIndent(stamped) + '\n', 0o644);
  atomicWrite(mdPath, renderStoryboardMarkdown(stamped), 0o644);
  return { storyboard: stamped, validation: result, json_path: jsonPath, md_path: mdPath };
}
