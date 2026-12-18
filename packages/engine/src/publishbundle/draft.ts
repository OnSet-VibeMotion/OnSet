/**
 * 规范 publish.md 的读写。
 *
 * 生成的 YAML frontmatter 与正文同时兼容：
 * - OnSet 内置发布校验（plugins/publishing/publish.ts）
 * - Desktop 发布页（PublishTab）
 * - 全部官方上传插件（xiaohongshu-upload / douyin-upload / bilibili-upload 的 readDraft()）
 */
import { stringify as stringifyYAML } from 'yaml';
import { compareBytes } from '../gojson';
import { parseFrontmatter } from '../validate/validate';
import { toPlain } from '../validate/yamlany';
import { assertSafeYamlFrontmatter, normalizeTags, probeVideoMeta, sha256Buffer, sha256File } from './draft_probe';
import type { PublishCoverImage, PublishDraftData, PublishManualCheck } from './types';

export { normalizeTags, probeVideoMeta, sha256Buffer, sha256File };

function cleanStringRecord(raw: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!raw) return undefined;
  const entries = Object.entries(raw)
    .map(([k, v]) => [k.trim(), String(v ?? '').trim()] as const)
    .filter(([k, v]) => k !== '' && v !== '')
    .sort(([a], [b]) => compareBytes(a, b));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function cleanTagsRecord(raw: Record<string, string[]> | undefined): Record<string, string[]> | undefined {
  if (!raw) return undefined;
  const entries = Object.entries(raw)
    .map(([k, v]) => [k.trim(), normalizeTags(v)] as const)
    .filter(([k]) => k !== '')
    .sort(([a], [b]) => compareBytes(a, b));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** 按 OnSet 规范生成完整 publish.md（YAML frontmatter + 全部 11 个标准章节）。 */
export function buildPublishMarkdown(input: PublishDraftData): string {
  const status = input.publish_status ?? (input.primary_title.trim() && input.video.path ? 'ready' : 'draft');
  const platform = input.platform?.trim() || 'unspecified';
  const workflow = input.workflow?.trim() || 'standalone';
  const generatedAt = input.generated_at?.trim() || new Date().toISOString();
  const hashtags = normalizeTags(input.hashtags);
  const platformTitles = cleanStringRecord(input.platform_titles);
  const platformHashtags = cleanTagsRecord(input.platform_hashtags);
  const platformCovers = cleanStringRecord(input.platform_covers);
  const coverPath = input.cover_path?.trim() || '';
  const coverTitleLines = input.cover_title_lines ?? [];
  const coverImages = (input.cover_images ?? []).map((img) => ({
    platform: img.platform,
    ratio: img.ratio,
    ...(img.orientation ? { orientation: img.orientation } : {}),
    path: img.path,
    ...(img.width_px !== undefined ? { width_px: img.width_px } : {}),
    ...(img.height_px !== undefined ? { height_px: img.height_px } : {}),
  }));

  const videoBlock: Record<string, unknown> = {
    path: input.video.path,
    sha256: input.video.sha256 ?? '',
    duration_seconds: input.video.duration_seconds ?? null,
    width_px: input.video.width_px ?? null,
    height_px: input.video.height_px ?? null,
    fps: input.video.fps ?? null,
    video_codec: input.video.video_codec ?? '',
    pixel_format: input.video.pixel_format ?? '',
    replacement_in_progress: false,
    audio_codec: input.video.audio_codec ?? '',
    audio_sample_rate_hz: input.video.audio_sample_rate_hz ?? null,
    audio_channels: input.video.audio_channels ?? null,
  };

  const coverBlock: Record<string, unknown> = {
    ...(coverPath ? { path: coverPath } : {}),
    ...(platformCovers ? { platform_covers: platformCovers } : {}),
    title_lines: coverTitleLines,
    line_count: coverTitleLines.length,
    frame: 0,
    source_type: coverPath ? 'image' : 'unconfirmed',
    source_path: coverPath,
    images: coverImages,
  };

  const copyBlock: Record<string, unknown> = {
    primary_title: input.primary_title,
    introduction: input.introduction,
    hashtags,
    ...(platformTitles ? { platform_titles: platformTitles } : {}),
    ...(platformHashtags ? { platform_hashtags: platformHashtags } : {}),
  };

  const audioKnownNone = input.video.audio_codec === 'none';
  const defaultAudioCheck: PublishManualCheck = audioKnownNone
    ? { status: 'not_applicable', note: 'no_audio_track' }
    : { status: 'pending', note: '' };
  const keepCheck = (key: string, fallback: PublishManualCheck): PublishManualCheck => {
    const existing = input.manual_checks?.[key];
    if (!existing || typeof existing.status !== 'string' || existing.status.trim() === '') return { ...fallback };
    if ((key === 'headphones' || key === 'phone_speaker') && audioKnownNone) return { ...defaultAudioCheck };
    return { status: existing.status.trim(), note: existing.note ?? '' };
  };
  const manualChecks: Record<string, PublishManualCheck> = {
    headphones: keepCheck('headphones', defaultAudioCheck),
    phone_speaker: keepCheck('phone_speaker', defaultAudioCheck),
    cover_preview: keepCheck('cover_preview', { status: 'pending', note: '' }),
    rights_confirmed: keepCheck('rights_confirmed', { status: 'pending', note: '' }),
  };

  const frontmatterObj: Record<string, unknown> = {
    schema_version: 1,
    workflow,
    publish_status: status,
    platform,
    generated_at: generatedAt,
    video: videoBlock,
    cover: coverBlock,
    copy: copyBlock,
    credits: { required: Boolean(input.credits_required), text: input.credits_text ?? '' },
    manual_checks: manualChecks,
    evidence: {
      approval: '',
      machine_qc: '',
      visual_checklist: '',
      sound_checklist: '',
      asset_ledger: '',
      rights: [],
    },
  };

  const yamlText = stringifyYAML(frontmatterObj, { lineWidth: 0, aliasDuplicateObjects: false }).trimEnd();
  const fmtVal = (v: unknown) => (v === null || v === undefined ? 'null' : String(v));
  const tagLine = hashtags.map((t) => `#${t}`).join(' ');
  const todo: string[] = [];
  if (!input.video.path) todo.push('- final_video_missing');
  if (!input.primary_title.trim()) todo.push('- primary_title_missing');
  if (!coverPath) todo.push('- cover_unconfirmed');

  return [
    '---',
    yamlText,
    '---',
    '',
    '## 发布状态',
    '',
    `\`${status}\``,
    '',
    '## 发布平台',
    '',
    `\`${platform}\``,
    '',
    '## 主标题',
    '',
    '~~~text',
    input.primary_title,
    '~~~',
    '',
    '## 发布介绍',
    '',
    '~~~text',
    input.introduction,
    '~~~',
    '',
    '## 话题标签',
    '',
    tagLine,
    '',
    '## 封面文字',
    '',
    '~~~text',
    coverTitleLines.join('\n'),
    '~~~',
    '',
    '## 素材署名',
    '',
    input.credits_required && input.credits_text ? input.credits_text : '无需署名',
    '',
    '## 成片规格与 SHA-256',
    '',
    '| 字段 | 值 |',
    '| --- | --- |',
    `| path | ${fmtVal(videoBlock.path)} |`,
    `| sha256 | ${fmtVal(videoBlock.sha256)} |`,
    `| duration_seconds | ${fmtVal(videoBlock.duration_seconds)} |`,
    `| width_px | ${fmtVal(videoBlock.width_px)} |`,
    `| height_px | ${fmtVal(videoBlock.height_px)} |`,
    `| fps | ${fmtVal(videoBlock.fps)} |`,
    `| video_codec | ${fmtVal(videoBlock.video_codec)} |`,
    `| pixel_format | ${fmtVal(videoBlock.pixel_format)} |`,
    `| replacement_in_progress | false |`,
    `| audio_codec | ${fmtVal(videoBlock.audio_codec)} |`,
    `| audio_sample_rate_hz | ${fmtVal(videoBlock.audio_sample_rate_hz)} |`,
    `| audio_channels | ${fmtVal(videoBlock.audio_channels)} |`,
    '',
    '## 证据索引',
    '',
    '| 字段 | 路径 |',
    '| --- | --- |',
    '| approval | 未提供 |',
    '| machine_qc | 未提供 |',
    '| visual_checklist | 未提供 |',
    '| sound_checklist | 未提供 |',
    '| asset_ledger | 未提供 |',
    '| rights | 未提供 |',
    '',
    '## 发布前人工检查',
    '',
    '| 检查 | 状态 | 备注 |',
    '| --- | --- | --- |',
    `| headphones | ${manualChecks.headphones.status} | ${manualChecks.headphones.note ?? ''} |`,
    `| phone_speaker | ${manualChecks.phone_speaker.status} | ${manualChecks.phone_speaker.note ?? ''} |`,
    `| cover_preview | ${manualChecks.cover_preview.status} | ${manualChecks.cover_preview.note ?? ''} |`,
    `| rights_confirmed | ${manualChecks.rights_confirmed.status} | ${manualChecks.rights_confirmed.note ?? ''} |`,
    '',
    '## 未完成事项',
    '',
    ...(todo.length > 0 ? todo : ['- none']),
    '',
  ].join('\n');
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asStr(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asNumOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** 解析 publish.md 的 YAML frontmatter，还原结构化 PublishDraftData。 */
export function parsePublishDraft(markdown: string, fileLabel = 'publish.md'): PublishDraftData {
  assertSafeYamlFrontmatter(markdown, fileLabel);
  const [raw] = parseFrontmatter(fileLabel, markdown);
  const data = asObj(raw === null ? {} : toPlain(raw));
  const video = asObj(data.video);
  const cover = asObj(data.cover);
  const copy = asObj(data.copy);
  const credits = asObj(data.credits);

  const rawChecks = asObj(data.manual_checks);
  const manualChecks: Record<string, PublishManualCheck> = {};
  for (const [k, v] of Object.entries(rawChecks)) {
    const obj = asObj(v);
    if (asStr(obj.status)) manualChecks[k] = { status: asStr(obj.status), note: asStr(obj.note) };
  }

  const rawImages = Array.isArray(cover.images) ? cover.images : [];
  const coverImages: PublishCoverImage[] = rawImages
    .map((entry) => asObj(entry))
    .filter((entry) => asStr(entry.path) !== '')
    .map((entry) => ({
      platform: asStr(entry.platform),
      ratio: asStr(entry.ratio),
      ...(asStr(entry.orientation) ? { orientation: asStr(entry.orientation) } : {}),
      path: asStr(entry.path),
      ...(typeof entry.width_px === 'number' ? { width_px: entry.width_px } : {}),
      ...(typeof entry.height_px === 'number' ? { height_px: entry.height_px } : {}),
    }));

  const rawPlatformCovers = asObj(cover.platform_covers);
  const platformCovers: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawPlatformCovers)) {
    if (typeof v === 'string' && v.trim() !== '') platformCovers[k] = v.trim();
  }
  for (const img of coverImages) {
    if (img.platform && img.path && !platformCovers[img.platform]) platformCovers[img.platform] = img.path;
  }

  const rawPlatformTitles = asObj(copy.platform_titles);
  const platformTitles: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawPlatformTitles)) {
    if (typeof v === 'string' && v.trim() !== '') platformTitles[k] = v;
  }

  const rawPlatformHashtags = asObj(copy.platform_hashtags);
  const platformHashtags: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(rawPlatformHashtags)) {
    if (Array.isArray(v)) platformHashtags[k] = normalizeTags(v.map(String));
  }

  const coverPath = asStr(cover.path) || coverImages[0]?.path || asStr(cover.source_path) || '';
  const statusRaw = asStr(data.publish_status);
  const publish_status =
    statusRaw === 'draft' || statusRaw === 'pending_manual_checks' || statusRaw === 'blocked' || statusRaw === 'ready'
      ? statusRaw
      : 'draft';

  return {
    publish_status,
    platform: asStr(data.platform) || 'unspecified',
    workflow: asStr(data.workflow) || 'standalone',
    generated_at: asStr(data.generated_at) || undefined,
    primary_title: asStr(copy.primary_title),
    introduction: asStr(copy.introduction),
    hashtags: Array.isArray(copy.hashtags) ? normalizeTags(copy.hashtags.map(String)) : [],
    ...(Object.keys(platformTitles).length > 0 ? { platform_titles: platformTitles } : {}),
    ...(Object.keys(platformHashtags).length > 0 ? { platform_hashtags: platformHashtags } : {}),
    video: {
      path: asStr(video.path),
      sha256: asStr(video.sha256),
      duration_seconds: asNumOrNull(video.duration_seconds),
      width_px: asNumOrNull(video.width_px),
      height_px: asNumOrNull(video.height_px),
      fps: asNumOrNull(video.fps),
      video_codec: asStr(video.video_codec),
      pixel_format: asStr(video.pixel_format),
      audio_codec: asStr(video.audio_codec),
      audio_sample_rate_hz: asNumOrNull(video.audio_sample_rate_hz),
      audio_channels: asNumOrNull(video.audio_channels),
    },
    ...(coverPath ? { cover_path: coverPath } : {}),
    ...(Object.keys(platformCovers).length > 0 ? { platform_covers: platformCovers } : {}),
    ...(coverImages.length > 0 ? { cover_images: coverImages } : {}),
    ...(Array.isArray(cover.title_lines) ? { cover_title_lines: cover.title_lines.map(String) } : {}),
    credits_required: credits.required === true,
    credits_text: asStr(credits.text),
    ...(Object.keys(manualChecks).length > 0 ? { manual_checks: manualChecks } : {}),
  };
}
