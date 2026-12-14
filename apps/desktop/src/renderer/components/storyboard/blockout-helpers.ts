/**
 * Pure layout presets, geometry clamp/snap helpers, role palettes, and PNG sketch export
 * utilities for the Interactive Spatial Blockout Canvas (`BlockoutCanvas.tsx`).
 */
import type { LayoutBlockRole, NormalizedBox, ShotLayoutBlock } from '../../types';

export interface BlockRoleSpec {
  role: LayoutBlockRole;
  zh: string;
  en: string;
  tag: string;
  fill: string;
  stroke: string;
  defaultLabel: string;
}

export const BLOCK_ROLE_SPECS: readonly BlockRoleSpec[] = [
  {
    role: 'hero',
    zh: '主视觉',
    en: 'Hero',
    tag: 'HERO',
    fill: 'rgba(218, 165, 72, 0.24)',
    stroke: 'var(--accent)',
    defaultLabel: '主视觉',
  },
  {
    role: 'title',
    zh: '标题',
    en: 'Title',
    tag: 'TITLE',
    fill: 'rgba(104, 174, 240, 0.22)',
    stroke: '#68aef0',
    defaultLabel: '主标题',
  },
  {
    role: 'bullets',
    zh: '要点',
    en: 'Bullets',
    tag: 'LIST',
    fill: 'rgba(107, 196, 140, 0.20)',
    stroke: '#6bc48c',
    defaultLabel: '核心要点',
  },
  {
    role: 'callout',
    zh: '高亮框',
    en: 'Callout',
    tag: 'CALLOUT',
    fill: 'rgba(229, 130, 176, 0.22)',
    stroke: '#e582b0',
    defaultLabel: '重点标注',
  },
  {
    role: 'chart',
    zh: '图表',
    en: 'Chart',
    tag: 'CHART',
    fill: 'rgba(84, 199, 191, 0.22)',
    stroke: '#54c7bf',
    defaultLabel: '数据图表',
  },
  {
    role: 'arrow',
    zh: '箭头',
    en: 'Arrow',
    tag: '→',
    fill: 'rgba(154, 165, 181, 0.22)',
    stroke: '#9aa5b5',
    defaultLabel: '→',
  },
];

export const ROLE_SPEC_MAP: Record<LayoutBlockRole, BlockRoleSpec> = Object.fromEntries(
  BLOCK_ROLE_SPECS.map((s) => [s.role, s]),
) as Record<LayoutBlockRole, BlockRoleSpec>;

export interface BlockoutPreset {
  id: 'left-hero-right-text' | 'center-hero' | 'split-compare' | 'fullscreen-focus';
  zh: string;
  en: string;
  build: (vertical: boolean) => ShotLayoutBlock[];
}

