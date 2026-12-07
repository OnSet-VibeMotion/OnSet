import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import {
  type AnnotationShape,
  type ContentRect,
  computeVideoContentRect,
  type FrameAnnotationItem,
  type NormalizedBBox,
  normalizedBBoxToContentPixels,
  type PointerDragRect,
  pointerRectToNormalizedBBox,
  type VideoResolution,
} from './frameAnnotationMath';

export interface FrameAnnotationOverlayProps {
  active: boolean;
  shape: AnnotationShape;
  frameKey?: string;
  videoRef: RefObject<HTMLVideoElement | null>;
  frameRef: RefObject<HTMLDivElement | null>;
  resolution: VideoResolution;
  visibleItems: ReadonlyArray<{ item: FrameAnnotationItem; number: number }>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onCommit: (draft: { shape: AnnotationShape; bbox: NormalizedBBox; note: string }) => void;
  onPauseVideo: () => void;
  onExitMode: () => void;
  onDraftChange?: (hasDraft: boolean) => void;
}

interface PendingDraft {
  shape: AnnotationShape;
  bbox: NormalizedBBox;
}

function measureContentRect(
  video: HTMLVideoElement | null,
  frame: HTMLDivElement | null,
  fallbackResolution: VideoResolution,
): ContentRect | null {
  const containerW = video?.clientWidth || frame?.clientWidth || 0;
  const containerH = video?.clientHeight || frame?.clientHeight || 0;
  const videoW = video && video.videoWidth > 0 ? video.videoWidth : fallbackResolution.width;
  const videoH = video && video.videoHeight > 0 ? video.videoHeight : fallbackResolution.height;
  return computeVideoContentRect(containerW, containerH, videoW, videoH);
}

