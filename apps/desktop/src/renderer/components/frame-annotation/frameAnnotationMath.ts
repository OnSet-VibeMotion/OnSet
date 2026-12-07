export type AnnotationShape = 'box' | 'circle';

/** Normalized [x, y, w, h] in [0, 1] relative to the actual video content frame (4 decimals). */
export type NormalizedBBox = [number, number, number, number];

export interface PixelBBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ContentRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoResolution {
  width: number;
  height: number;
}

export interface PointerDragRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface FrameAnnotationItem {
  id: string;
  sceneId?: string;
  /** Relative video path when annotating a full-film target (e.g. "final.mp4"). */
  target?: string;
  /** Playback frame index on the currently viewed video (scene-local for scene clips, full-film for final videos). */
  frame: number;
  /** Playback timestamp in seconds on the currently viewed video. */
  timeSec: number;
  /** Scene-local frame index for `scene_repair` when annotating a full-film video mapped to a scene. */
  sceneFrame?: number;
  /** Scene-local timestamp in seconds when annotating a full-film video mapped to a scene. */
  sceneTimeSec?: number;
  fps: number;
  shape: AnnotationShape;
  bbox: NormalizedBBox;
  resolution: VideoResolution;
  note: string;
}

export interface SceneSpan {
  id: string;
  startSec: number;
  endSec: number;
}

export interface BackendTimelineSpan {
  id: string;
  start_seconds: number;
  end_seconds: number;
}

export const DEFAULT_RESOLUTION: VideoResolution = { width: 1920, height: 1080 };
export const DEFAULT_FPS = 30;

export function round4(value: number): number {
  const rounded = Math.round(value * 10000) / 10000;
  return rounded === 0 ? 0 : rounded;
}

export function round3(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

/** Parse project metadata canvas string such as "1920×1080" or "1080x1920". */
export function parseCanvasResolution(canvas?: string, fallback?: VideoResolution): VideoResolution {
  if (typeof canvas === 'string') {
    const match = canvas.match(/^\s*(\d+)\s*[×xX]\s*(\d+)\s*$/);
    if (match) {
      const width = Number(match[1]);
      const height = Number(match[2]);
      if (width > 0 && height > 0 && width <= 16384 && height <= 16384) {
        return { width, height };
      }
    }
  }
  if (
    fallback &&
    Number.isFinite(fallback.width) &&
    Number.isFinite(fallback.height) &&
    fallback.width > 0 &&
    fallback.height > 0
  ) {
    return { width: Math.round(fallback.width), height: Math.round(fallback.height) };
  }
  return { ...DEFAULT_RESOLUTION };
}

/** Parse project metadata FPS safely, defaulting to 30fps. */
export function parseProjectFps(fpsMeta?: string, fallback = DEFAULT_FPS): number {
  if (typeof fpsMeta === 'string' && fpsMeta.trim() !== '') {
    const parsed = Number(fpsMeta);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 240) return parsed;
  }
  return fallback;
}

/**
 * Compute the exact rendered video content rect inside a container with `object-fit: contain`.
 * Accurately accounts for horizontal letterboxing (top/bottom bars) and vertical pillarboxing (left/right bars).
 */
export function computeVideoContentRect(
  containerWidth: number,
  containerHeight: number,
  videoWidth: number,
  videoHeight: number,
): ContentRect | null {
  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return null;
  }
  const scale = Math.min(containerWidth / videoWidth, containerHeight / videoHeight);
  const width = videoWidth * scale;
  const height = videoHeight * scale;
  const x = (containerWidth - width) / 2;
  const y = (containerHeight - height) / 2;
  return { x, y, width, height };
}

/**
 * Map a container-local pointer drag rectangle onto normalized `[0..1]` video frame coordinates `[x, y, w, h]`.
 * Clamps out-of-frame letterbox regions and rejects tiny or entirely out-of-frame drags.
 */
export function pointerRectToNormalizedBBox(
  drag: PointerDragRect,
  contentRect: ContentRect,
  minNormSize = 0.005,
): NormalizedBBox | null {
  if (contentRect.width <= 0 || contentRect.height <= 0) return null;
  const rawX0 = Math.min(drag.x0, drag.x1);
  const rawX1 = Math.max(drag.x0, drag.x1);
  const rawY0 = Math.min(drag.y0, drag.y1);
  const rawY1 = Math.max(drag.y0, drag.y1);

  const nx0 = clamp01((rawX0 - contentRect.x) / contentRect.width);
  const ny0 = clamp01((rawY0 - contentRect.y) / contentRect.height);
  const nx1 = clamp01((rawX1 - contentRect.x) / contentRect.width);
  const ny1 = clamp01((rawY1 - contentRect.y) / contentRect.height);

  const rawW = nx1 - nx0;
  const rawH = ny1 - ny0;
  if (rawW < minNormSize || rawH < minNormSize) return null;

  const x = round4(nx0);
  const y = round4(ny0);
  const w = round4(Math.min(1 - x, rawW));
  const h = round4(Math.min(1 - y, rawH));
  if (w < minNormSize || h < minNormSize) return null;

  return [x, y, w, h];
}