export const BLOCKOUT_PRESETS: readonly BlockoutPreset[] = [
  {
    id: 'left-hero-right-text',
    zh: '左图右文',
    en: 'Left Visual / Right Copy',
    build: (vertical) =>
      vertical
        ? [
            { id: 'hero-1', role: 'hero', x: 0.08, y: 0.1, w: 0.84, h: 0.42, label: '主视觉画面' },
            { id: 'title-1', role: 'title', x: 0.08, y: 0.56, w: 0.84, h: 0.11, label: '核心标题' },
            { id: 'bullets-1', role: 'bullets', x: 0.08, y: 0.7, w: 0.84, h: 0.14, label: '要点解读' },
          ]
        : [
            { id: 'hero-1', role: 'hero', x: 0.06, y: 0.14, w: 0.52, h: 0.68, label: '主视觉画面' },
            { id: 'title-1', role: 'title', x: 0.62, y: 0.16, w: 0.32, h: 0.16, label: '核心标题' },
            { id: 'bullets-1', role: 'bullets', x: 0.62, y: 0.36, w: 0.32, h: 0.24, label: '要点解读' },
            { id: 'callout-1', role: 'callout', x: 0.62, y: 0.64, w: 0.32, h: 0.18, label: '高亮结论' },
          ],
  },
  {
    id: 'center-hero',
    zh: '居中主角',
    en: 'Centered Hero',
    build: (vertical) =>
      vertical
        ? [
            { id: 'title-1', role: 'title', x: 0.1, y: 0.08, w: 0.8, h: 0.1, label: '居中标题' },
            { id: 'hero-1', role: 'hero', x: 0.12, y: 0.22, w: 0.76, h: 0.46, label: '核心主角' },
            { id: 'callout-1', role: 'callout', x: 0.16, y: 0.72, w: 0.68, h: 0.12, label: '底部标注' },
          ]
        : [
            { id: 'title-1', role: 'title', x: 0.18, y: 0.07, w: 0.64, h: 0.12, label: '居中标题' },
            { id: 'hero-1', role: 'hero', x: 0.18, y: 0.22, w: 0.64, h: 0.5, label: '核心主角' },
            { id: 'callout-1', role: 'callout', x: 0.24, y: 0.74, w: 0.52, h: 0.1, label: '底部标注' },
          ],
  },
  {
    id: 'split-compare',
    zh: '双栏对比',
    en: 'Split Compare',
    build: (vertical) =>
      vertical
        ? [
            { id: 'title-1', role: 'title', x: 0.1, y: 0.07, w: 0.8, h: 0.1, label: '对比标题' },
            { id: 'hero-1', role: 'hero', x: 0.1, y: 0.2, w: 0.8, h: 0.28, label: '方案 A / 之前' },
            { id: 'arrow-1', role: 'arrow', x: 0.44, y: 0.49, w: 0.12, h: 0.06, label: 'VS' },
            { id: 'callout-1', role: 'callout', x: 0.1, y: 0.56, w: 0.8, h: 0.28, label: '方案 B / 之后' },
          ]
        : [
            { id: 'title-1', role: 'title', x: 0.12, y: 0.07, w: 0.76, h: 0.12, label: '对比标题' },
            { id: 'hero-1', role: 'hero', x: 0.06, y: 0.24, w: 0.4, h: 0.58, label: '方案 A / 之前' },
            { id: 'arrow-1', role: 'arrow', x: 0.475, y: 0.47, w: 0.05, h: 0.12, label: 'VS' },
            { id: 'callout-1', role: 'callout', x: 0.54, y: 0.24, w: 0.4, h: 0.58, label: '方案 B / 之后' },
          ],
  },
  {
    id: 'fullscreen-focus',
    zh: '全屏聚焦',
    en: 'Full-Bleed Focus',
    build: () => [
      { id: 'hero-1', role: 'hero', x: 0.05, y: 0.08, w: 0.9, h: 0.74, label: '全屏主视觉焦点' },
      { id: 'callout-1', role: 'callout', x: 0.62, y: 0.14, w: 0.28, h: 0.16, label: '角标高亮' },
    ],
  },
];

export const DEFAULT_FOCUS_START: NormalizedBox = { x: 0.06, y: 0.08, w: 0.88, h: 0.78 };
export const DEFAULT_FOCUS_END: NormalizedBox = { x: 0.24, y: 0.2, w: 0.44, h: 0.46 };

export const SKETCH_COLORS = [
  { id: 'amber', color: '#f59e0b', zh: '琥珀', en: 'Amber' },
  { id: 'red', color: '#ef4444', zh: '赤红', en: 'Red' },
  { id: 'cyan', color: '#06b6d4', zh: '青蓝', en: 'Cyan' },
] as const;

export interface SketchStroke {
  color: string;
  width: number;
  points: { x: number; y: number }[];
}

export const MAX_LAYOUT_BLOCKS = 12;
const MIN_BOX_SIZE = 0.06;
const SNAP_STEP = 0.02;

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

export function snapCoord(v: number, snap: boolean): number {
  const next = snap ? Math.round(v / SNAP_STEP) * SNAP_STEP : v;
  return round4(Math.max(0, Math.min(1, next)));
}