export function FrameAnnotationOverlay(props: FrameAnnotationOverlayProps) {
  const {
    active,
    shape,
    frameKey,
    videoRef,
    frameRef,
    resolution,
    visibleItems,
    selectedId,
    onSelect,
    onCommit,
    onPauseVideo,
    onExitMode,
    onDraftChange,
  } = props;

  const [contentRect, setContentRect] = useState<ContentRect | null>(null);
  const [draftBBox, setDraftBBox] = useState<NormalizedBBox | null>(null);
  const [pending, setPending] = useState<PendingDraft | null>(null);
  const [noteText, setNoteText] = useState('');
  const pressRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const syncRect = useCallback(() => {
    setContentRect(measureContentRect(videoRef.current, frameRef.current, resolution));
  }, [videoRef, frameRef, resolution]);

  useEffect(() => {
    if (!active) {
      setDraftBBox(null);
      setPending(null);
      setNoteText('');
      pressRef.current = null;
      return;
    }
    syncRect();
    const video = videoRef.current;
    const frame = frameRef.current;
    video?.addEventListener('loadedmetadata', syncRect);
    video?.addEventListener('resize', syncRect);
    window.addEventListener('resize', syncRect);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(syncRect);
      if (video) observer.observe(video);
      if (frame) observer.observe(frame);
    }
    return () => {
      video?.removeEventListener('loadedmetadata', syncRect);
      video?.removeEventListener('resize', syncRect);
      window.removeEventListener('resize', syncRect);
      observer?.disconnect();
    };
  }, [active, syncRect, videoRef, frameRef]);

  useEffect(() => {
    setDraftBBox(null);
    setPending(null);
    setNoteText('');
    pressRef.current = null;
  }, [frameKey]);

  useEffect(() => {
    if (pending) inputRef.current?.focus();
    onDraftChange?.(Boolean(pending));
  }, [pending, onDraftChange]);

  useEffect(() => () => onDraftChange?.(false), [onDraftChange]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (pending) {
        e.preventDefault();
        setPending(null);
        setNoteText('');
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      onExitMode();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, pending, onExitMode]);

  if (!active) return null;

  const liveRect = contentRect ?? measureContentRect(videoRef.current, frameRef.current, resolution);

  const localPoint = (e: ReactPointerEvent<HTMLDivElement>) => {
    const bounds = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - bounds.left, y: e.clientY - bounds.top };
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.frame-annot-popover, .frame-annot-pin')) return;
    const measured = measureContentRect(videoRef.current, frameRef.current, resolution);
    if (measured) setContentRect(measured);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const pt = localPoint(e);
    pressRef.current = { x: pt.x, y: pt.y, moved: false };
    setPending(null);
    setNoteText('');
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = pressRef.current;
    if (!start || !(e.buttons & 1)) return;
    const pt = localPoint(e);
    if (!start.moved && Math.hypot(pt.x - start.x, pt.y - start.y) < 4) return;
    if (!start.moved) {
      start.moved = true;
      onPauseVideo();
    }
    const measured = measureContentRect(videoRef.current, frameRef.current, resolution);
    if (!measured) return;
    setContentRect(measured);
    const drag: PointerDragRect = { x0: start.x, y0: start.y, x1: pt.x, y1: pt.y };
    setDraftBBox(pointerRectToNormalizedBBox(drag, measured));
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = pressRef.current;
    pressRef.current = null;
    if (!start) return;
    if (!start.moved) {
      setDraftBBox(null);
      onSelect(null);
      return;
    }
    const pt = localPoint(e);
    const measured = measureContentRect(videoRef.current, frameRef.current, resolution);
    const bbox = measured
      ? pointerRectToNormalizedBBox({ x0: start.x, y0: start.y, x1: pt.x, y1: pt.y }, measured)
      : null;
    setDraftBBox(null);
    if (!bbox) return;
    if (measured) setContentRect(measured);
    setPending({ shape, bbox });
    setNoteText('');
  };

  const handlePointerCancel = () => {
    pressRef.current = null;
    setDraftBBox(null);
  };

  const submitDraft = () => {
    const clean = noteText.trim();
    if (!pending || !clean) return;
    onCommit({ shape: pending.shape, bbox: pending.bbox, note: clean });
    setPending(null);
    setNoteText('');
  };

  const cancelDraft = () => {
    setPending(null);
    setNoteText('');
  };

  const renderShapeSvg = (key: string, itemShape: AnnotationShape, bbox: NormalizedBBox, className: string) => {
    if (!liveRect) return null;
    const px = normalizedBBoxToContentPixels(bbox, liveRect);
    if (itemShape === 'circle') {
      return (
        <ellipse
          key={key}
          cx={px.left + px.width / 2}
          cy={px.top + px.height / 2}
          rx={px.width / 2}
          ry={px.height / 2}
          className={className}
        />
      );
    }
    return <rect key={key} x={px.left} y={px.top} width={px.width} height={px.height} rx={3} className={className} />;
  };

  const popoverStyle = (() => {
    if (!pending || !liveRect) return undefined;
    const px = normalizedBBoxToContentPixels(pending.bbox, liveRect);
    const containerW = videoRef.current?.clientWidth || frameRef.current?.clientWidth || liveRect.x + liveRect.width;
    const containerH = videoRef.current?.clientHeight || frameRef.current?.clientHeight || liveRect.y + liveRect.height;
    const popW = 296;
    const popH = 82;
    const left = Math.max(8, Math.min(px.left, Math.max(8, containerW - popW - 8)));
    const below = px.top + px.height + 10;
    const top = below + popH <= containerH - 8 ? below : Math.max(8, px.top - popH - 10);
    return { left, top };
  })();

  return (
    <div
      className="frame-annot-layer"
      role="region"
      aria-label="画面标注画布"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
    >
      <svg className="frame-annot-svg" aria-hidden="true">
        {visibleItems.map(({ item }) =>
          renderShapeSvg(
            item.id,
            item.shape,
            item.bbox,
            `frame-annot-shape${selectedId === item.id ? ' selected' : ''}`,
          ),
        )}
        {draftBBox && renderShapeSvg('draft', shape, draftBBox, 'frame-annot-shape draft')}
        {pending && renderShapeSvg('pending', pending.shape, pending.bbox, 'frame-annot-shape pending')}
      </svg>

      {liveRect &&
        visibleItems.map(({ item, number }) => {
          const px = normalizedBBoxToContentPixels(item.bbox, liveRect);
          return (
            <button
              key={item.id}
              type="button"
              className={`frame-annot-pin${selectedId === item.id ? ' selected' : ''}`}
              style={{ left: px.left, top: px.top }}
              aria-label={`批注 #${number}：${item.note}`}
              title={`#${number} ${item.note}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(selectedId === item.id ? null : item.id);
              }}
            >
              {number}
            </button>
          );
        })}

      {pending && (
        <div
          className="frame-annot-popover"
          role="dialog"
          aria-label="添加画面批注"
          style={popoverStyle}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <input
            ref={inputRef}
            type="text"
            className="frame-annot-input"
            aria-label="批注内容"
            placeholder="写下这条画面的修改意见…（Enter 添加，Esc 取消）"
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.stopPropagation();
                submitDraft();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                cancelDraft();
              }
            }}
          />
          <div className="frame-annot-popover-actions">
            <span className="frame-annot-popover-tag">{pending.shape === 'circle' ? '圆框' : '矩形'}</span>
            <span className="spacer" />
            <button type="button" className="ghost" onClick={cancelDraft}>
              取消
            </button>
            <button type="button" className="primary" disabled={!noteText.trim()} onClick={submitDraft}>
              <Icon name="check" size={11} /> 添加
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
