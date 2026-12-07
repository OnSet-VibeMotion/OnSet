import {
  type AnnotationShape,
  DEFAULT_FPS,
  DEFAULT_RESOLUTION,
  type FrameAnnotationItem,
  isAnnotationVisibleAtFrame,
  type NormalizedBBox,
  normalizedBBoxToVideoPixels,
  type PixelBBox,
  round3,
  round4,
  type VideoResolution,
} from './frameAnnotationMath';

export interface FrameAnnotationState {
  active: boolean;
  shape: AnnotationShape;
  items: FrameAnnotationItem[];
  selectedId: string | null;
}

export type FrameAnnotationAction =
  | { type: 'toggle_mode' }
  | { type: 'set_mode'; active: boolean }
  | { type: 'set_shape'; shape: AnnotationShape }
  | { type: 'add_item'; item: FrameAnnotationItem }
  | { type: 'update_note'; id: string; note: string }
  | { type: 'remove_item'; id: string }
  | { type: 'select_item'; id: string | null }
  | { type: 'clear_all' }
  | { type: 'reset' };

export function initialAnnotationState(): FrameAnnotationState {
  return {
    active: false,
    shape: 'box',
    items: [],
    selectedId: null,
  };
}

export function frameAnnotationReducer(
  state: FrameAnnotationState,
  action: FrameAnnotationAction,
): FrameAnnotationState {
  switch (action.type) {
    case 'toggle_mode':
      return { ...state, active: !state.active, selectedId: state.active ? null : state.selectedId };
    case 'set_mode':
      return { ...state, active: action.active, selectedId: action.active ? state.selectedId : null };
    case 'set_shape':
      return { ...state, shape: action.shape };
    case 'add_item': {
      const note = action.item.note.trim();
      if (!note) return state;
      const normalized: FrameAnnotationItem = {
        ...action.item,
        note,
        timeSec: round3(Math.max(0, action.item.timeSec)),
        bbox: [
          round4(action.item.bbox[0]),
          round4(action.item.bbox[1]),
          round4(action.item.bbox[2]),
          round4(action.item.bbox[3]),
        ],
      };
      return {
        ...state,
        items: [...state.items, normalized],
        selectedId: normalized.id,
      };
    }
    case 'update_note': {
      const note = action.note.trim();
      if (!note) return state;
      let changed = false;
      const items = state.items.map((item) => {
        if (item.id !== action.id || item.note === note) return item;
        changed = true;
        return { ...item, note };
      });
      return changed ? { ...state, items } : state;
    }
    case 'remove_item': {
      const items = state.items.filter((item) => item.id !== action.id);
      if (items.length === state.items.length) return state;
      return {
        ...state,
        items,
        selectedId: state.selectedId === action.id ? null : state.selectedId,
      };
    }
    case 'select_item':
      return { ...state, selectedId: action.id };
    case 'clear_all':
      return { ...state, items: [], selectedId: null };
    case 'reset':
      return initialAnnotationState();
  }
}

export function annotationsForFrame(
  items: readonly FrameAnnotationItem[],
  currentFrame: number,
  scope: { sceneId?: string; target?: string },
  frameTolerance = 0,
): Array<{ item: FrameAnnotationItem; number: number }> {
  const result: Array<{ item: FrameAnnotationItem; number: number }> = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (isAnnotationVisibleAtFrame(item, currentFrame, scope, frameTolerance)) {
      result.push({ item, number: i + 1 });
    }
  }
  return result;
}

export interface AgentAnnotationEntry {
  index: number;
  coordinateSystem: 'scene' | 'film';
  sceneId?: string;
  target?: string;
  /** Primary frame index on the annotated video (scene-local for scene clips; full-film for final videos). */
  frame: number;
  timeSec: number;
  /** Scene-local frame index for `scene_repair` (`[start_frame, end_frame_exclusive)`). */
  sceneFrame?: number;
  sceneTimeSec?: number;
  /** Full-film frame index & seconds when annotated on a concatenated film target. */
  filmFrame?: number;
  filmTimeSec?: number;
  fps: number;
  shape: AnnotationShape;
  bbox: NormalizedBBox;
  pixelRect: PixelBBox;
  resolution: `${number}x${number}`;
  note: string;
}

export interface AgentAnnotationPayload {
  schema: 'onset.frame_annotations.v1';
  resolution: `${number}x${number}`;
  fps: number;
  count: number;
  annotations: AgentAnnotationEntry[];
}

export interface FormatAnnotationsContext {
  defaultSceneId?: string;
  target?: string;
  resolution?: VideoResolution;
  fps?: number;
}

function formatBBox4(bbox: NormalizedBBox): string {
  return `[${bbox.map((v) => v.toFixed(4)).join(', ')}]`;
}

function shapeLabel(shape: AnnotationShape): string {
  return shape === 'circle' ? '圆框 circle' : '矩形 box';
}

