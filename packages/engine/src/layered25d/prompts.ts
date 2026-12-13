/**
 * Clean-Room 单图语义分层与灰度逆深度图提示词构造器。
 * 严禁出现任何棋盘格词汇；强制锁定构图、比例、共享画风与真实物理深度排序。
 */
import type { LayerEntry, LayerPlan } from './types';

/** 判定该图层是否需要真实 RGBA 透明通道。 */
export function layerNeedsTransparency(layer: LayerEntry): boolean {
  if (layer.transparent !== undefined) return layer.transparent;
  if (layer.kind === 'cutout') return true;
  if (layer.kind === 'plate' && Boolean(layer.holes && layer.holes.trim() !== '')) return true;
  return false;
}

/**
 * Clean-Room 单层语义拆分提示词构造器：
 * - 锁定画幅、相机视角、比例姿态与共享 style；
 * - cutout 严格请求真实透明 RGBA Alpha 通道与不透明内部填色；
 * - plate 精准擦除指定前景并无缝补绘被遮挡表面，支持透明洞口（holes）；
 * - extend 沿边缘无缝延展背景以提供视差运镜余量。
 */
export function buildLayerPrompt(plan: LayerPlan, layer: LayerEntry): string {
  if (layer.prompt) return layer.prompt;

  const lines: string[] = [];
  const transparent = layerNeedsTransparency(layer);
  lines.push(
    'Create a pixel-aligned image layer derived strictly from the reference composition. ' +
      'Preserve the exact camera angle, lens perspective, framing, scale, silhouette positions, lighting direction, and color grading.',
  );
  lines.push(`Shared art direction and medium: ${plan.style}.`);

  if (layer.kind === 'cutout') {
    const subject = layer.subject || layer.name;
    lines.push(
      `Layer role (foreground cutout): Isolate ONLY ${subject} at its exact position, scale, and pose from the reference image.`,
    );
    lines.push(
      'Output format: True transparent RGBA PNG with empty alpha (alpha = 0) everywhere outside the isolated subject. ' +
        'Do NOT place the subject on a white, black, gray, or colored studio backdrop. ' +
        'Keep the interior of the subject completely solid and opaque (including line art, sketches, white clothing, or pale highlights) so background layers never bleed through.',
    );
    lines.push(
      'Occluded-part completion: Cleanly reconstruct any portions of this subject that were partially hidden behind other foreground objects so parallax motion reveals natural continuous edges.',
    );
  } else if (layer.kind === 'plate') {
    const removed = layer.remove?.length ? layer.remove.join(', ') : 'all foreground hero subjects';
    lines.push(
      `Layer role (clean background plate): Keep the scene framing and geometry locked pixel-for-pixel, completely removing ${removed} and seamlessly redrawing every hidden or occluded surface behind them.`,
    );
    if (layer.keep) lines.push(`Preserve intact: ${layer.keep}.`);
    if (layer.holes) {
      lines.push(
        `Transparent openings: Cut clean true-alpha transparent openings (alpha = 0) through ${layer.holes} so deeper parallax layers slide visibly behind this plate, while keeping all surrounding structure fully opaque.`,
      );
    } else if (transparent) {
      lines.push('Output format: True transparent RGBA PNG where empty background openings have alpha = 0.');
    }
  } else {
    const subject = layer.subject || 'the distant background scenery and atmosphere';
    lines.push(
      `Layer role (extended backdrop): Render a clean, uninterrupted wide backdrop of ${subject} matching the reference lighting, horizon height, and visual medium. ` +
        'Remove all foreground and midground occluders and naturally extend the scenery beyond the visible openings and frame margins to give ample camera pan and parallax margin.',
    );
  }

  if (layer.exclude) lines.push(`Strictly omit: ${layer.exclude}.`);
  if (layer.absent) lines.push(`Must NOT appear anywhere in this layer: ${layer.absent}.`);
  if (layer.look) lines.push(`Specific material and visual detail: ${layer.look}.`);

  return lines.join('\n');
}

/**
 * Clean-Room 灰度逆深度图提示词构造器：
 * - 强制像素对齐纯灰度逆深度编码（#FFFFFF 最近 -> #000000 最远天空/地平线）；
 * - 显式写入近到远排序清单，防止白雪、云层、亮色衣服或高光发生反照率深度反转。
 */
export function buildDepthPrompt(plan: LayerPlan): string {
  const lines: string[] = [
    'Generate a pixel-aligned pure grayscale inverse-depth map matching the reference image geometry pixel-for-pixel.',
    'Depth encoding: pure white (#FFFFFF) represents surfaces closest to the camera; smooth mid-grays represent midground distance; pure black (#000000) represents the farthest background or sky.',
    'Strict rule: Encode true physical distance from the camera ONLY. Ignore surface albedo, color, shadows, and lighting brightness — bright white snow, sunlit clouds, light-colored walls, or specular highlights must be shaded strictly by their true depth, never by how bright they look.',
    'Keep silhouettes crisp with smooth depth gradients across continuous surfaces, zero text labels, zero color tint, and exact framing alignment with the reference image.',
  ];

  const spec = plan.depth;
  if (Array.isArray(spec) && spec.length > 0) {
    lines.push('Explicit near-to-far depth ordering (brightest to darkest):');
    spec.forEach((item, i) => lines.push(`  ${i + 1}. ${item}`));
  } else if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
    lines.push('Explicit near-to-far depth ordering (brightest to darkest):');
    spec.order.forEach((item: string, i: number) => lines.push(`  ${i + 1}. ${item}`));
    if (spec.ignore) lines.push(`Explicit albedo traps to ignore: ${spec.ignore}.`);
  }

  return lines.join('\n');
}