/** Project normalized `[x, y, w, h]` back onto container-local pixel coordinates for overlay rendering. */
export function normalizedBBoxToContentPixels(
  bbox: NormalizedBBox,
  contentRect: ContentRect,
): { left: number; top: number; width: number; height: number } {
  const [x, y, w, h] = bbox;
  return {
    left: contentRect.x + x * contentRect.width,
    top: contentRect.y + y * contentRect.height,
    width: w * contentRect.width,
    height: h * contentRect.height,
  };
}

/** Project normalized `[x, y, w, h]` into integer pixel coordinates at the target video resolution. */
export function normalizedBBoxToVideoPixels(bbox: NormalizedBBox, resolution: VideoResolution): PixelBBox {
  const [nx, ny, nw, nh] = bbox;
  const x = clampInt(nx * resolution.width, 0, resolution.width);
  const y = clampInt(ny * resolution.height, 0, resolution.height);
  const w = clampInt(nw * resolution.width, 0, resolution.width - x);
  const h = clampInt(nh * resolution.height, 0, resolution.height - y);
  return { x, y, w, h };
}

/** Compute deterministic integer frame index at the project FPS. */
export function computeFrameIndex(timeSec: number, fps: number): number {
  if (!Number.isFinite(timeSec) || !Number.isFinite(fps) || fps <= 0) return 0;
  return Math.max(0, Math.round(Math.max(0, timeSec) * fps));
}

function directoryBasename(directory: string): string {
  const normalized = directory.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function compareUtf8Bytes(a: string, b: string): number {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.min(ab.length, bb.length);
  for (let i = 0; i < len; i++) {
    if (ab[i] !== bb[i]) return ab[i] - bb[i];
  }
  return ab.length - bb.length;
}

/**
 * Build cumulative scene spans for mapping full-film timestamps to scene IDs.
 * When `directory` is present, sorts by directory basename in UTF-8 byte order to match `schedule.sceneDirs` concat order.
 */
export function buildSceneTimelineSpans(
  scenes: readonly { id: string; directory?: string; duration_seconds?: number }[],
): SceneSpan[] {
  const ordered = scenes.some((s) => typeof s.directory === 'string' && s.directory !== '')
    ? [...scenes].sort((a, b) =>
        compareUtf8Bytes(
          a.directory ? directoryBasename(a.directory) : a.id,
          b.directory ? directoryBasename(b.directory) : b.id,
        ),
      )
    : scenes;
  const spans: SceneSpan[] = [];
  let cursor = 0;
  for (const scene of ordered) {
    const dur = scene.duration_seconds;
    if (typeof dur !== 'number' || !Number.isFinite(dur) || dur <= 0) continue;
    spans.push({ id: scene.id, startSec: round3(cursor), endSec: round3(cursor + dur) });
    cursor += dur;
  }
  return spans;
}

/**
 * Convert backend-provided concat-order `timeline_spans` into `SceneSpan[]`,
 * falling back to directory-basename-ordered `scenes` only when backend spans are unavailable.
 */
export function toSceneSpans(
  backendSpans?: readonly BackendTimelineSpan[],
  fallbackScenes?: readonly { id: string; directory?: string; duration_seconds?: number }[],
): SceneSpan[] {
  if (backendSpans && backendSpans.length > 0) {
    return backendSpans
      .filter(
        (s) =>
          typeof s.id === 'string' &&
          s.id !== '' &&
          Number.isFinite(s.start_seconds) &&
          Number.isFinite(s.end_seconds) &&
          s.end_seconds > s.start_seconds,
      )
      .map((s) => ({
        id: s.id,
        startSec: round3(s.start_seconds),
        endSec: round3(s.end_seconds),
      }));
  }
  return fallbackScenes ? buildSceneTimelineSpans(fallbackScenes) : [];
}

/** Resolve which scene covers a given full-film timestamp, along with scene-local seconds. */
export function resolveSceneAtTime(
  timeSec: number,
  spans: readonly SceneSpan[],
): { sceneId: string; localTimeSec: number } | null {
  if (!Number.isFinite(timeSec) || timeSec < 0 || spans.length === 0) return null;
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    const isLast = i === spans.length - 1;
    if (timeSec >= span.startSec && (timeSec < span.endSec || (isLast && timeSec <= span.endSec + 0.05))) {
      return {
        sceneId: span.id,
        localTimeSec: round3(Math.max(0, Math.min(span.endSec - span.startSec, timeSec - span.startSec))),
      };
    }
  }
  return null;
}

/** Check whether an annotation belongs on the currently displayed video frame. */
export function isAnnotationVisibleAtFrame(
  item: Pick<FrameAnnotationItem, 'frame' | 'sceneId' | 'target'>,
  currentFrame: number,
  scope: { sceneId?: string; target?: string },
  frameTolerance = 0,
): boolean {
  if (scope.sceneId !== undefined && item.sceneId !== scope.sceneId) return false;
  if (scope.target !== undefined && item.target !== scope.target) return false;
  return Math.abs(item.frame - currentFrame) <= frameTolerance;
}