/** Build the structured machine-parseable payload for queued frame annotations. */
export function buildAnnotationPayload(
  items: readonly FrameAnnotationItem[],
  context: FormatAnnotationsContext = {},
): AgentAnnotationPayload {
  const baseRes = context.resolution ?? items[0]?.resolution ?? DEFAULT_RESOLUTION;
  const baseFps = context.fps ?? items[0]?.fps ?? DEFAULT_FPS;
  const annotations: AgentAnnotationEntry[] = items.map((item, idx) => {
    const res = item.resolution ?? baseRes;
    const fps = item.fps || baseFps;
    const bbox: NormalizedBBox = [
      round4(item.bbox[0]),
      round4(item.bbox[1]),
      round4(item.bbox[2]),
      round4(item.bbox[3]),
    ];
    const sceneId = item.sceneId ?? context.defaultSceneId;
    const target = item.target ?? context.target;
    const isFilm = Boolean(target);
    const timeSec = round3(item.timeSec);
    const sceneFrame = isFilm ? item.sceneFrame : item.frame;
    const sceneTimeSec = isFilm ? (item.sceneTimeSec !== undefined ? round3(item.sceneTimeSec) : undefined) : timeSec;
    return {
      index: idx + 1,
      coordinateSystem: isFilm ? 'film' : 'scene',
      ...(sceneId ? { sceneId } : {}),
      ...(target ? { target } : {}),
      frame: item.frame,
      timeSec,
      ...(sceneFrame !== undefined ? { sceneFrame } : {}),
      ...(sceneTimeSec !== undefined ? { sceneTimeSec } : {}),
      ...(isFilm ? { filmFrame: item.frame, filmTimeSec: timeSec } : {}),
      fps,
      shape: item.shape,
      bbox,
      pixelRect: normalizedBBoxToVideoPixels(bbox, res),
      resolution: `${res.width}x${res.height}`,
      note: item.note.trim(),
    };
  });
  return {
    schema: 'onset.frame_annotations.v1',
    resolution: `${baseRes.width}x${baseRes.height}`,
    fps: baseFps,
    count: annotations.length,
    annotations,
  };
}

/**
 * Package all pending frame annotations into a clean, human-readable + machine-parseable message
 * sent into the active OnSet chat session, guiding the Agent to inspect exact frames/regions
 * and use localized repair (`scene/repair`) without disturbing unaffected frames.
 */
export function formatAnnotationsForAgent(
  items: readonly FrameAnnotationItem[],
  context: FormatAnnotationsContext = {},
): string {
  if (items.length === 0) return '';
  const payload = buildAnnotationPayload(items, context);
  const lines: string[] = [
    `审片画面标注（共 ${payload.count} 条）：请按以下精确帧号与区域定位问题，并优先使用局部返修（scene/repair / scene_repair）精准修复受影响帧区间，不要改动未受影响帧或其他已确认画面。`,
    '',
  ];

  for (const entry of payload.annotations) {
    const locationParts: string[] = [];
    if (entry.coordinateSystem === 'film') {
      const filmLoc = `${entry.target ?? 'final.mp4'} 全片帧 ${entry.filmFrame ?? entry.frame} @ ${(entry.filmTimeSec ?? entry.timeSec).toFixed(2)}s`;
      if (entry.sceneId && entry.sceneFrame !== undefined) {
        const localSec = entry.sceneTimeSec !== undefined ? ` @ ${entry.sceneTimeSec.toFixed(2)}s` : '';
        locationParts.push(`${filmLoc} → 镜头 ${entry.sceneId} 镜头内帧 ${entry.sceneFrame}${localSec}`);
      } else if (entry.sceneId) {
        locationParts.push(`${filmLoc} → 镜头 ${entry.sceneId}`);
      } else {
        locationParts.push(`${filmLoc}（未映射到镜头）`);
      }
    } else {
      if (entry.sceneId) locationParts.push(`镜头 ${entry.sceneId}`);
      locationParts.push(
        `镜头内帧 ${entry.sceneFrame ?? entry.frame} @ ${(entry.sceneTimeSec ?? entry.timeSec).toFixed(2)}s`,
      );
    }
    locationParts.push(shapeLabel(entry.shape));

    const { x, y, w, h } = entry.pixelRect;
    lines.push(
      `${entry.index}. [${locationParts.join(' | ')}] bbox=${formatBBox4(entry.bbox)}（${entry.resolution.replace('x', '×')} 像素: x=${x}, y=${y}, w=${w}, h=${h}）`,
    );
    lines.push(`   意见：${entry.note}`);
  }

  lines.push('');
  lines.push(
    '请先检查对应帧号和标出区域，再通过局部返修（scene/repair / scene_repair）仅修复受影响区间并保护区间外画面。注意：scene_repair 的局部帧区间 [start_frame, end_frame_exclusive) 一律采用镜头内帧号（sceneFrame）；全片批注请按换算后的 sceneFrame（而非全片 filmFrame）填写返修区间。',
  );
  lines.push('');
  lines.push('```json');
  lines.push(JSON.stringify(payload, null, 2));
  lines.push('```');

  return lines.join('\n');
}
