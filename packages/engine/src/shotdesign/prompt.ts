/**
 * Compiles a structured ShotDesign into a concise, unambiguous Shot Design Contract
 * section automatically injected into OnSet's scene rendering & director prompts.
 */
import { formatG } from '../gofmt';
import { getShotPattern } from '../shotpatterns';
import {
  blockRoleLabel,
  CAMERA_MOVE_META,
  getShowcaseFx,
  PACING_MOOD_META,
  SHOT_SUBJECT_META,
  TEXT_DENSITY_META,
  TRANSITION_IN_META,
} from './catalog';
import { resolveEffectiveShotDesign } from './freeze';
import { mapShotDesignMotion } from './motion_map';
import { readSceneShotDesign, readShotDesigns, ShotDesignsRelPath } from './schema';
import type { EnumOptionMeta, NormalizedBox, ShotDesign } from './types';

function labelOf<T extends string>(meta: readonly EnumOptionMeta<T>[], id?: T): string {
  if (!id) return '';
  const hit = meta.find((m) => m.id === id);
  return hit ? `${hit.label.zh}（${id}）` : id;
}

function fmtPct(v: number): string {
  return `${formatG(Math.round(v * 10000) / 100)}%`;
}

function fmtBox(box: NormalizedBox): string {
  return `x=${fmtPct(box.x)}, y=${fmtPct(box.y)}, w=${fmtPct(box.w)}, h=${fmtPct(box.h)}`;
}

/**
 * Compile one ShotDesign into a concise, actionable prompt section for the renderer/director.
 */
export function formatShotDesignForPrompt(design: ShotDesign): string {
  const lines: string[] = [`镜头视觉设计契约（强制参考，来自 ${ShotDesignsRelPath} · sceneId=${design.sceneId}）：`];

  const pattern = design.patternId ? getShotPattern(design.patternId) : undefined;
  const fx = design.fxComponent ? getShowcaseFx(design.fxComponent) : undefined;

  if (pattern) {
    lines.push(
      `- 选定镜头模式：${pattern.title.zh} / ${pattern.title.en}（${pattern.id}，渲染层 ${pattern.renderTech}）— ${pattern.summary.zh}`,
    );
  }
  if (fx) {
    const runtimeNote = fx.modulePath
      ? `直接导入 \`${fx.exportName}\` from \`'${fx.modulePath}'\`${fx.needsThree ? '（需配 three importmap: ./vendor/three/three.module.js）' : ''}`
      : '使用前景/中景/背景多层 2.5D 景深视差结构（纯 CSS/SVG/SceneKit 确定性求值）';
    lines.push(`- 选定特效组件：${fx.title.zh}（${fx.id}）— ${runtimeNote}。`);
  }

  const grammar: string[] = [];
  if (design.subject) grammar.push(`画面主角=${labelOf(SHOT_SUBJECT_META, design.subject)}`);
  if (design.cameraMove) grammar.push(`运镜=${labelOf(CAMERA_MOVE_META, design.cameraMove)}`);
  if (design.pacingMood) grammar.push(`节奏情绪=${labelOf(PACING_MOOD_META, design.pacingMood)}`);
  if (design.textDensity) grammar.push(`字量=${labelOf(TEXT_DENSITY_META, design.textDensity)}`);
  if (design.transitionIn && design.transitionIn !== 'auto') {
    grammar.push(`入场转场=${labelOf(TRANSITION_IN_META, design.transitionIn)}`);
  }
  if (grammar.length > 0) lines.push(`- 构图与视觉语法：${grammar.join('；')}。`);

  const motion = mapShotDesignMotion(design);
  lines.push(
    `- Disney 12 定量节奏参数：预备=${motion.anticipationMs}ms，主曲线=${motion.primaryEasing}，元素交错=${motion.staggerMs}ms，强调过冲=${motion.overshoot}x，落定=${motion.settleMs}ms，阅读停留>=${motion.holdFloorMs}ms。`,
  );
  lines.push(`- 运镜与机位要求：${motion.cameraGuide}`);

  if (design.layoutBlocks && design.layoutBlocks.length > 0) {
    const blockDesc = design.layoutBlocks
      .map((b) => `[${b.id}/${blockRoleLabel(b.role)}${b.label ? `:${b.label}` : ''} @ ${fmtBox(b)}]`)
      .join('、');
    lines.push(`- 空间布局块（严格遵循以下归一化画布坐标落位，避让字幕安全区）：${blockDesc}。`);
  }

  if (design.focusStart || design.focusEnd) {
    const from = design.focusStart ? fmtBox(design.focusStart) : '全画幅';
    const to = design.focusEnd ? fmtBox(design.focusEnd) : '主焦点区域';
    lines.push(`- 相机聚焦轨迹（严格遵循起始→终点取景框变化）：起始框（${from}）→ 终点框（${to}）。`);
  }

  if (design.sketchPath) {
    lines.push(
      `- 用户空间草图（项目相对路径）：${design.sketchPath} — 请优先查看该手绘构图草图文件，严格遵循草图中的主体落位、视线引导箭头与圈选焦点。`,
    );
  }

  if (design.referenceAssets && design.referenceAssets.length > 0) {
    lines.push(`- 指定参考/画面素材（项目相对路径）：${design.referenceAssets.join('、')}。`);
  }

  if (design.notes) {
    lines.push(`- 创作者补充要求：${design.notes}`);
  }

  lines.push(
    '- 执行要求：严格按上述构图重心、运镜轨迹、字量预算与 Disney 节奏参数实现；不与确定性/安全区强制规则冲突。',
  );
  return lines.join('\n');
}

