/**
 * 单集戏剧结构大纲与节拍表（production/story/outline.json 与 outline.md）的原子读写与渲染。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { goPathError } from '../gofmt';
import { marshalIndent } from '../gojson';
import {
  type StoryBible,
  type StoryOutline,
  StoryOutlineFile,
  StoryOutlineMdFile,
  type StoryValidationResult,
} from './types';
import { validateStoryOutline } from './validate_ledger';

const actLabels: Record<string, string> = {
  hook: '开场钩子',
  setup: '铺垫建置',
  conflict: '冲突升级',
  turn: '反转转折',
  climax: '高潮爆发',
  aftermath: '余韵落点',
  cliffhanger: '下集悬念',
};

function readOutlineJSON(file: string): unknown {
  let body: string;
  try {
    body = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`读取 ${file} 失败：${goPathError('open', file, err)}`, { cause: err });
  }
  try {
    return JSON.parse(body);
  } catch (err) {
    throw new Error(`解析 ${file} 失败：${(err as Error).message}`, { cause: err });
  }
}

/** 读取单集戏剧结构大纲（production/story/outline.json）。 */
export function readStoryOutline(
  projectRoot: string,
  bible?: StoryBible | null,
): { outline: StoryOutline | null; warnings: string[] } {
  const file = path.join(projectRoot, StoryOutlineFile);
  const raw = readOutlineJSON(file);
  if (raw === null) return { outline: null, warnings: [] };
  const { outline, result } = validateStoryOutline(raw, bible);
  if (!result.ok || !outline) {
    throw new Error(`Story Outline 校验失败（${file}）：${result.errors.join('；')}`);
  }
  return { outline, warnings: result.warnings };
}

/** 渲染人类可读的戏剧结构大纲（production/story/outline.md）。 */
export function renderOutlineMarkdown(outline: StoryOutline): string {
  const lines: string[] = [];
  const ep = outline.episode ? `（第 ${outline.episode} 集）` : '';
  lines.push(`# ${outline.title}${ep}`);
  lines.push('');
  lines.push(`- 梗概：${outline.logline}`);
  lines.push(`- 来源模式：${outline.input_mode === 'idea' ? '创意灵感扩写' : '现成故事改编'}`);
  if (outline.recap_opening) lines.push(`- 上集回顾开场：${outline.recap_opening}`);
  if (outline.cliffhanger_ending) lines.push(`- 下集悬念钩子：${outline.cliffhanger_ending}`);
  lines.push('');
  lines.push('## 戏剧节拍表');
  lines.push('');
  for (const beat of outline.beats) {
    const actName = actLabels[beat.act] ?? beat.act;
    const meta: string[] = [actName];
    if (beat.emotion) meta.push(`情绪：${beat.emotion}`);
    if (beat.intensity !== undefined) meta.push(`强度 ${beat.intensity}/10`);
    if (beat.silence_beat) meta.push('含无声留白拍');
    if (beat.estimated_seconds !== undefined) meta.push(`约 ${beat.estimated_seconds}s`);
    lines.push(`### ${beat.id} · ${beat.title}（${meta.join(' · ')}）`);
    lines.push('');
    lines.push(beat.summary);
    if (beat.location_id) lines.push(`- 场景：\`${beat.location_id}\``);
    if (beat.character_ids?.length) lines.push(`- 出场角色：${beat.character_ids.map((id) => `\`${id}\``).join('、')}`);
    if (beat.prop_ids?.length) lines.push(`- 关键道具：${beat.prop_ids.map((id) => `\`${id}\``).join('、')}`);
    if (beat.camera_plan) lines.push(`- 镜头语言：${beat.camera_plan}`);
    if (beat.audio_notes) lines.push(`- 声音编排：${beat.audio_notes}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** 校验并原子写入 outline.json，同时写出人类可读的 outline.md。 */
export function saveStoryOutline(
  projectRoot: string,
  raw: unknown,
  bible?: StoryBible | null,
): { outline: StoryOutline; json_path: string; md_path: string; validation: StoryValidationResult } {
  const { outline, result } = validateStoryOutline(raw, bible);
  if (!result.ok || !outline) {
    throw new Error(`Story Outline 校验失败：${result.errors.join('；')}`);
  }
  const stamped: StoryOutline = { ...outline, updated_at: new Date().toISOString() };
  const jsonPath = path.join(projectRoot, StoryOutlineFile);
  const mdPath = path.join(projectRoot, StoryOutlineMdFile);
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
  atomicWrite(jsonPath, marshalIndent(stamped) + '\n', 0o644);
  atomicWrite(mdPath, renderOutlineMarkdown(stamped), 0o644);
  return { outline: stamped, json_path: jsonPath, md_path: mdPath, validation: result };
}
