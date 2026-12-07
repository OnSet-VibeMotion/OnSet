import type { RefObject } from 'react';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { Attachment } from '../../types';
import {
  type AnnotationShape,
  computeFrameIndex,
  type FrameAnnotationItem,
  type NormalizedBBox,
  round3,
  type VideoResolution,
} from './frameAnnotationMath';
import { annotationsForFrame, formatAnnotationsForAgent } from './frameAnnotationState';
import {
  type AnnotationStoreScope,
  allocateAnnotationId,
  dispatchAnnotationAction,
  ensureAnnotationStoreProject,
  getAnnotationSnapshot,
  subscribeAnnotationStore,
} from './frameAnnotationStore';

export type QuickSendResult = Promise<boolean> | boolean | void;

export interface FrameAnnotationController {
  active: boolean;
  shape: AnnotationShape;
  items: readonly FrameAnnotationItem[];
  visibleItems: ReadonlyArray<{ item: FrameAnnotationItem; number: number }>;
  selectedId: string | null;
  resolution: VideoResolution;
  fps: number;
  sending: boolean;
  error: string;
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
  scope: AnnotationStoreScope;
  projectPath?: string;
  sceneId?: string;
  target?: string;
  /** Optional resolver for mapping full-film timestamps to sceneId + scene-local seconds at commit time. */
  resolveSceneAt?: (timeSec: number) => { sceneId: string; localTimeSec: number } | null;
  timeSec: number;
  fps: number;
  resolution: VideoResolution;
  videoRef: RefObject<HTMLVideoElement | null>;
  onPause?: () => void;
  onBeforeToggle?: () => void;
  onSwitchScene?: (sceneId: string, timeSec: number) => void;
  onSwitchTarget?: (target: string, timeSec: number) => void;
  onQuick?: (text: string, attachments: Attachment[]) => QuickSendResult;
}): FrameAnnotationController {
  const { scope, projectPath } = opts;
  const state = useSyncExternalStore(
    subscribeAnnotationStore,
    () => getAnnotationSnapshot(scope, projectPath),
    () => getAnnotationSnapshot(scope, projectPath),
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    ensureAnnotationStoreProject(projectPath);
    setError('');
    setFeedback('');
  }, [projectPath]);

  const dispatch = useCallback(
    (action: Parameters<typeof dispatchAnnotationAction>[1]) => {
      dispatchAnnotationAction(scope, action, projectPath);
    },
    [scope, projectPath],
  );

  const currentFrame = computeFrameIndex(opts.timeSec, opts.fps);
  const filterScope = useMemo(
    () => (opts.target ? { target: opts.target } : { sceneId: opts.sceneId }),
    [opts.sceneId, opts.target],
  );
  const visibleItems = useMemo(
    () => annotationsForFrame(state.items, currentFrame, filterScope),
    [state.items, currentFrame, filterScope],
  );

  const onToggleMode = () => {
    setError('');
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
    setError('');
    setFeedback('');
    const resolved = opts.target ? (opts.resolveSceneAt?.(opts.timeSec) ?? null) : null;
    const mappedSceneId = opts.sceneId ?? resolved?.sceneId;
    const sceneFrame = resolved ? computeFrameIndex(resolved.localTimeSec, opts.fps) : undefined;
    const sceneTimeSec = resolved ? round3(resolved.localTimeSec) : undefined;
    dispatch({
      type: 'add_item',
      item: {
        id: allocateAnnotationId(projectPath),
        ...(mappedSceneId ? { sceneId: mappedSceneId } : {}),
        ...(opts.target ? { target: opts.target } : {}),
        frame: currentFrame,
        timeSec: opts.timeSec,
        ...(sceneFrame !== undefined ? { sceneFrame } : {}),
        ...(sceneTimeSec !== undefined ? { sceneTimeSec } : {}),
        fps: opts.fps,
        shape: draft.shape,
        bbox: draft.bbox,
        resolution: opts.resolution,
        note: draft.note,
      },
    });
  };

  const onSendToAgent = () => {
    if (sending || !opts.onQuick) return;
    const prompt = formatAnnotationsForAgent(state.items, {
      defaultSceneId: opts.sceneId,
      target: opts.target,
      resolution: opts.resolution,
      fps: opts.fps,
    });
    if (!prompt) return;
    const count = state.items.length;
    setSending(true);
    setError('');
    setFeedback('');
    void Promise.resolve()
      .then(() => opts.onQuick?.(prompt, []))
      .then(
        (accepted) => {
          if (accepted === false) {
            setError('当前无法发送批注（对话正忙或发送失败），已保留全部批注，请稍后重试。');
            return;
          }
          dispatch({ type: 'clear_all' });
          dispatch({ type: 'set_mode', active: false });
          setFeedback(`已发送 ${count} 条画面批注给导演，将按标注帧做局部返修。`);
        },
        () => {
          setError('发送批注失败，已保留全部批注，请稍后重试。');
        },
      )
      .finally(() => {
        setSending(false);
      });
  };

  return {
    active: state.active,
    shape: state.shape,
    items: state.items,
    visibleItems,
    selectedId: state.selectedId,
    resolution: opts.resolution,
    fps: opts.fps,
    sending,
    error,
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
