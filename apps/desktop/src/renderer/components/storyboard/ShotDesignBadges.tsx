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
  onDesign,
}: {
  design?: ShotDesign;
  sceneId: string;
  onDesign: () => void;
}) {
  return (
    <div className="sb-shot-design" data-shot-design-scene={sceneId}>
      <button
        type="button"
        className={`sb-design-btn${design ? ' active' : ''}`}
        onClick={onDesign}
        title="打开可视化镜头设计器：看图选招、点选运镜节奏并实时预览骨架"
      >
        {design ? '调整镜头设计' : '设计镜头'}
      </button>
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
