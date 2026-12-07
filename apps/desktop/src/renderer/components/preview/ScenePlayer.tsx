import type { MutableRefObject, PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { useRef, useState } from 'react';
import type { Box, Scene } from '../../types';
import {
  type AnnotationShape,
  computeFrameIndex,
  type FrameAnnotationItem,
  FrameAnnotationOverlay,
  FrameAnnotationPanel,
  type NormalizedBBox,
  type VideoResolution,
} from '../frame-annotation';
import { Icon } from '../Icon';
import { SelectionBar } from './SelectionBar';
import { clock, FPS } from './shared';

export interface DragRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface ScenePlayerAnnotationProps {
  active: boolean;
  shape: AnnotationShape;
  items: readonly FrameAnnotationItem[];
  visibleItems: ReadonlyArray<{ item: FrameAnnotationItem; number: number }>;
  selectedId: string | null;
  resolution: VideoResolution;
  fps: number;
  sending?: boolean;
  error?: string;
  feedback?: string;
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

export interface ScenePlayerProps {
  scene: Scene;
  version: number;
  hasHtml: boolean;
  fps?: number;
  videoRef: RefObject<HTMLVideoElement | null>;
  resumeTimeRef: MutableRefObject<number | null>;
  time: number;
  duration: number;
  playing: boolean;
  drag: DragRect | null;
  dragging: boolean;
  annotation?: ScenePlayerAnnotationProps;
  onTime: (t: number) => void;
  onDuration: (d: number) => void;
  onPlaying: (playing: boolean) => void;
  onDrag: (drag: DragRect | null) => void;
  onDragging: (dragging: boolean) => void;
  onEnterEdit: () => void;
  onStep: (frames: number) => void;
  onToggle: () => void;
  toVideoBox: () => Box | undefined;
  onFix: () => void;
  onAttach: () => void;
}

export function ScenePlayer(props: ScenePlayerProps) {
  const {
    scene,
    version,
    hasHtml,
    fps = FPS,
    videoRef,
    resumeTimeRef,
    time,
    duration,
    playing,
    drag,
    dragging,
    annotation,
    onTime,
    onDuration,
    onPlaying,
    onDrag,
    onDragging,
    onEnterEdit,
    onStep,
    onToggle,
    toVideoBox,
    onFix,
    onAttach,
  } = props;
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [hasDraft, setHasDraft] = useState(false);

  const point = (e: ReactPointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const annotActive = Boolean(annotation?.active);
  const currentFrame = computeFrameIndex(time, fps);
  const totalFrames = computeFrameIndex(duration, fps);

  return (
    <div className="scene-stage">
      <div className="stage-frame" ref={frame}>
        <video
          ref={videoRef}
          preload="metadata"
          src={`/api/scenes/${encodeURIComponent(scene.id)}/asset?v=${scene.output_stamp ?? version}`}
          onLoadedMetadata={(e) => {
            onDuration(e.currentTarget.duration || 0);
            if (resumeTimeRef.current !== null) {
              const target = Math.max(0, Math.min(e.currentTarget.duration || 0, resumeTimeRef.current));
              resumeTimeRef.current = null;
              e.currentTarget.currentTime = target;
            }
          }}
          onTimeUpdate={(e) => onTime(e.currentTarget.currentTime)}
          onSeeked={(e) => onTime(e.currentTarget.currentTime)}
          onPlay={() => onPlaying(true)}
          onPause={() => onPlaying(false)}
        />
        {(hasHtml || annotation) && (
          <div className="stage-top-actions">
            {annotation && (
              <button
                type="button"
                className={`stage-annot-btn${annotation.active ? ' active' : ''}`}
                id="toggle-frame-annotate"
                aria-pressed={annotation.active}
                title="暂停当前帧并框选标注修改意见，收集后一键发给导演局部返修"
                onClick={annotation.onToggleMode}
              >
                <Icon name="region" size={12} /> 标注审片
                {annotation.items.length > 0 && <span className="stage-annot-badge">{annotation.items.length}</span>}
              </button>
            )}
            {hasHtml && (
              <button
                type="button"
                className="stage-edit-btn"
                id="enter-html-edit"
                title="切换到实时 HTML 画面，直接拖拽调整元素或与 AI 局部修改"
                onClick={onEnterEdit}
              >
                <Icon name="edit" size={12} /> 编辑画面
              </button>
            )}
          </div>
        )}
        {annotActive && annotation ? (
          <FrameAnnotationOverlay
            active={annotation.active}
            shape={annotation.shape}
            frameKey={`${scene.id}:${currentFrame}`}
            videoRef={videoRef}
            frameRef={frame}
            resolution={annotation.resolution}
            visibleItems={annotation.visibleItems}
            selectedId={annotation.selectedId}
            onSelect={annotation.onSelect}
            onCommit={annotation.onCommit}
            onPauseVideo={() => videoRef.current?.pause()}
            onExitMode={annotation.onExitMode}
            onDraftChange={setHasDraft}
          />
        ) : (
          <>
            {/* 画面上直接拖就是圈选（会先暂停），点一下是播放 / 暂停。 */}
            <div
              className="select-layer"
              title={drag ? '' : '点一下播放 / 暂停，拖动圈出一块'}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                const p = point(e);
                press.current = { x: p.x, y: p.y, moved: false };
              }}
              onPointerMove={(e) => {
                const start = press.current;
                if (!start || !(e.buttons & 1)) return;
                const p = point(e);
                if (!start.moved && Math.hypot(p.x - start.x, p.y - start.y) < 5) return;
                if (!start.moved) {
                  start.moved = true;
                  videoRef.current?.pause();
                  onDragging(true);
                }
                onDrag({ x0: start.x, y0: start.y, x1: p.x, y1: p.y });
              }}
              onPointerUp={() => {
                const start = press.current;
                press.current = null;
                onDragging(false);
                if (!start) return;
                if (start.moved) {
                  if (!toVideoBox()) onDrag(null);
                  return;
                }
                if (drag) onDrag(null);
                else onToggle();
              }}
              onPointerCancel={() => {
                press.current = null;
                onDragging(false);
              }}
            >
              {drag && (
                <i
                  className="select-box"
                  style={{
                    left: Math.min(drag.x0, drag.x1),
                    top: Math.min(drag.y0, drag.y1),
                    width: Math.abs(drag.x1 - drag.x0),
                    height: Math.abs(drag.y1 - drag.y0),
                  }}
                />
              )}
            </div>
            {drag && !dragging && (
              <SelectionBar
                drag={drag}
                frame={frame.current}
                onFix={onFix}
                onAttach={onAttach}
                onClear={() => onDrag(null)}
              />
            )}
          </>
        )}
      </div>
      <div className="transport">
        <button
          className="step"
          disabled={hasDraft}
          onClick={() => onStep(-1)}
          aria-label="后退一帧"
          title={hasDraft ? '请先添加或取消当前画面批注草稿' : '后退一帧（←，Shift+← 10 帧）'}
        >
          <Icon name="prev" size={14} />
        </button>
        <button
          className="play"
          disabled={hasDraft}
          onClick={onToggle}
          aria-label={playing ? '暂停' : '播放'}
          title={hasDraft ? '请先添加或取消当前画面批注草稿' : '播放 / 暂停（空格）'}
        >
          <Icon name={playing ? 'pause' : 'play'} size={14} />
        </button>
        <button
          className="step"
          disabled={hasDraft}
          onClick={() => onStep(1)}
          aria-label="前进一帧"
          title={hasDraft ? '请先添加或取消当前画面批注草稿' : '前进一帧（→，Shift+→ 10 帧）'}
        >
          <Icon name="next" size={14} />
        </button>
        <span className="timecode">{clock(time)}</span>
        <span className="mono small muted">/ {clock(duration)}</span>
        <input
          className="scrub"
          type="range"
          disabled={hasDraft}
          min={0}
          max={duration || 0}
          step={1 / fps}
          value={time}
          aria-label="播放位置"
          title={hasDraft ? '请先添加或取消当前画面批注草稿' : undefined}
          onChange={(e) => {
            if (hasDraft) return;
            const v = videoRef.current;
            if (v) v.currentTime = Number(e.currentTarget.value);
          }}
        />
        <span className="mono small muted">
          帧 {currentFrame} / {totalFrames}
        </span>
      </div>
      {annotation && (
        <FrameAnnotationPanel
          active={annotation.active}
          shape={annotation.shape}
          items={annotation.items}
          selectedId={annotation.selectedId}
          currentFrame={currentFrame}
          timeSec={time}
          sending={annotation.sending}
          error={annotation.error}
          feedback={annotation.feedback}
          onShape={annotation.onShape}
          onExit={annotation.onExitMode}
          onJump={annotation.onJump}
          onUpdateNote={annotation.onUpdateNote}
          onRemove={annotation.onRemove}
          onClearAll={annotation.onClearAll}
          onSendToAgent={annotation.onSendToAgent}
        />
      )}
    </div>
  );
}
