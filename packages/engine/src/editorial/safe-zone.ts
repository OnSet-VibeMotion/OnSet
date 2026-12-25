/**
 * Clean-room vertical-platform geometry inspired by kiselas/every-frame-is-code
 * (MIT License, https://github.com/kiselas/every-frame-is-code).
 * No upstream source was copied; HUD rectangles are conservative OnSet editorial estimates.
 */

export const SafeZonePlatforms = ['reels', 'shorts', 'tiktok', 'douyin', 'xiaohongshu', 'all'] as const;
export type SafeZonePlatform = (typeof SafeZonePlatforms)[number];
export type SafeZoneBoxKind = 'caption' | 'title' | 'cta' | 'graphic';

export interface SafeZoneBox {
  id: string;
  kind: SafeZoneBoxKind;
  x: number;
  y: number;
  width: number;
  height: number;
  normalized?: boolean;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SafeZoneInput {
  boxes: readonly SafeZoneBox[];
  platform?: SafeZonePlatform;
  width?: number;
  height?: number;
  canvas?: { width: number; height: number };
  normalized?: boolean;
}

export interface SafeZoneOptions {
  platform?: SafeZonePlatform;
  width?: number;
  height?: number;
  normalized?: boolean;
}

export interface SafeZoneViolation {
  boxId: string;
  kind: SafeZoneBoxKind;
  zone: 'canvas' | 'top-status-nav' | 'right-actions' | 'bottom-author-caption-music';
  overlapArea: number;
  overlap: Rect;
  message: string;
}

export interface SafeZoneResult {
  pass: boolean;
  platform: SafeZonePlatform;
  violations: SafeZoneViolation[];
  safeRect: Rect;
  safeRectNormalized: Rect;
  canvas: { width: number; height: number };
  checkedBoxes: number;
}

type ZoneName = 'top-status-nav' | 'right-actions' | 'bottom-author-caption-music';
type PlatformZones = Record<ZoneName, Rect>;
const BasePlatforms = SafeZonePlatforms.filter((p): p is Exclude<SafeZonePlatform, 'all'> => p !== 'all');

// Coordinates are fractions of the physical canvas. Keep these conservative: platform HUDs vary by OS and app version.
const Zones: Record<Exclude<SafeZonePlatform, 'all'>, PlatformZones> = {
  reels: {
    'top-status-nav': { x: 0, y: 0, width: 1, height: 0.12 },
    'right-actions': { x: 0.82, y: 0.34, width: 0.18, height: 0.43 },
    'bottom-author-caption-music': { x: 0, y: 0.76, width: 1, height: 0.24 },
  },
  shorts: {
    'top-status-nav': { x: 0, y: 0, width: 1, height: 0.1 },
    'right-actions': { x: 0.82, y: 0.31, width: 0.18, height: 0.47 },
    'bottom-author-caption-music': { x: 0, y: 0.78, width: 1, height: 0.22 },
  },
  tiktok: {
    'top-status-nav': { x: 0, y: 0, width: 1, height: 0.11 },
    'right-actions': { x: 0.8, y: 0.29, width: 0.2, height: 0.51 },
    'bottom-author-caption-music': { x: 0, y: 0.77, width: 1, height: 0.23 },
  },
  douyin: {
    'top-status-nav': { x: 0, y: 0, width: 1, height: 0.12 },
    'right-actions': { x: 0.8, y: 0.28, width: 0.2, height: 0.52 },
    'bottom-author-caption-music': { x: 0, y: 0.78, width: 1, height: 0.22 },
  },
  xiaohongshu: {
    'top-status-nav': { x: 0, y: 0, width: 1, height: 0.12 },
    'right-actions': { x: 0.83, y: 0.35, width: 0.17, height: 0.4 },
    'bottom-author-caption-music': { x: 0, y: 0.81, width: 1, height: 0.19 },
  },
};

function unionRect(rects: readonly Rect[]): Rect {
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function zonesFor(platform: SafeZonePlatform): PlatformZones {
  if (platform !== 'all') return Zones[platform];
  return {
    'top-status-nav': unionRect(BasePlatforms.map((p) => Zones[p]['top-status-nav'])),
    'right-actions': unionRect(BasePlatforms.map((p) => Zones[p]['right-actions'])),
    'bottom-author-caption-music': unionRect(BasePlatforms.map((p) => Zones[p]['bottom-author-caption-music'])),
  };
}

function pixels(rect: Rect, width: number, height: number): Rect {
  return { x: rect.x * width, y: rect.y * height, width: rect.width * width, height: rect.height * height };
}

function intersection(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}

function rounded(rect: Rect): Rect {
  const round = (n: number) => Number(n.toFixed(6));
  return { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) };
}

function looksNormalized(boxes: readonly SafeZoneBox[]): boolean {
  return boxes.length > 0 && boxes.every((b) => [b.x, b.y, b.width, b.height].every((n) => n >= 0 && n <= 1));
}

/** Check caption/title/CTA/graphic boxes against actual HUD overlap rectangles in a 9:16 canvas. */
export function checkPlatformSafeZones(
  input: SafeZoneInput | readonly SafeZoneBox[],
  options: SafeZoneOptions = {},
): SafeZoneResult {
  const spec: SafeZoneInput = Array.isArray(input) ? { boxes: input } : (input as SafeZoneInput);
  const platform = options.platform ?? spec.platform ?? 'all';
  if (!SafeZonePlatforms.includes(platform)) throw new Error(`Unsupported safe-zone platform: ${platform}`);
  const width = options.width ?? spec.width ?? spec.canvas?.width ?? 1080;
  const height = options.height ?? spec.height ?? spec.canvas?.height ?? 1920;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('Safe-zone canvas width and height must be positive finite numbers');
  }
  if (Math.abs(width / height - 9 / 16) > 0.002) throw new Error('Safe-zone checks require a 9:16 portrait canvas');
  if (!Array.isArray(spec.boxes)) throw new Error('Safe-zone input must contain a boxes array');
  const autoNormalized = options.normalized ?? spec.normalized ?? looksNormalized(spec.boxes);
  const zoneSet = zonesFor(platform);
  const zonePixels = (Object.keys(zoneSet) as ZoneName[]).map((name) => ({
    name,
    rect: pixels(zoneSet[name], width, height),
  }));
  const canvasRect = { x: 0, y: 0, width, height };
  const violations: SafeZoneViolation[] = [];
  for (const box of spec.boxes) {
    if (!box.id || !['caption', 'title', 'cta', 'graphic'].includes(box.kind)) {
      throw new Error(`Safe-zone box ${box.id || '<missing>'} needs an id and valid kind`);
    }
    if (![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0) {
      throw new Error(`Safe-zone box ${box.id} has invalid geometry`);
    }
    const normalized = box.normalized ?? autoNormalized;
    const rect = normalized ? pixels(box, width, height) : { x: box.x, y: box.y, width: box.width, height: box.height };
    const contained = intersection(rect, canvasRect);
    const epsilon = 1e-6;
    const outside =
      rect.x < -epsilon ||
      rect.y < -epsilon ||
      rect.x + rect.width > width + epsilon ||
      rect.y + rect.height > height + epsilon;
    if (outside) {
      const overlap = contained ?? { x: rect.x, y: rect.y, width: 0, height: 0 };
      violations.push({
        boxId: box.id,
        kind: box.kind,
        zone: 'canvas',
        overlapArea: overlap.width * overlap.height,
        overlap: rounded(overlap),
        message: `${box.id} extends outside the canvas`,
      });
    }
    for (const zone of zonePixels) {
      const overlap = intersection(rect, zone.rect);
      if (!overlap) continue;
      violations.push({
        boxId: box.id,
        kind: box.kind,
        zone: zone.name,
        overlapArea: Number((overlap.width * overlap.height).toFixed(6)),
        overlap: rounded(overlap),
        message: `${box.id} overlaps ${zone.name}`,
      });
    }
  }
  const top = zoneSet['top-status-nav'];
  const right = zoneSet['right-actions'];
  const bottom = zoneSet['bottom-author-caption-music'];
  const safeNormalized = { x: 0, y: top.y + top.height, width: right.x, height: bottom.y - top.y - top.height };
  const safeRect = rounded(pixels(safeNormalized, width, height));
  return {
    pass: violations.length === 0,
    platform,
    violations,
    safeRect,
    safeRectNormalized: rounded(safeNormalized),
    canvas: { width, height },
    checkedBoxes: spec.boxes.length,
  };
}
