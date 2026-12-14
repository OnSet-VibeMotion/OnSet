import type { ShotDesign } from '../../types';

const CAMERA_LABEL: Record<string, string> = {
  static: '稳机',
  'push-in': '推进',
  'pull-out': '拉远',
  'focus-zoom': '聚焦缩放',
  orbit: '环绕',
  'pan-slide': '横移',
  'dolly-zoom': '希区柯克变焦',
};

const MOOD_LABEL: Record<string, string> = {
  'crisp-explainer': '干脆讲解',
  hypercut: '高能快切',
  'cinematic-breath': '电影呼吸',
  'playful-spring': '轻快微弹',
};

/**
 * Compact saved Shot Design status row + 「设计镜头 / Design Shot」 trigger button
 * rendered inside each Storyboard SceneCard.
 */
export function ShotDesignRow({
  design,
  sceneId,
  hasHtml = false,
  onDesign,
  onPreviewRender,
}: {
  design?: ShotDesign;
  sceneId: string;
  hasHtml?: boolean;
  onDesign: () => void;
  onPreviewRender?: () => void;
}) {
  return (
    <div className="sb-shot-design" data-shot-design-scene={sceneId}>
      <button
        type="button"
        className={`sb-design-btn${design ? ' active' : ''}`}
        onClick={onDesign}
        title="打开可视化镜头设计器：看图选招、空间草图画布、3 选 1 脑洞与半清试渲"
      >
        {design ? '调整镜头设计' : '设计镜头'}
      </button>
      {hasHtml && onPreviewRender && (
        <button
          type="button"
          className="sb-design-btn"
          onClick={onPreviewRender}
          title="执行隔离的半清 ultrafast 快速试渲（不覆盖正式高清产物）"
        >
          半清试渲
        </button>
      )}
      {design ? (
        <div className="sb-shot-badges" aria-label={`镜头 ${sceneId} 视觉设计`}>
          {design.patternId && <span className="sb-sd-badge accent">{design.patternId}</span>}
          {design.fxComponent && <span className="sb-sd-badge fx">FX: {design.fxComponent}</span>}
          {design.cameraMove && (
            <span className="sb-sd-badge">{CAMERA_LABEL[design.cameraMove] ?? design.cameraMove}</span>
          )}
          {design.pacingMood && (
            <span className="sb-sd-badge">{MOOD_LABEL[design.pacingMood] ?? design.pacingMood}</span>
          )}
          {(design.focusStart || design.focusEnd) && <span className="sb-sd-badge accent">聚焦轨迹</span>}
          {design.sketchPath && <span className="sb-sd-badge accent">手绘草图</span>}
          {design.referenceAssets && design.referenceAssets.length > 0 && (
            <span className="sb-sd-badge">{design.referenceAssets.length} 个素材</span>
          )}
        </div>
      ) : (
        <span className="sb-shot-hint">AI 自动构图（可点选招式与运镜）</span>
      )}
    </div>
  );
}
