import './frame-annotation.css';

export { FilmAnnotatePlayer, type FilmAnnotatePlayerProps } from './FilmAnnotatePlayer';
export { FrameAnnotationOverlay, type FrameAnnotationOverlayProps } from './FrameAnnotationOverlay';
export { FrameAnnotationPanel, type FrameAnnotationPanelProps } from './FrameAnnotationPanel';
export {
  type AnnotationShape,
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
  type FrameAnnotationController,
  useFrameAnnotations,
} from './useFrameAnnotations';
