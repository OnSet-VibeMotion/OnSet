/**
 * Deterministic default spatial layout blocks, CLI block presets,
 * and subject inference from ShotPatterns.
 */
import type { ShotAspectRatio, ShotPattern } from '../shotpatterns';
import type { LayoutBlockRole, ShotLayoutBlock, ShotSubject } from './types';

/** Infer the closest ShotSubject from a ShotPattern category/id. */
export function inferSubjectForPattern(pattern: ShotPattern): ShotSubject {
  if (pattern.renderTech === 'threejs') return 'scene-3d';
  switch (pattern.category) {
    case 'ui-product':
      return pattern.id.includes('compare') || pattern.id.includes('diff') ? 'split-compare' : 'ui-focus';
    case 'data-finance':
      return 'data-chart';
    case 'algorithms-systems':
    case 'ai-agents':
      return 'process-flow';
    case 'narrative-editorial':
      return pattern.id.includes('compare') || pattern.id.includes('myth') || pattern.id.includes('scale')
        ? 'split-compare'
        : 'typography-card';
    case 'storytelling-transitions':
      return pattern.id.includes('ab') || pattern.id.includes('quadrant') ? 'split-compare' : 'hero-callout';
    default:
      return 'hero-callout';
  }
}

/** Deterministic default normalized 0..1 layout blocks for any ShotSubject & aspect ratio. */
export function defaultLayoutBlocksFor(subject: ShotSubject, ratio: ShotAspectRatio = '16:9'): ShotLayoutBlock[] {
  const vertical = ratio === '9:16' || ratio === '3:4';
  switch (subject) {
    case 'split-compare':
      return vertical
        ? [
            { id: 'title', role: 'title', x: 0.1, y: 0.08, w: 0.8, h: 0.1, label: '对比标题' },
            { id: 'left', role: 'hero', x: 0.1, y: 0.22, w: 0.8, h: 0.28, label: '方案 A / 之前' },
            { id: 'right', role: 'callout', x: 0.1, y: 0.54, w: 0.8, h: 0.28, label: '方案 B / 之后' },
          ]
        : [
            { id: 'title', role: 'title', x: 0.12, y: 0.08, w: 0.76, h: 0.12, label: '对比标题' },
            { id: 'left', role: 'hero', x: 0.08, y: 0.26, w: 0.39, h: 0.58, label: '方案 A / 之前' },
            { id: 'arrow', role: 'arrow', x: 0.48, y: 0.48, w: 0.04, h: 0.12, label: 'VS' },
            { id: 'right', role: 'callout', x: 0.53, y: 0.26, w: 0.39, h: 0.58, label: '方案 B / 之后' },
          ];
    case 'process-flow':
      return vertical
        ? [
            { id: 'title', role: 'title', x: 0.1, y: 0.08, w: 0.8, h: 0.09, label: '核心流程' },
            { id: 'step1', role: 'hero', x: 0.14, y: 0.22, w: 0.72, h: 0.16, label: '步骤 1' },
            { id: 'step2', role: 'hero', x: 0.14, y: 0.43, w: 0.72, h: 0.16, label: '步骤 2' },
            { id: 'step3', role: 'callout', x: 0.14, y: 0.64, w: 0.72, h: 0.16, label: '结果输出' },
          ]
        : [
            { id: 'title', role: 'title', x: 0.1, y: 0.08, w: 0.8, h: 0.11, label: '核心流程' },
            { id: 'step1', role: 'hero', x: 0.08, y: 0.3, w: 0.24, h: 0.46, label: '输入 / 触发' },
            { id: 'arr1', role: 'arrow', x: 0.33, y: 0.48, w: 0.05, h: 0.1, label: '→' },
            { id: 'step2', role: 'hero', x: 0.39, y: 0.3, w: 0.24, h: 0.46, label: '核心机制' },
            { id: 'arr2', role: 'arrow', x: 0.64, y: 0.48, w: 0.05, h: 0.1, label: '→' },
            { id: 'step3', role: 'callout', x: 0.7, y: 0.3, w: 0.22, h: 0.46, label: '结果输出' },
          ];
    case 'data-chart':
      return vertical
        ? [
            { id: 'title', role: 'title', x: 0.1, y: 0.08, w: 0.8, h: 0.1, label: '核心指标' },
            { id: 'chart', role: 'chart', x: 0.09, y: 0.22, w: 0.82, h: 0.42, label: '趋势 / 对比图' },
            { id: 'callout', role: 'callout', x: 0.12, y: 0.68, w: 0.76, h: 0.14, label: '关键结论' },
          ]
        : [
            { id: 'title', role: 'title', x: 0.08, y: 0.08, w: 0.56, h: 0.12, label: '核心指标' },
            { id: 'chart', role: 'chart', x: 0.08, y: 0.25, w: 0.58, h: 0.6, label: '数据图表主区' },
            { id: 'callout', role: 'callout', x: 0.7, y: 0.25, w: 0.22, h: 0.26, label: '峰值 KPI' },
            { id: 'bullets', role: 'bullets', x: 0.7, y: 0.55, w: 0.22, h: 0.3, label: '要点解读' },
          ];
    case 'ui-focus':
      return vertical
        ? [
            { id: 'title', role: 'title', x: 0.1, y: 0.08, w: 0.8, h: 0.09, label: '功能亮点' },
            { id: 'hero', role: 'hero', x: 0.08, y: 0.2, w: 0.84, h: 0.48, label: '产品界面 / 终端' },
            { id: 'callout', role: 'callout', x: 0.14, y: 0.71, w: 0.72, h: 0.12, label: '局部放大标注' },
          ]
        : [
            { id: 'hero', role: 'hero', x: 0.08, y: 0.14, w: 0.58, h: 0.72, label: '产品界面 / 终端' },
            { id: 'title', role: 'title', x: 0.7, y: 0.18, w: 0.24, h: 0.16, label: '功能亮点' },
            { id: 'callout', role: 'callout', x: 0.7, y: 0.4, w: 0.24, h: 0.24, label: '局部聚焦' },
          ];
    case 'scene-3d':
    case 'layered-25d':
      return [
        {
          id: 'hero',
          role: 'hero',
          x: 0.12,
          y: 0.14,
          w: 0.76,
          h: 0.64,
          label: subject === 'scene-3d' ? '3D 立体主舞台' : '2.5D 分层景深舞台',
        },
        { id: 'title', role: 'title', x: 0.18, y: 0.08, w: 0.64, h: 0.1, label: '主标题' },
        { id: 'callout', role: 'callout', x: 0.22, y: 0.74, w: 0.56, h: 0.1, label: '空间锚点标注' },
      ];
    case 'typography-card':
      return [
        { id: 'title', role: 'title', x: 0.12, y: 0.26, w: 0.76, h: 0.26, label: '核心大字金句' },
        { id: 'bullets', role: 'bullets', x: 0.18, y: 0.56, w: 0.64, h: 0.18, label: '副标题 / 论据支撑' },
      ];
    default:
      return vertical
        ? [
            { id: 'title', role: 'title', x: 0.1, y: 0.09, w: 0.8, h: 0.1, label: '镜头主题' },
            { id: 'hero', role: 'hero', x: 0.12, y: 0.24, w: 0.76, h: 0.42, label: '主视觉聚焦' },
            { id: 'callout', role: 'callout', x: 0.15, y: 0.7, w: 0.7, h: 0.12, label: '核心标注' },
          ]
        : [
            { id: 'hero', role: 'hero', x: 0.1, y: 0.16, w: 0.52, h: 0.68, label: '主视觉聚焦' },
            { id: 'title', role: 'title', x: 0.66, y: 0.2, w: 0.26, h: 0.16, label: '核心观点' },
            { id: 'callout', role: 'callout', x: 0.66, y: 0.42, w: 0.26, h: 0.3, label: '关键说明' },
          ];
  }
}

