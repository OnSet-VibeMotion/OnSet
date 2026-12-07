import { useEffect, useMemo, useRef, useState } from 'react';
import { playerProps } from '../../media';
import type { Attachment, ProjectState, Scene, SceneTimelineSpan } from '../../types';
import { Icon } from '../Icon';
import { clock, FPS } from '../preview/shared';
import { FrameAnnotationOverlay } from './FrameAnnotationOverlay';
import { FrameAnnotationPanel } from './FrameAnnotationPanel';
import {
  computeFrameIndex,
  parseCanvasResolution,
  parseProjectFps,
  resolveSceneAtTime,
  toSceneSpans,
} from './frameAnnotationMath';
import { type QuickSendResult, useFrameAnnotations } from './useFrameAnnotations';

export interface FilmAnnotatePlayerProps {
  src: string;
  target: string;
  scenes: readonly Scene[];
  timelineSpans?: readonly SceneTimelineSpan[];
  state: ProjectState | null;
  onVideo?: (path: string) => void;
  onQuick?: (text: string, attachments: Attachment[], draftOnly?: boolean, appendDraft?: boolean) => QuickSendResult;
}

export function FilmAnnotatePlayer({
  src,
  target,
  scenes,
  timelineSpans,
  state,
  onVideo,
  onQuick,
}: FilmAnnotatePlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const pendingSeekRef = useRef<{ target: string; timeSec: number } | null>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);

  const projectFps = parseProjectFps(state?.metadata.fps, FPS);
  const sceneSpans = useMemo(() => toSceneSpans(timelineSpans, scenes), [timelineSpans, scenes]);
  const mappedScene = useMemo(() => resolveSceneAtTime(time, sceneSpans), [time, sceneSpans]);
  const resolution = parseCanvasResolution(
    state?.metadata.canvas,
    videoRef.current && videoRef.current.videoWidth > 0
      ? { width: videoRef.current.videoWidth, height: videoRef.current.videoHeight }
      : undefined,
  );
  const annotation = useFrameAnnotations({
    scope: 'final',
    projectPath: state?.project.path,
    target,
    resolveSceneAt: (t) => resolveSceneAtTime(t, sceneSpans),
    timeSec: time,
    fps: projectFps,
    resolution,
    videoRef,
    onPause: () => setPlaying(false),
    onSwitchTarget: onVideo
      ? (nextTarget, timeSec) => {
          pendingSeekRef.current = { target: nextTarget, timeSec };
          onVideo(nextTarget);
        }
      : undefined,
    onQuick,
  });

  useEffect(() => {
    setTime(0);
    setDuration(0);
    setPlaying(false);
    if (pendingSeekRef.current && pendingSeekRef.current.target !== target) {
      pendingSeekRef.current = null;
    }
  }, [target]);

  useEffect(() => {
    if (!annotation.active || hasDraft) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
      if (document.querySelector('.frame-annot-popover')) return;
      const v = videoRef.current;
      if (!v) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const frames = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1);
        v.pause();
        v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + frames / projectFps));
      } else if (e.key === ' ' && !el?.closest('button, summary, a')) {
        e.preventDefault();
        if (v.paused) void v.play();
        else v.pause();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [annotation.active, hasDraft, projectFps]);

  const step = (frames: number) => {
    if (hasDraft) return;
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + frames / projectFps));
  };

  const togglePlay = () => {
    if (hasDraft) return;
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play();
    else v.pause();
  };

  const currentFrame = computeFrameIndex(time, projectFps);
  const totalFrames = computeFrameIndex(duration, projectFps);

  return (
    <>
      <div className="stage-frame" ref={frameRef}>
        <video
          ref={videoRef}
          controls={!annotation.active}
          controlsList={playerProps.controlsList}
          preload="metadata"
          src={src}
          onLoadedMetadata={(e) => {
            const dur = e.currentTarget.duration || 0;
            setDuration(dur);
            if (pendingSeekRef.current && pendingSeekRef.current.target === target) {
              const seekTo = Math.max(
                0,
                Math.min(dur || pendingSeekRef.current.timeSec, pendingSeekRef.current.timeSec),
              );
              pendingSeekRef.current = null;
              e.currentTarget.currentTime = seekTo;
            }
          }}
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          onSeeked={(e) => setTime(e.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        />
        {onQuick && (
          <div className="stage-top-actions">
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
          </div>
        )}
        <FrameAnnotationOverlay
          active={annotation.active}
          shape={annotation.shape}
          frameKey={`${target}:${currentFrame}`}
          videoRef={videoRef}
          frameRef={frameRef}
          resolution={annotation.resolution}
          visibleItems={annotation.visibleItems}
          selectedId={annotation.selectedId}
          onSelect={annotation.onSelect}
          onCommit={annotation.onCommit}
          onPauseVideo={() => videoRef.current?.pause()}
          onExitMode={annotation.onExitMode}
          onDraftChange={setHasDraft}
        />
      </div>
      {annotation.active && (
        <div className="transport">
          <button
            className="step"
            disabled={hasDraft}
            onClick={() => step(-1)}
            aria-label="后退一帧"
            title={hasDraft ? '请先添加或取消当前画面批注草稿' : '后退一帧（←，Shift+← 10 帧）'}
          >
            <Icon name="prev" size={14} />
          </button>
          <button
            className="play"
            disabled={hasDraft}
            onClick={togglePlay}
            aria-label={playing ? '暂停' : '播放'}
            title={hasDraft ? '请先添加或取消当前画面批注草稿' : '播放 / 暂停（空格）'}
          >
            <Icon name={playing ? 'pause' : 'play'} size={14} />
          </button>
          <button
            className="step"
            disabled={hasDraft}
            onClick={() => step(1)}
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
            step={1 / projectFps}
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
      )}
      {onQuick && (
        <FrameAnnotationPanel
          active={annotation.active}
          shape={annotation.shape}
          items={annotation.items}
          selectedId={annotation.selectedId}
          currentFrame={currentFrame}
          timeSec={time}
          mappedSceneId={mappedScene?.sceneId}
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
    </>
  );
}
