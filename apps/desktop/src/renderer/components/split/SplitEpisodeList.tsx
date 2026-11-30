import { formatMmSs, previewCutUrl, type SplitEpisodeSpec } from './splitTypes';

interface SplitEpisodeListProps {
  episodes: readonly SplitEpisodeSpec[];
  fps: number;
  microFadeMs: number;
  previewEp: number | null;
  onTogglePreview: (ep: number | null) => void;
  onTitleChange: (index: number, title: string) => void;
}

export function SplitEpisodeList({
  episodes,
  fps,
  microFadeMs,
  previewEp,
  onTogglePreview,
  onTitleChange,
}: SplitEpisodeListProps) {
  return (
    <ul className="split-ep-list">
      {episodes.map((ep, idx) => {
        const dur = (ep.end_frame_exclusive - ep.start_frame) / fps;
        const rb = ep.boundary_right;
        const showingPreview = previewEp === ep.episode && rb;
        return (
          <li key={`${ep.episode}-${ep.scene_ids[0]}`} className="split-ep-card">
            <div className="split-ep-row">
              <span className="split-ep-badge mono">EP{String(ep.episode).padStart(2, '0')}</span>
              <input
                type="text"
                className="split-ep-title"
                aria-label={`第 ${ep.episode} 集标题`}
                value={ep.title}
                onChange={(e) => onTitleChange(idx, e.currentTarget.value)}
              />
              <span className="split-ep-meta mono">
                {formatMmSs(dur)} · {ep.scene_ids.length} 镜
              </span>
              {rb ? (
                <span className={`split-grade ${rb.grade}`}>
                  {rb.grade === 'clean' ? '绿灯' : rb.grade === 'tight_safe' ? '黄灯' : '红灯'}
                </span>
              ) : (
                <span className="split-grade clean">收官</span>
              )}
            </div>
            {rb && (
              <div className="split-ep-foot">
                <span className="split-ep-note">{rb.warnings[0] ?? `切口静音间隙 ${rb.align_gap_ms ?? '—'}ms`}</span>
                <button
                  type="button"
                  className="link"
                  onClick={() => onTogglePreview(showingPreview ? null : ep.episode)}
                >
                  {showingPreview ? '收起试听' : '▶ 试听切口'}
                </button>
              </div>
            )}
            {showingPreview && (
              <video
                className="split-preview-player"
                controls
                autoPlay
                src={previewCutUrl(ep.audio_end_seconds, microFadeMs)}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}