/** Return the compiled Shot Design prompt section for a scene dir (honoring frozen audition snapshot), or `''`. */
export function shotDesignPromptSectionForDir(sceneDir: string, sceneId: string): string {
  const design = resolveEffectiveShotDesign(sceneDir, sceneId);
  return design ? formatShotDesignForPrompt(design) : '';
}

/** Whether a scene directory's effective ShotDesign requests one of the 9 runtime showcase-fx ESM components. */
export function shotDesignUsesShowcaseFxForDir(sceneDir: string, sceneId: string): boolean {
  const design = resolveEffectiveShotDesign(sceneDir, sceneId);
  if (!design?.fxComponent) return false;
  return Boolean(getShowcaseFx(design.fxComponent)?.modulePath);
}

/** Whether a scene directory's effective ShotDesign requires shared Three.js runtime. */
export function shotDesignNeedsThreeForDir(sceneDir: string, sceneId: string): boolean {
  const design = resolveEffectiveShotDesign(sceneDir, sceneId);
  if (!design?.fxComponent) return false;
  return Boolean(getShowcaseFx(design.fxComponent)?.needsThree);
}

/** Return the compiled Shot Design prompt section for a scene, or `''` if none is saved. */
export function shotDesignPromptSection(projectDir: string, sceneId: string): string {
  const design = readSceneShotDesign(projectDir, sceneId);
  if (!design) return '';
  return formatShotDesignForPrompt(design);
}

/** Whether a scene's saved ShotDesign requests one of the 9 runtime showcase-fx ESM components. */
export function shotDesignUsesShowcaseFx(projectDir: string, sceneId: string): boolean {
  const design = readSceneShotDesign(projectDir, sceneId);
  if (!design?.fxComponent) return false;
  return Boolean(getShowcaseFx(design.fxComponent)?.modulePath);
}

/** Whether a scene's saved ShotDesign requires shared Three.js runtime (globe-arcs-3d / dolly-zoom-3d). */
export function shotDesignNeedsThree(projectDir: string, sceneId: string): boolean {
  const design = readSceneShotDesign(projectDir, sceneId);
  if (!design?.fxComponent) return false;
  return Boolean(getShowcaseFx(design.fxComponent)?.needsThree);
}

/** Concise one-line project summary for Director / Studio session context. */
export function formatProjectShotDesignsBrief(projectDir: string): string {
  try {
    const store = readShotDesigns(projectDir);
    const entries = Object.values(store.scenes);
    if (entries.length === 0) return '';
    const items = entries.map((d) => {
      const tag = d.fxComponent || d.patternId || d.subject || 'custom';
      return `${d.sceneId}(${tag})`;
    });
    return `- 已配置镜头视觉设计（${ShotDesignsRelPath}，共 ${entries.length} 镜）：${items.join('、')}`;
  } catch {
    return '';
  }
}
