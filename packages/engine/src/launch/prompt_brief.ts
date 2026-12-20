/**
 * 组合交给编排工具的「产品发布品牌简报与五幕分镜」动态上下文段。
 *
 * 非产品发布项目（没有 launch.yaml 且没有 production/launch/launch-brief.json）一律返回空串，
 * 确保口播 / 卡点 / 歌曲 / 讲故事等既有流程的提示词与金样逐字节不变。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as flow from '../flow';
import { readOneTakeBeatSheet } from './onetake_store';
import { launchBriefPath, launchEnabled, readLaunchBrief, readLaunchStoryboard } from './store';
import { type LaunchBrief, LaunchFlow, type LaunchOneTakeBeatSheet, type LaunchStoryboard } from './types';

export interface LaunchPromptBrief {
  active: boolean;
  text: string;
  digest: string;
}

function formatBriefLines(brief: LaunchBrief): string[] {
  const lines: string[] = [];
  const audioLabel = brief.audio_mode === 'voiceover' ? '短口播 + 配乐音效' : '纯音乐 + 节奏音效无旁白';
  lines.push(`### 已核实产品发布简报（launch-brief.json）：${brief.product_name}`);
  lines.push(`- 标语（Tagline）：${brief.tagline}`);
  lines.push(`- 目标受众：${brief.target_audience}`);
  lines.push(
    `- 规格：${brief.duration_seconds}s · ${brief.aspect_ratio} · ${brief.language.toUpperCase()} · ${audioLabel}`,
  );
  if (brief.source_url) lines.push(`- 官方来源 URL：${brief.source_url}`);
  if (brief.brand_kit_id) lines.push(`- 关联品牌包：${brief.brand_kit_id}`);

  const p = brief.palette;
  const paletteParts = [`bg=${p.bg}`, `text=${p.text}`, `accent=${p.accent}`];
  if (p.surface) paletteParts.push(`surface=${p.surface}`);
  if (p.muted) paletteParts.push(`muted=${p.muted}`);
  if (p.accent_2) paletteParts.push(`accent_2=${p.accent_2}`);
  lines.push(`- 核实品牌色板：${paletteParts.join(' / ')}`);

  const t = brief.typography;
  lines.push(
    `- 离线字体层级：display=${t.display_font}；body=${t.body_font}` + (t.mono_font ? `；mono=${t.mono_font}` : ''),
  );

  lines.push('');
  lines.push('已核实真实素材清单（渲染镜头时只允许使用以下核实路径，严禁伪造 Logo 或占位图）：');
  for (const a of brief.assets) {
    lines.push(`- \`${a.id}\` [${a.kind} / ${a.source}] ${a.label} → \`${a.path}\``);
  }

  lines.push('');
  lines.push('已核实核心卖点与产品事实（严禁杜撰未核实数据指标）：');
  for (const vp of brief.value_props) {
    lines.push(`- \`${vp.id}\` ${vp.text}（来源：${vp.source}）`);
  }

  lines.push('');
  lines.push(
    `- 片尾 CTA：${brief.cta.headline}` +
      (brief.cta.url ? ` | ${brief.cta.url}` : '') +
      (brief.cta.action_label ? `（${brief.cta.action_label}）` : ''),
  );
  if (brief.brand_rules?.length) {
    lines.push(`- 品牌硬规则：${brief.brand_rules.join('；')}`);
  }
  return lines;
}

function formatStoryboardSummary(sb: LaunchStoryboard): string[] {
  const lines: string[] = [];
  lines.push(`### 已保存五幕快切分镜（${sb.title} · ${sb.total_duration_seconds}s · ${sb.shots.length} 镜）`);
  for (const shot of sb.shots) {
    const sfxCount = shot.sfx_cues?.length ?? 0;
    lines.push(
      `- \`${shot.id}\` [${shot.act} · ${shot.duration_seconds}s] ${shot.headline}` +
        (sfxCount > 0 ? `（${sfxCount} 条 SFX）` : ''),
    );
  }
  return lines;
}

function formatOneTakeSummary(sheet: LaunchOneTakeBeatSheet): string[] {
  const selected = sheet.concepts.find((c) => c.id === sheet.selected_concept_id);
  const lines: string[] = [
    `### 已保存一镜到底节拍表（${sheet.title} · ${sheet.total_duration_seconds}s · ${sheet.beats.length} 拍 · one_take）`,
  ];
  if (selected) lines.push(`- 选定单句概念（\`${selected.id}\`）：${selected.one_liner}`);
  for (const beat of sheet.beats) {
    lines.push(
      `- \`${beat.id}\` [${beat.act} · ${beat.duration_seconds}s · hold ${beat.hold_ms}ms] ${beat.headline}` +
        (beat.carry_anchor ? ` → carry \`${beat.carry_anchor}\`` : ''),
    );
  }
  return lines;
}

/** 为产品发布项目生成动态注入的简报与分镜摘要；非产品发布项目返回空。 */
export function launchPromptBrief(root: string): LaunchPromptBrief {
  const rec = flow.flowRecord(root);
  const isLaunch = rec?.id === LaunchFlow || launchEnabled(root) || fs.existsSync(launchBriefPath(root));
  if (!isLaunch) return { active: false, text: '', digest: '' };

  const briefRes = readLaunchBrief(root);
  const sbRes = readLaunchStoryboard(root, briefRes.brief);
  const otRes = readOneTakeBeatSheet(root, briefRes.brief);
  const sections: string[] = [];
  if (briefRes.brief) sections.push(formatBriefLines(briefRes.brief).join('\n'));
  if (otRes.beatSheet) sections.push(formatOneTakeSummary(otRes.beatSheet).join('\n'));
  if (sbRes.storyboard) sections.push(formatStoryboardSummary(sbRes.storyboard).join('\n'));
  if (sections.length === 0) return { active: false, text: '', digest: '' };

  const text = `## 产品发布简报与分镜上下文（自动注入，不可篡改真实事实）\n\n${sections.join('\n\n')}\n`;
  const digest = crypto.createHash('sha256').update(text).digest('hex');
  return { active: true, text, digest };
}
