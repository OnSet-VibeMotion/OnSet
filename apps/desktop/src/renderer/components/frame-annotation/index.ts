import './frame-annotation.css';

export { FilmAnnotatePlayer, type FilmAnnotatePlayerProps } from './FilmAnnotatePlayer';
export { FrameAnnotationOverlay, type FrameAnnotationOverlayProps } from './FrameAnnotationOverlay';
export { FrameAnnotationPanel, type FrameAnnotationPanelProps } from './FrameAnnotationPanel';
export {
  type AnnotationShape,
  type BackendTimelineSpan,
  buildSceneTimelineSpans,
  type ContentRect,
  computeFrameIndex,
  computeVideoContentRect,
  DEFAULT_FPS,
  DEFAULT_RESOLUTION,
  type FrameAnnotationItem,
  isAnnotationVisibleAtFrame,
  type NormalizedBBox,
  normalizedBBoxToContentPixels,
  normalizedBBoxToVideoPixels,
  type PixelBBox,
  type PointerDragRect,
  parseCanvasResolution,
  parseProjectFps,
  pointerRectToNormalizedBBox,
  resolveSceneAtTime,
  round3,
  round4,
  type SceneSpan,
  toSceneSpans,
  type VideoResolution,
} from './frameAnnotationMath';
export {
  type AgentAnnotationEntry,
  type AgentAnnotationPayload,
  annotationsForFrame,
  buildAnnotationPayload,
  type FormatAnnotationsContext,
  type FrameAnnotationAction,
  type FrameAnnotationState,
  formatAnnotationsForAgent,
  frameAnnotationReducer,
  initialAnnotationState,
} from './frameAnnotationState';
export {
  type AnnotationStoreScope,
  resetAnnotationStore,
} from './frameAnnotationStore';
export {
  type FrameAnnotationController,
  type QuickSendResult,
  useFrameAnnotations,
} from './useFrameAnnotations';
