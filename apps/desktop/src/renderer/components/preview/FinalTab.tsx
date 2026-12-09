import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { rawURL } from '../../api';
import { canReveal, revealInFinder, revealLabel } from '../../reveal';
import type { Attachment, ProjectState, Scene, SceneTimelineSpan, TreeFile } from '../../types';
import { FilmAnnotatePlayer, type QuickSendResult } from '../frame-annotation';
import { SplitModal } from '../split/SplitModal';
import { fetchSplitAnalyze, formatMmSs } from '../split/splitTypes';
import { BrandBumperControls } from './BrandBumperControls';
import {
  type FilmReviewProps,
  FilmVersions,
  finalLabels,
  reviewMismatch,
  reviewProblems,
  silentMaster,
} from './filmReview';
import { type BuiltinTab, clock, Empty, type RunAction } from './shared';

/** 成片页：左边是片子，右边是复查摘要与下一步。复查的细节（交界帧、联系表）在「复查」页。 */
export function FinalTab({
  video: current,
  variants,
  onVideo,
  review,
  tree,
  version,
  run,
  onTab,
  scenes = [],
  timelineSpans,
  state = null,
  onQuick,
}: FilmReviewProps & {
  tree: TreeFile[];
  version: number;
  run: RunAction;
  onTab?: (tab: BuiltinTab) => void;
  scenes?: Scene[];
  timelineSpans?: SceneTimelineSpan[];
  state?: ProjectState | null;
  onQuick?: (text: string, attachments: Attachment[], draftOnly?: boolean, appendDraft?: boolean) => QuickSendResult;
}) {
  // 只跟随影片自身的文件版本。项目里其他文件更新时，播放器保持当前位置。
  const currentFile = tree.find((file) => file.path === current);
  const currentMtime = currentFile?.mtime;
  const currentSize = currentFile?.size;
  const selectedFilm = useRef<object | null>(null);
  useLayoutEffect(() => {
    selectedFilm.current = {};
    return () => {
      selectedFilm.current = null;
    };
  }, [current, currentMtime, currentSize]);
  const report = review?.available && review.path === current ? review.report : undefined;
  const problems = reviewProblems(report);
  const seconds = report?.media?.duration_seconds;
  const [splitOpen, setSplitOpen] = useState(false);
  const [overTarget, setOverTarget] = useState<{ targetMaxMin: number; suggestedEps: number } | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  useEffect(() => {
    if (!current || !seconds || seconds <= 0) {
      setOverTarget(null);
      return;
    }
    let live = true;
    fetchSplitAnalyze().then(
      (data) => {
        if (!live) return;
        const maxMin = data.target_duration_minutes?.[1];
        if (maxMin && seconds > maxMin * 60 * 1.4 && data.scenes.length >= 2) {
          setOverTarget({ targetMaxMin: maxMin, suggestedEps: data.default_plan.episodes.length });
        } else {
          setOverTarget(null);
        }
      },
      () => {
        if (live) setOverTarget(null);
      },
    );
    return () => {
      live = false;
    };
  }, [current, seconds, version]);
  const num = (v?: number, digits = 1) => (v == null ? '—' : v.toFixed(digits).replace('-', '−'));
  return (
    <div className="final-tab">
      {overTarget && !bannerDismissed && seconds && (
        <div className="final-split-banner" role="status">
          <span>
            成片时长 {formatMmSs(seconds)}，超出原定 {overTarget.targetMaxMin} 分钟目标，可零重渲一键拆成{' '}
            {overTarget.suggestedEps} 集
          </span>
          <div className="final-split-banner-actions">
            <button type="button" className="primary" onClick={() => setSplitOpen(true)}>
              拆分成多集…
            </button>
            <button
              type="button"
              className="ghost icon"
              aria-label="忽略超长提示"
              onClick={() => setBannerDismissed(true)}
            >
              ✕
            </button>
          </div>
        </div>
      )}
      <div className="scene-layout">
        <div className="scene-stage">
          {current ? (
            <FilmAnnotatePlayer
              src={rawURL(current, currentMtime ?? version)}
              target={current}
              scenes={scenes}
              timelineSpans={timelineSpans}
              state={state}
              onVideo={onVideo}
              onQuick={onQuick}
            />
          ) : (
            <Empty>还没有成片。镜头都出片后，可以先拼接无声母版。</Empty>
          )}
        </div>
        <aside className="scene-info">
          <span className="eyebrow">成片{seconds ? ` · ${clock(seconds).replace(/\.\d+$/, '')}` : ''}</span>
          <h1 className="scene-title">{current ? (finalLabels[current] ?? current) : '还没有成片'}</h1>
          <FilmVersions video={current} variants={variants} onVideo={onVideo} />
          {report ? (
            <dl className="final-review">
              <dt>复查</dt>
              <dd className={problems.length ? 'bad' : 'ok'}>
                {problems.length ? (
                  <button className="link" onClick={() => onTab?.('review')}>
                    {problems.length} 个问题，去看
                  </button>
                ) : (
                  '没有问题'
                )}
              </dd>
              {report.expected_frames != null && (
                <>
                  <dt>帧数</dt>
                  <dd className="mono">
                    {report.counted_frames ?? '—'} / {report.expected_frames}
                  </dd>
                </>
              )}
              {report.loudness && (
                <>
                  <dt>响度</dt>
                  <dd className="mono">{num(report.loudness.integrated_lufs)} LUFS</dd>
                  <dt>真峰</dt>
                  <dd className="mono">{num(report.loudness.true_peak_dbtp)} dBTP</dd>
                </>
              )}
            </dl>
          ) : (
            <p className="scene-meta">
              {review?.available ? reviewMismatch : current && !review ? '正在读取复查报告…' : '还没有复查。'}
            </p>
          )}
          {current !== silentMaster && report?.ok && !review?.can_approve && (
            <p className="scene-meta">当前视频需要重新通过交付复查，才能确认发布。</p>
          )}
          <div className="scene-actions">
            {current && review?.can_approve && report?.video_sha256 && (
              <button
                className="primary"
                id="final-approve"
                title="确认后会把这次制作里记下的问题整理成经验（调用一次 AI），然后去发布页"
                onClick={() => {
                  const startedFrom = selectedFilm.current;
                  run(
                    '/api/memory/actions/consolidate',
                    { final: true, video: current, video_sha256: report.video_sha256 },
                    () => {
                      if (selectedFilm.current === startedFrom) onTab?.('publish');
                    },
                  );
                }}
              >
                确认可用，去发布
              </button>
            )}
            {current && (
              <button onClick={() => run('/api/review/run', { video: current })}>{report ? '重新复查' : '复查'}</button>
            )}
            {current && (
              <button type="button" id="final-split-episodes" onClick={() => setSplitOpen(true)}>
                拆分成多集…
              </button>
            )}
          </div>
          <BrandBumperControls video={current} version={version} run={run} />
          <div className="final-more">
            <button className="link" onClick={() => run('/api/commands/project.concat')}>
              拼接无声母版
            </button>
            <button className="link" onClick={() => run('/api/render/all')}>
              渲染全部镜头
            </button>
            {canReveal && current && (
              <button className="link" id="reveal-final" onClick={() => revealInFinder(current)}>
                {revealLabel}
              </button>
            )}
          </div>
        </aside>
      </div>
      <SplitModal open={splitOpen} onClose={() => setSplitOpen(false)} run={run} />
    </div>
  );
}
