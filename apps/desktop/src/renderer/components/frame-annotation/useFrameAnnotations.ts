import type { RefObject } from 'react';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Attachment } from '../../types';
import {
  type AnnotationShape,
  computeFrameIndex,
  type FrameAnnotationItem,
  type NormalizedBBox,
  type VideoResolution,
} from './frameAnnotationMath';
import {
  annotationsForFrame,
  formatAnnotationsForAgent,
  frameAnnotationReducer,
  initialAnnotationState,
} from './frameAnnotationState';

export interface FrameAnnotationController {
  active: boolean;
  shape: AnnotationShape;
  items: readonly FrameAnnotationItem[];
  visibleItems: ReadonlyArray<{ item: FrameAnnotationItem; number: number }>;
  selectedId: string | null;
  resolution: VideoResolution;
  fps: number;
  feedback: string;
  setMode: (active: boolean) => void;
  onToggleMode: () => void;
  onExitMode: () => void;
  onShape: (shape: AnnotationShape) => void;
  onSelect: (id: string | null) => void;
  onCommit: (draft: { shape: AnnotationShape; bbox: NormalizedBBox; note: string }) => void;
  onJump: (item: FrameAnnotationItem) => void;
  onUpdateNote: (id: string, note: string) => void;
  onRemove: (id: string) => void;
  onClearAll: () => void;
  onSendToAgent: () => void;
}

export function useFrameAnnotations(opts: {
  projectPath?: string;
  sceneId?: string;
  target?: string;
  /** Optional resolver for mapping full-film timestamps to a sceneId at commit time. */
  resolveSceneId?: (timeSec: number) => string | undefined;
  timeSec: number;
  fps: number;
  resolution: VideoResolution;
  videoRef: RefObject<HTMLVideoElement | null>;
  onPause?: () => void;
  onBeforeToggle?: () => void;
  onSwitchScene?: (sceneId: string, timeSec: number) => void;
  onSwitchTarget?: (target: string, timeSec: number) => void;
  onQuick?: (text: string, attachments: Attachment[]) => void;
}): FrameAnnotationController {
  const [state, dispatch] = useReducer(frameAnnotationReducer, undefined, initialAnnotationState);
  const [feedback, setFeedback] = useState('');
  const nextIdRef = useRef(1);

  useEffect(() => {
    dispatch({ type: 'reset' });
    setFeedback('');
  }, [opts.projectPath]);

  const currentFrame = computeFrameIndex(opts.timeSec, opts.fps);
  const scope = useMemo(
    () => (opts.target ? { target: opts.target } : { sceneId: opts.sceneId }),
    [opts.sceneId, opts.target],
  );
  const visibleItems = useMemo(
    () => annotationsForFrame(state.items, currentFrame, scope),
    [state.items, currentFrame, scope],
  );

  const onToggleMode = () => {
    setFeedback('');
    opts.onBeforeToggle?.();
    if (!state.active) {
      opts.videoRef.current?.pause();
      opts.onPause?.();
    }
    dispatch({ type: 'toggle_mode' });
  };

  const onJump = (item: FrameAnnotationItem) => {
    dispatch({ type: 'select_item', id: item.id });
    if (opts.target && item.target && item.target !== opts.target && opts.onSwitchTarget) {
      opts.onSwitchTarget(item.target, item.timeSec);
      return;
    }
    if (!opts.target && item.sceneId && item.sceneId !== opts.sceneId && opts.onSwitchScene) {
      opts.onSwitchScene(item.sceneId, item.timeSec);
      return;
    }
    const v = opts.videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.max(0, Math.min(v.duration || item.timeSec, item.timeSec));
  };

  const onCommit = (draft: { shape: AnnotationShape; bbox: NormalizedBBox; note: string }) => {
    setFeedback('');
    const mappedSceneId = opts.sceneId ?? opts.resolveSceneId?.(opts.timeSec);
    dispatch({
      type: 'add_item',
      item: {
        id: `annot-${nextIdRef.current++}`,
        ...(mappedSceneId ? { sceneId: mappedSceneId } : {}),
        ...(opts.target ? { target: opts.target } : {}),
        frame: currentFrame,
        timeSec: opts.timeSec,
        fps: opts.fps,
        shape: draft.shape,
        bbox: draft.bbox,
        resolution: opts.resolution,
        note: draft.note,
      },
    });
  };

  const onSendToAgent = () => {
    const prompt = formatAnnotationsForAgent(state.items, {
      defaultSceneId: opts.sceneId,
      target: opts.target,
      resolution: opts.resolution,
      fps: opts.fps,
    });
    if (!prompt || !opts.onQuick) return;
    const count = state.items.length;
    opts.onQuick(prompt, []);
    dispatch({ type: 'clear_all' });
    dispatch({ type: 'set_mode', active: false });
    setFeedback(`已发送 ${count} 条画面批注给导演，将按标注帧做局部返修。`);
  };

  return {
    active: state.active,
    shape: state.shape,
    items: state.items,
    visibleItems,
    selectedId: state.selectedId,
    resolution: opts.resolution,
    fps: opts.fps,
    feedback,
    setMode: (active) => dispatch({ type: 'set_mode', active }),
    onToggleMode,
    onExitMode: () => dispatch({ type: 'set_mode', active: false }),
    onShape: (shape) => dispatch({ type: 'set_shape', shape }),
    onSelect: (id) => dispatch({ type: 'select_item', id }),
    onCommit,
    onJump,
    onUpdateNote: (id, note) => dispatch({ type: 'update_note', id, note }),
    onRemove: (id) => dispatch({ type: 'remove_item', id }),
    onClearAll: () => dispatch({ type: 'clear_all' }),
    onSendToAgent,
  };
}
