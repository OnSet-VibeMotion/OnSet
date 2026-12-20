/**
 * 产品发布赛道一镜到底节拍表（onetake-beats.json / onetake-beats.md）存储层与分镜映射。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import {
  computeDurationCV,
  emptyOneTakeMetrics,
  type ValidateOneTakeResult,
  validateOneTakeBeatSheet,
} from './onetake';
import {
  type LaunchBrief,
  type LaunchOneTakeBeatSheet,
  LaunchOneTakeBeatSheetFile,
  LaunchOneTakeBeatSheetMdFile,
  type LaunchSfxCue,
  type LaunchStoryboard,
  type LaunchValidationResult,
  type OneTakeValidationMetrics,
} from './types';

export function launchOneTakePath(root: string): string {
  return path.join(root, LaunchOneTakeBeatSheetFile);
}

export function launchOneTakeMdPath(root: string): string {
  return path.join(root, LaunchOneTakeBeatSheetMdFile);
}

export function renderOneTakeBeatSheetMarkdown(sheet: LaunchOneTakeBeatSheet): string {
  const cv = computeDurationCV(sheet.beats.map((b) => b.duration_seconds));
  const lines: string[] = [
    `# ${sheet.title}（One-Take 单舞台节拍表）`,
    '',
    `- 模式：one_take · 声音：${sheet.audio_mode} · 语言：${sheet.language.toUpperCase()}`,
    `- 总时长：${sheet.total_duration_seconds}s · 共 ${sheet.beats.length} 拍 · 时长变异系数 CV = ${cv.toFixed(3)}`,
    '',
    '## 三选一视觉概念（Concepts）',
    '',
  ];
  for (const c of sheet.concepts) {
    const mark = c.id === sheet.selected_concept_id ? '✅ **[已选定]** ' : '- ';
    lines.push(`${mark}\`${c.id}\`：${c.one_liner}${c.visual_hook ? `（视觉母题：${c.visual_hook}）` : ''}`);
  }
  lines.push('', '## 连续舞台节拍链（Carry-Anchor Beats）', '');
  let cursor = 0;
  for (const beat of sheet.beats) {
    const start = cursor.toFixed(2);
    cursor += beat.duration_seconds;
    lines.push(
      `### ${beat.id} · ${beat.act}（${start}s – ${cursor.toFixed(2)}s · ${beat.duration_seconds}s · hold ${beat.hold_ms}ms）`,
    );
    lines.push(`- **焦点文案**：${beat.headline}`);
    lines.push(`- **连续舞台动作**：${beat.visual_direction}`);
    if (beat.carry_anchor) {
      lines.push(
        `- **Carry Anchor**：\`${beat.carry_anchor}\`${beat.carry_to_anchor ? ` → \`${beat.carry_to_anchor}\`` : ''}`,
      );
    }
    if (beat.camera?.zoom !== undefined) {
      lines.push(
        `- **机位缩放**：${beat.camera.zoom}x${beat.camera.focus_selector ? `（聚焦 ${beat.camera.focus_selector}）` : ''}`,
      );
    }
    if (beat.ui_components?.length) {
      lines.push(`- **UI 复刻组件**：${beat.ui_components.map((u) => `\`${u}\``).join('、')}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function readOneTakeBeatSheet(
  root: string,
  brief?: LaunchBrief | null,
): ValidateOneTakeResult & { path: string } {
  const file = launchOneTakePath(root);
  if (!fs.existsSync(file)) {
    return {
      beatSheet: null,
      result: { ok: false, errors: [], warnings: [] },
      metrics: emptyOneTakeMetrics(),
      path: file,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return {
      beatSheet: null,
      result: {
        ok: false,
        errors: [`${LaunchOneTakeBeatSheetFile} 不是合法 JSON：${(err as Error).message}`],
        warnings: [],
      },
      metrics: emptyOneTakeMetrics(),
      path: file,
    };
  }
  return { ...validateOneTakeBeatSheet(parsed, { brief }), path: file };
}

export function saveOneTakeBeatSheet(
  root: string,
  raw: unknown,
  brief?: LaunchBrief | null,
): {
  beatSheet: LaunchOneTakeBeatSheet;
  validation: LaunchValidationResult;
  metrics: OneTakeValidationMetrics;
  json_path: string;
  md_path: string;
} {
  const checked = validateOneTakeBeatSheet(raw, { brief });
  if (!checked.result.ok || !checked.beatSheet) {
    throw new Error(`onetake 节拍表校验未通过：\n  - ${checked.result.errors.join('\n  - ')}`);
  }
  const stamped: LaunchOneTakeBeatSheet = { ...checked.beatSheet, updated_at: new Date().toISOString() };
  const jsonPath = launchOneTakePath(root);
  const mdPath = launchOneTakeMdPath(root);
  atomicWrite(jsonPath, marshalIndent(stamped) + '\n', 0o644);
  atomicWrite(mdPath, renderOneTakeBeatSheetMarkdown(stamped), 0o644);
  return {
    beatSheet: stamped,
    validation: checked.result,
    metrics: checked.metrics,
    json_path: jsonPath,
    md_path: mdPath,
  };
}

/** 将已校验的一镜到底节拍表映射为单镜头（one_take）LaunchStoryboard，无缝衔接 launch_cues。 */
export function oneTakeToStoryboard(sheet: LaunchOneTakeBeatSheet, sceneId = 'scene-001'): LaunchStoryboard {
  const allAssets = [...new Set(sheet.beats.flatMap((b) => b.asset_ids ?? []))];
  const sfxCues: LaunchSfxCue[] = [];
  let offset = 0;
  for (const beat of sheet.beats) {
    for (const cue of beat.sfx_cues ?? []) {
      sfxCues.push({
        at_seconds: Number((offset + cue.at_seconds).toFixed(3)),
        cue: cue.cue,
        ...(cue.kind ? { kind: cue.kind } : {}),
      });
    }
    offset += beat.duration_seconds;
  }
  const selected = sheet.concepts.find((c) => c.id === sheet.selected_concept_id);
  const carryChain = sheet.beats
    .map((b) => `${b.id}[${b.duration_seconds}s/hold ${b.hold_ms}ms]${b.carry_anchor ? `(${b.carry_anchor})` : ''}`)
    .join(' → ');
  return {
    schema: 1,
    production_mode: 'one_take',
    title: sheet.title,
    audio_mode: sheet.audio_mode,
    language: sheet.language,
    total_duration_seconds: sheet.total_duration_seconds,
    shots: [
      {
        id: sceneId,
        act: 'reveal',
        duration_seconds: sheet.total_duration_seconds,
        headline: selected?.one_liner ?? sheet.title,
        visual_direction: `One-Take 连续单舞台：${carryChain}`,
        ui_demo: 'Use vendor/onset-fx/onetake-camera.js + vendor/onset-fx/ui-kit.js crisp HTML UI rebuild kit.',
        ...(allAssets.length > 0 ? { asset_ids: allAssets } : {}),
        ...(sfxCues.length > 0 ? { sfx_cues: sfxCues } : {}),
      },
    ],
  };
}
