import type { ShotPreviewVideoInfo } from '../../types';

interface Props {
  hasHtml: boolean;
  previewVideo: ShotPreviewVideoInfo | null;
  previewRendering: boolean;
  previewError: string;
  onRunPreviewRender?: () => void;
}

/** Isolated half-res `--preview` fast render trigger and inline video player inside ShotDesignerDialog. */
export function ShotRenderPreviewBox({
  hasHtml,
  previewVideo,
  previewRendering,
  previewError,
  onRunPreviewRender,
}: Props) {
  return (
    <div className="sd-render-preview-box" aria-label="半清实拍试渲预览">
      <div className="sd-preview-head">
        <div>
          <h4>半清实拍试渲 (--preview)</h4>
          <span className="sd-preview-sub">隔离输出至 .onset/preview/，绝不覆盖正式高清成片</span>
        </div>
      </div>

      <button
        type="button"
        className="primary"
        disabled={previewRendering || !onRunPreviewRender}
        onClick={() => onRunPreviewRender?.()}
      >
        {previewRendering ? (
          <>
            <span className="sd-spinner" aria-hidden="true" />
            正在半清快渲试看…
          </>
        ) : (
          '半清快渲试看'
        )}
      </button>

      {previewError && (
        <p className="sd-render-hint" role="alert">
          {previewError}
        </p>
      )}

      {!hasHtml && !previewVideo && !previewError && (
        <p className="sd-render-hint">
          当前镜头尚未生成合成源码（index.html）。请先让导演生成该镜头画面，再执行半清快渲试看。
        </p>
      )}

      {previewVideo && (
        <>
          <video
            key={previewVideo.url}
            className="sd-render-preview-video"
            src={previewVideo.url}
            controls
            autoPlay
            loop
            muted
            playsInline
          />
          <span className="sd-render-preview-meta">
            {previewVideo.width && previewVideo.height ? `${previewVideo.width}×${previewVideo.height} · ` : ''}
            {previewVideo.durationSec ? `${previewVideo.durationSec.toFixed(1)}s · ` : ''}
            {previewVideo.elapsedMs !== undefined ? `耗时 ${(previewVideo.elapsedMs / 1000).toFixed(1)}s · ` : ''}
            {previewVideo.previewPath}
          </span>
        </>
      )}
    </div>
  );
}
