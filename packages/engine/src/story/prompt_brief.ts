/**
 * 组合交给编排工具的「故事设定集与连载前情提要」动态上下文段。
 *
 * 非讲故事项目（没有 story.yaml 且没有 production/story/story-bible.json）一律返回空串，
 * 确保口播 / 卡点 / 歌曲等既有流程的提示词与金样逐字节不变。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as flow from '../flow';
import { computeContinuity, resolveStoryLedger } from './ledger';
import { readStoryOutline } from './outline';
import { projectBiblePath, readStoryConfig, resolveStoryBible, resolveStorySeriesId, storyEnabled } from './store';
import { type StoryBible, type StoryContinuity, StoryFlow } from './types';

export interface StoryPromptBrief {
  active: boolean;
  text: string;
  digest: string;
}

function formatBibleLines(bible: StoryBible): string[] {
  const lines: string[] = [];
  lines.push(`### 故事设定集（Story Bible）：${bible.title}（${bible.mode === 'series' ? '连载' : '单集'}）`);
  if (bible.premise) lines.push(`- 故事前提：${bible.premise}`);
  const worldParts: string[] = [];
  if (bible.world.era) worldParts.push(`时代/背景：${bible.world.era}`);
  if (bible.world.genre) worldParts.push(`类型：${bible.world.genre}`);
  if (bible.world.tone) worldParts.push(`基调：${bible.world.tone}`);
  if (bible.world.visual_style) worldParts.push(`视觉风格偏好：${bible.world.visual_style}`);
  if (bible.world.default_canvas) worldParts.push(`默认画幅：${bible.world.default_canvas}`);
  if (worldParts.length > 0) lines.push(`- 世界观：${worldParts.join('；')}`);
  if (bible.world.color_mood) {
    const cm: string[] = [];
    if (bible.world.color_mood.palette?.length) cm.push(`主色板 ${bible.world.color_mood.palette.join(' / ')}`);
    if (bible.world.color_mood.lighting) cm.push(`光影 ${bible.world.color_mood.lighting}`);
    if (bible.world.color_mood.atmosphere) cm.push(`氛围 ${bible.world.color_mood.atmosphere}`);
    if (cm.length > 0) lines.push(`- 色彩与光影：${cm.join('；')}`);
  }
  if (bible.world.rules?.length) {
    lines.push(`- 世界观硬规则：${bible.world.rules.join('；')}`);
  }
  if (bible.characters.length > 0) {
    lines.push('');
    lines.push('角色表（跨镜与跨集必须严格保持外观、服装、色板、音色与角色包一致）：');
    for (const c of bible.characters) {
      const attrs: string[] = [`角色定位 ${c.role}`];
      if (c.appearance) attrs.push(`外观：${c.appearance}`);
      if (c.costume) attrs.push(`服装：${c.costume}`);
      if (c.signature_colors?.length) attrs.push(`特征色：${c.signature_colors.join('/')}`);
      if (c.expressions?.length) attrs.push(`常用表情：${c.expressions.join('、')}`);
      if (c.voxel_skin) {
        const vs = [c.voxel_skin.head, c.voxel_skin.torso, c.voxel_skin.outfit].filter(Boolean).join('/');
        if (vs) attrs.push(`体素皮肤：${vs}`);
      }
      if (c.voice) attrs.push(`音色：${c.voice}`);
      if (c.cast_id) attrs.push(`cast_id：${c.cast_id}`);
      lines.push(`- \`${c.id}\` ${c.name}：${attrs.join('；')}`);
    }
  }
  if (bible.locations.length > 0) {
    lines.push('');
    lines.push('常驻场景表（优先配合共享舞台与多机位复用，并按底噪字段配置环境音床）：');
    for (const loc of bible.locations) {
      const attrs: string[] = [];
      if (loc.time_of_day) attrs.push(`时段：${loc.time_of_day}`);
      if (loc.weather) attrs.push(`天气：${loc.weather}`);
      if (loc.lighting_temp) attrs.push(`光影色温：${loc.lighting_temp}`);
      if (loc.ambience) attrs.push(`环境底噪：${loc.ambience}`);
      if (loc.stage_id) attrs.push(`共享舞台：${loc.stage_id}`);
      if (loc.description) attrs.push(loc.description);
      lines.push(`- \`${loc.id}\` ${loc.name}${attrs.length > 0 ? `：${attrs.join('；')}` : ''}`);
    }
  }
  if (bible.props.length > 0) {
    lines.push('');
    lines.push('关键道具表（跨镜与跨集保持视觉特征一致）：');
    for (const prop of bible.props) {
      const extra: string[] = [prop.visual_traits];
      if (prop.story_role) extra.push(`作用：${prop.story_role}`);
      if (prop.owner_character_id) extra.push(`归属：\`${prop.owner_character_id}\``);
      lines.push(`- \`${prop.id}\` ${prop.name}：${extra.join('；')}`);
    }
  }
  return lines;
}

function formatContinuityLines(continuity: StoryContinuity, currentEpisode?: number): string[] {
  if (continuity.prior_episodes.length === 0) return [];
  const lines: string[] = [];
  const targetLabel = currentEpisode ? `第 ${currentEpisode} 集` : '本集';
  lines.push(`### 连载前情提要与未回收伏笔（自动注入 ${targetLabel} 创作上下文）`);
  lines.push('');
  lines.push('前情回顾：');
  for (const ep of continuity.prior_episodes) {
    lines.push(`- 第 ${ep.episode} 集《${ep.title}》：${ep.recap}`);
  }
  if (continuity.previous_cliffhanger) {
    const ch = continuity.previous_cliffhanger;
    lines.push(`- 上集片尾悬念（第 ${ch.episode} 集《${ch.title}》）：${ch.text}`);
  }
  const states = Object.values(continuity.current_character_states);
  if (states.length > 0) {
    lines.push('');
    lines.push('角色当前状态（截至上一集结束）：');
    for (const st of states) {
      const parts: string[] = [];
      if (st.location_id) parts.push(`位置 \`${st.location_id}\``);
      if (st.status) parts.push(`状态：${st.status}`);
      if (st.relationships) parts.push(`关系：${st.relationships}`);
      if (st.props_held?.length) parts.push(`持有道具：${st.props_held.map((p) => `\`${p}\``).join('、')}`);
      lines.push(`- \`${st.character_id}\`（EP${st.updated_in_episode}）：${parts.join('；')}`);
    }
  }
  if (continuity.open_foreshadowing.length > 0) {
    lines.push('');
    lines.push('尚未回收的伏笔（编写大纲与剧本时决定本集推进、呼应或回收哪些伏笔）：');
    for (const f of continuity.open_foreshadowing) {
      lines.push(`- \`${f.id}\`（EP${f.planted_in_episode} 埋设）：${f.summary}${f.clue ? `（线索：${f.clue}）` : ''}`);
    }
  }
  return lines;
}

/**
 * 组合当前项目的故事上下文注入段（Story Bible + Outline 概况 + 连载前情与伏笔）。
 * 当项目未启用故事赛道且无 Story Bible 时返回空串，保证非故事流程提示词 0 字节变化。
 */
