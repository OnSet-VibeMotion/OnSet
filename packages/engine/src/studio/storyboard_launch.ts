/**
 * 分镜审核页对产品发布赛道（production/launch/storyboard.json）的读取适配：
 * 让审核页直接展示与 gate-launch-storyboard 绑定的 Launch 分镜表（标题、五幕、画面描述、真实 UI 演示、
 * 音效锚点与时长），确保镜头制备后经 launch_storyboard_set 修改的内容即时同步，且纯视觉镜头无需 timing 块也能显示时长。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as launch from '../launch';
import { localRFC3339 } from './script';
import type { StoryboardMotionEffect, StoryboardResponse, StoryboardScene, StoryboardStyle } from './storyboard';

const ActChapter: Record<launch.LaunchAct, string> = {
  hook: 'Act 1 · Hook 开场钩子',
  contrast: 'Act 2 · Contrast 痛点反差',
  reveal: 'Act 3 · Reveal 产品演示',
  proof: 'Act 4 · Proof 证据快切',
  cta: 'Act 5 · CTA 品牌定版',
};

function formatShotPrompt(shot: launch.LaunchShot): string {
  const lines: string[] = [shot.visual_direction];
  if (shot.ui_demo) lines.push(`- **真实 UI 交互**：${shot.ui_demo}`);
  if (shot.asset_ids?.length) lines.push(`- **核实素材**：${shot.asset_ids.map((a) => `\`${a}\``).join('、')}`);
  if (shot.sfx_cues?.length) {
    lines.push(
      `- **音效锚点**：${shot.sfx_cues.map((c) => `+${c.at_seconds}s [${c.kind ?? 'custom'}] ${c.cue}`).join('；')}`,
    );
  }
  if (shot.transition_in || shot.transition_out) {
    lines.push(`- **转场交接**：${shot.transition_in ?? '硬切'} → ${shot.transition_out ?? '硬切'}`);
  }
  return lines.join('\n');
}

export interface LaunchStoryboardViewDeps {
  resolveStyle: (raw: string) => StoryboardStyle;
  resolveMotions: (raw?: readonly string[]) => StoryboardMotionEffect[] | undefined;
  rendered: ReadonlyMap<string, boolean>;
}

/** 读取 production/launch/storyboard.json 填充 StoryboardResponse；文件不存在时返回 false。 */
export function fillLaunchStoryboard(root: string, out: StoryboardResponse, deps: LaunchStoryboardViewDeps): boolean {
  const sbFile = launch.launchStoryboardPath(root);
  if (!fs.existsSync(sbFile)) return false;

  out.source = 'launch';
  out.plan_path = launch.LaunchStoryboardFile;
  try {
    out.updated_at = localRFC3339(fs.statSync(sbFile).mtime);
  } catch {
    // 忽略 stat 异常。
  }
  if (fs.existsSync(launch.launchStoryboardMdPath(root))) {
    out.doc_path = launch.LaunchStoryboardMdFile;
  }

  const briefRes = launch.readLaunchBrief(root);
  if (briefRes.brief) {
    const p = briefRes.brief.palette;
    out.look = {
      background: p.bg,
      ink: p.text,
      accent: p.accent,
      ...(p.surface ? { surface: p.surface } : {}),
      ...(p.accent_2 ? { accent_2: p.accent_2 } : {}),
    };
  }

  const sbRes = launch.readLaunchStoryboard(root, briefRes.brief);
  if (!sbRes.storyboard) {
    out.parse_error = sbRes.result.errors.join('；') || `${launch.LaunchStoryboardFile} 校验未通过`;
    return true;
  }

  for (const shot of sbRes.storyboard.shots) {
    const relDir = `scenes/${shot.id}`;
    const absDir = path.join(root, relDir);
    const sceneJsonFile = path.join(absDir, 'scene.json');
    let created = false;
    let filmStyle = '';
    let sceneMotions: string[] | undefined;
    if (fs.existsSync(sceneJsonFile)) {
      created = true;
      try {
        const raw = JSON.parse(fs.readFileSync(sceneJsonFile, 'utf8')) as Record<string, unknown>;
        if (typeof raw.film_style === 'string' && raw.film_style !== '') filmStyle = raw.film_style;
        if (Array.isArray(raw.motion_effects)) {
          sceneMotions = raw.motion_effects.filter((x): x is string => typeof x === 'string');
        }
      } catch {
        // scene.json 损坏时仍以已绑定的 Launch 分镜为准。
      }
    }
    const motions = deps.resolveMotions(shot.motion_effects?.length ? shot.motion_effects : sceneMotions);
    const item: StoryboardScene = {
      id: shot.id,
      dir: relDir,
      chapter: ActChapter[shot.act] ?? shot.act,
      visual_role: shot.act,
      summary: shot.headline,
      ...(filmStyle ? { film_style: filmStyle } : {}),
      style: deps.resolveStyle(filmStyle),
      ...(motions ? { motion_effects: motions } : {}),
      text: shot.voiceover || shot.headline,
      seconds: shot.duration_seconds,
      prompt: { path: launch.LaunchStoryboardFile, content: formatShotPrompt(shot) },
      created,
      rendered: deps.rendered.get(path.resolve(absDir)) ?? false,
    };
    out.scenes.push(item);
  }
  return true;
}