/** Preset positions for CLI `--block <role>:<preset>` shorthand. */
export const BLOCK_POSITION_PRESETS: Readonly<Record<string, { x: number; y: number; w: number; h: number }>> = {
  center: { x: 0.18, y: 0.2, w: 0.64, h: 0.58 },
  full: { x: 0.08, y: 0.12, w: 0.84, h: 0.72 },
  top: { x: 0.1, y: 0.08, w: 0.8, h: 0.16 },
  bottom: { x: 0.12, y: 0.72, w: 0.76, h: 0.14 },
  left: { x: 0.08, y: 0.18, w: 0.42, h: 0.64 },
  right: { x: 0.52, y: 0.18, w: 0.4, h: 0.64 },
  'top-left': { x: 0.08, y: 0.1, w: 0.4, h: 0.34 },
  'top-right': { x: 0.52, y: 0.1, w: 0.4, h: 0.34 },
  'bottom-left': { x: 0.08, y: 0.52, w: 0.4, h: 0.32 },
  'bottom-right': { x: 0.52, y: 0.52, w: 0.4, h: 0.32 },
};

export function blockRoleLabel(role: LayoutBlockRole): string {
  switch (role) {
    case 'hero':
      return '主体';
    case 'title':
      return '标题';
    case 'bullets':
      return '要点';
    case 'callout':
      return '标注';
    case 'chart':
      return '图表';
    case 'arrow':
      return '箭头';
  }
}