export function storyPromptBrief(seriesRoot: string, projectRoot: string): StoryPromptBrief {
  const flowRec = flow.flowRecord(projectRoot);
  if (flowRec && flowRec.id !== StoryFlow) {
    return { active: false, text: '', digest: '' };
  }
  const hasConfig = storyEnabled(projectRoot);
  const hasLocalBible = fs.existsSync(projectBiblePath(projectRoot));
  if (!hasConfig && !hasLocalBible && flowRec?.id !== StoryFlow) {
    return { active: false, text: '', digest: '' };
  }

  let resolvedBible;
  try {
    resolvedBible = resolveStoryBible(projectRoot, seriesRoot);
  } catch {
    resolvedBible = { bible: null, source: 'none' as const, path: '', warnings: [] };
  }

  let cfg = null;
  try {
    cfg = readStoryConfig(projectRoot);
  } catch {
    cfg = null;
  }
  const rel = resolveStorySeriesId(projectRoot);
  const episode = rel.episode ?? cfg?.episode;
  const mode = rel.seriesId || cfg?.mode === 'series' ? 'series' : 'single';

  const lines: string[] = [];
  lines.push('## 当前故事项目上下文（Story Context）');
  const metaParts = [
    `形态：${mode === 'series' ? '连载（series）' : '单集（single）'}`,
    `输入方式：${cfg?.input_mode === 'idea' ? '创意灵感扩写（idea）' : '现成故事改编（source）'}`,
  ];
  if (rel.seriesId) metaParts.push(`连载专栏：${rel.seriesId}`);
  if (episode !== undefined) metaParts.push(`当前集数：第 ${episode} 集`);
  if (cfg?.recap_opening) metaParts.push('开启「上集回顾」开场');
  if (cfg?.cliffhanger_ending) metaParts.push('开启「下集悬念」片尾钩子');
  lines.push(`- ${metaParts.join(' · ')}`);

  if (resolvedBible.bible) {
    lines.push('');
    lines.push(...formatBibleLines(resolvedBible.bible));
  } else {
    lines.push(
      '- Story Bible 尚未建立：请先通过 `story_bible_set()` 落盘 `production/story/story-bible.json` 并经 `story_bible_validate()` 校验后再推进剧本与分镜。',
    );
  }

  try {
    const { outline } = readStoryOutline(projectRoot, resolvedBible.bible);
    if (outline) {
      lines.push('');
      lines.push(`### 本集已登记大纲（${outline.beats.length} 个戏剧节拍）`);
      lines.push(`- 标题：《${outline.title}》 · 梗概：${outline.logline}`);
      if (outline.recap_opening) lines.push(`- 上集回顾设计：${outline.recap_opening}`);
      if (outline.cliffhanger_ending) lines.push(`- 下集悬念设计：${outline.cliffhanger_ending}`);
    }
  } catch {
    // 大纲尚未写完或损坏时不阻断提示词组合，由 story_status / story_outline_show 暴露。
  }

  if (mode === 'series') {
    try {
      const ledgerRes = resolveStoryLedger(projectRoot, seriesRoot, rel.seriesId ?? '', resolvedBible.bible);
      const continuity = computeContinuity(ledgerRes.ledger, episode);
      const contLines = formatContinuityLines(continuity, episode);
      if (contLines.length > 0) {
        lines.push('');
        lines.push(...contLines);
      }
    } catch {
      // 忽略损坏账本，由 story_episode_list 暴露。
    }
  }

  const text = lines.join('\n') + '\n';
  const digest = crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
  return { active: true, text, digest };
}