export function clampBoxMove(box: NormalizedBox, dx: number, dy: number, snap: boolean): NormalizedBox {
  const x = snapCoord(Math.max(0, Math.min(1 - box.w, box.x + dx)), snap);
  const y = snapCoord(Math.max(0, Math.min(1 - box.h, box.y + dy)), snap);
  return {
    x: round4(Math.min(x, 1 - box.w)),
    y: round4(Math.min(y, 1 - box.h)),
    w: round4(box.w),
    h: round4(box.h),
  };
}

export function clampBoxResize(box: NormalizedBox, dw: number, dh: number, snap: boolean): NormalizedBox {
  const maxW = Math.max(0, round4(1 - box.x));
  const maxH = Math.max(0, round4(1 - box.y));
  const minW = Math.min(MIN_BOX_SIZE, maxW);
  const minH = Math.min(MIN_BOX_SIZE, maxH);
  const wRaw = Math.max(minW, Math.min(maxW, box.w + dw));
  const hRaw = Math.max(minH, Math.min(maxH, box.h + dh));
  const w = round4(Math.max(minW, Math.min(maxW, snapCoord(wRaw, snap))));
  const h = round4(Math.max(minH, Math.min(maxH, snapCoord(hRaw, snap))));
  return { x: round4(box.x), y: round4(box.y), w, h };
}

export function makeNextBlock(role: LayoutBlockRole, existing: readonly ShotLayoutBlock[]): ShotLayoutBlock {
  const spec = ROLE_SPEC_MAP[role];
  const used = new Set(existing.map((b) => b.id));
  let seq = existing.length + 1;
  while (used.has(`${role}-${seq}`)) seq++;
  const offset = ((existing.length % 5) * 0.04) % 0.2;
  const w = role === 'arrow' ? 0.1 : role === 'title' ? 0.44 : 0.34;
  const h = role === 'arrow' ? 0.1 : role === 'title' ? 0.14 : 0.3;
  return {
    id: `${role}-${seq}`,
    role,
    x: round4(Math.min(0.12 + offset, 1 - w)),
    y: round4(Math.min(0.16 + offset, 1 - h)),
    w,
    h,
    label: spec.defaultLabel,
  };
}

export function fmtBoxPct(box: NormalizedBox): string {
  const p = (n: number) => `${Math.round(n * 100)}%`;
  return `x ${p(box.x)}, y ${p(box.y)}, w ${p(box.w)}, h ${p(box.h)}`;
}

/** Load an existing saved sketch image independently of whether the Blockout tab is mounted. */
export function loadSketchImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('加载已有手绘草图失败，为避免覆盖旧草图已中止保存，请重试'));
    img.src = url;
  });
}

/** Render existing sketch image (optional) + vector strokes to a PNG data URL. Throws on canvas export failure. */
export function exportSketchPngDataUrl(
  width: number,
  height: number,
  strokes: readonly SketchStroke[],
  existingImage: HTMLImageElement | null,
): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('导出手绘草图 PNG 失败：浏览器画布 2D 上下文不可用');
  }
  ctx.clearRect(0, 0, width, height);
  if (existingImage) {
    if (!existingImage.complete || existingImage.naturalWidth <= 0) {
      throw new Error('已有手绘草图尚未加载完成，请稍后重试保存');
    }
    ctx.drawImage(existingImage, 0, 0, width, height);
  }
  drawStrokesOnContext(ctx, width, height, strokes);
  const dataUrl = canvas.toDataURL('image/png');
  if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) {
    throw new Error('导出手绘草图 PNG 失败：未能生成有效的 PNG 数据');
  }
  return dataUrl;
}

export function drawStrokesOnContext(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  strokes: readonly SketchStroke[],
): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.beginPath();
    const first = stroke.points[0]!;
    ctx.moveTo(first.x * width, first.y * height);
    if (stroke.points.length === 1) {
      ctx.lineTo(first.x * width + 0.5, first.y * height + 0.5);
    } else {
      for (let i = 1; i < stroke.points.length; i++) {
        const pt = stroke.points[i]!;
        ctx.lineTo(pt.x * width, pt.y * height);
      }
    }
    ctx.stroke();
  }
}
