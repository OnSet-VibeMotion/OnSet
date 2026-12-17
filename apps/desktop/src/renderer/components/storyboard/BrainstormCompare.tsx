import type { CameraMove, PacingMood, ShotBrainstormOption, ShotDesign, ShotSubject } from '../../types';
import { ROLE_SPEC_MAP } from './blockout-helpers';
import { fallbackBlocksFor } from './ShotWireframePreview';

interface Props {
  sceneId: string;
  currentDesign: ShotDesign;
  options: ShotBrainstormOption[];
  ratio: '16:9' | '9:16' | '3:4';
  loading: boolean;
  onAdopt: (option: ShotBrainstormOption) => void;
}

const CAMERA_LABELS: Record<CameraMove, string> = {
  static: '稳机',
  'push-in': '推进',
  'pull-out': '拉远',
  'focus-zoom': '聚焦缩放',
  orbit: '环绕',
  'pan-slide': '横移',
  'dolly-zoom': '希区柯克变焦',
};

const MOOD_LABELS: Record<PacingMood, string> = {
  'crisp-explainer': '干脆讲解',
  hypercut: '高能快切',
  'cinematic-breath': '电影呼吸',
  'playful-spring': '轻快微弹',
};

function matchesOption(current: ShotDesign, candidate: ShotDesign): boolean {
  if (candidate.fxComponent) {
    return current.fxComponent === candidate.fxComponent && current.cameraMove === candidate.cameraMove;
  }
  if (candidate.patternId) {
    return current.patternId === candidate.patternId && current.cameraMove === candidate.cameraMove;
  }
  return current.subject === candidate.subject && current.cameraMove === candidate.cameraMove;
}

function BrainstormWireframeSvg({ design, ratio }: { design: ShotDesign; ratio: '16:9' | '9:16' | '3:4' }) {
  const vertical = ratio === '9:16' || ratio === '3:4';
  const vw = ratio === '9:16' ? 180 : ratio === '3:4' ? 240 : 320;
  const vh = ratio === '16:9' ? 180 : 320;
  const subject: ShotSubject = design.subject ?? 'hero-callout';
  const camera: CameraMove = design.cameraMove ?? 'static';
  const mood: PacingMood = design.pacingMood ?? 'crisp-explainer';
  const blocks =
    design.layoutBlocks && design.layoutBlocks.length > 0 ? design.layoutBlocks : fallbackBlocksFor(subject, vertical);

  return (
    <svg
      className="sd-bs-svg sd-stage-svg playing"
      viewBox={`0 0 ${vw} ${vh}`}
      role="img"
      aria-label={`方案骨架预览（${design.patternId ?? design.fxComponent ?? subject} · ${camera}）`}
      style={
        {
          '--sd-dur': mood === 'hypercut' ? '2.1s' : mood === 'cinematic-breath' ? '4.2s' : '3.0s',
        } as React.CSSProperties
      }
    >
      <rect width={vw} height={vh} rx="6" fill="var(--well)" />
      <g className={`sd-cam-group sd-cam-${camera}`}>
        {blocks.map((b, idx) => {
          const spec = ROLE_SPEC_MAP[b.role];
          const bx = Math.round(b.x * vw);
          const by = Math.round(b.y * vh);
          const bw = Math.max(14, Math.round(b.w * vw));
          const bh = Math.max(12, Math.round(b.h * vh));
          return (
            <g key={b.id} className="sd-wire-blk" style={{ animationDelay: `${idx * 65}ms` }}>
              <rect
                x={bx}
                y={by}
                width={bw}
                height={bh}
                rx="5"
                fill={spec.fill}
                stroke={spec.stroke}
                strokeWidth="1.6"
              />
              {bw >= 34 && (
                <text
                  x={bx + bw / 2}
                  y={by + bh / 2 + 3}
                  textAnchor="middle"
                  fill="var(--text)"
                  fontSize="9"
                  fontWeight="600"
                >
                  {b.label || spec.zh}
                </text>
              )}
            </g>
          );
        })}
        {design.focusStart && (
          <rect
            x={Math.round(design.focusStart.x * vw)}
            y={Math.round(design.focusStart.y * vh)}
            width={Math.round(design.focusStart.w * vw)}
            height={Math.round(design.focusStart.h * vh)}
            rx="4"
            fill="none"
            stroke="#22c55e"
            strokeWidth="1.4"
            strokeDasharray="4 3"
          />
        )}
        {design.focusEnd && (
          <rect
            x={Math.round(design.focusEnd.x * vw)}
            y={Math.round(design.focusEnd.y * vh)}
            width={Math.round(design.focusEnd.w * vw)}
            height={Math.round(design.focusEnd.h * vh)}
            rx="4"
            fill="none"
            stroke="#eab308"
            strokeWidth="1.6"
            strokeDasharray="4 3"
          />
        )}
      </g>
      <rect x="0" y={Math.round(vh * 0.86)} width={vw} height={Math.round(vh * 0.14)} fill="rgba(0,0,0,0.22)" />
    </svg>
  );
}

/**
 * Single-Scene "3-Pick-1" Visual Brainstorm Comparison Panel:
 * Displays 3 maximally distinct visual directions side-by-side with live animated SVG wireframes.
 */
export function BrainstormCompare({ sceneId, currentDesign, options, ratio, loading, onAdopt }: Props) {
  if (loading && options.length === 0) {
    return (
      <section className="sd-brainstorm-pane" aria-label="3 选 1 脑洞提案">
        <p className="sd-empty">正在为镜头 {sceneId} 生成 3 套差异化视觉脑洞提案…</p>
      </section>
    );
  }

  return (
    <section className="sd-brainstorm-pane" aria-label="3 选 1 脑洞提案">
      <div className="sd-section-head">
        <h4>3 选 1 视觉脑洞提案 · Side-by-Side Brainstorm</h4>
        <span className="sd-muted">0-Token 确定性生成 3 套差异化镜头策略，一键采用并可继续微调</span>
      </div>

      {options.length === 0 ? (
        <p className="sd-empty">暂未获取到脑洞提案，请稍后重试。</p>
      ) : (
        <div className="sd-bs-grid">
          {options.map((opt) => {
            const isAdopted = matchesOption(currentDesign, opt.design);
            const camera = opt.design.cameraMove ?? 'static';
            const mood = opt.design.pacingMood ?? 'crisp-explainer';
            const strategyTag = opt.design.fxComponent
              ? `FX · ${opt.design.fxComponent}`
              : opt.design.patternId
                ? `招式 · ${opt.design.patternId}`
                : (opt.design.subject ?? 'custom');
            return (
              <article
                key={opt.index}
                className={`sd-bs-card${isAdopted ? ' active' : ''}`}
                data-brainstorm-option={opt.index}
              >
                <div className="sd-bs-card-head">
                  <div className="sd-bs-card-top">
                    <span className="sd-bs-idx">
                      提案 {opt.index} / Option {opt.index}
                    </span>
                    <span className={`sd-tag${opt.design.fxComponent ? ' fx' : ' accent'}`}>{strategyTag}</span>
                  </div>
                  <h5 className="sd-bs-title">{opt.label.zh}</h5>
                  <span className="sd-bs-angle">
                    {opt.angle.zh} · {opt.angle.en}
                  </span>
                </div>

                <div className="sd-bs-stage">
                  <BrainstormWireframeSvg design={opt.design} ratio={ratio} />
                </div>

                <p className="sd-bs-rationale">{opt.rationale.zh}</p>
                <p className="sd-bs-rationale-en">{opt.rationale.en}</p>

                <div className="sd-summary-pills">
                  <span className="sd-tag">运镜：{CAMERA_LABELS[camera] ?? camera}</span>
                  <span className="sd-tag">节奏：{MOOD_LABELS[mood] ?? mood}</span>
                  {opt.design.focusStart && opt.design.focusEnd && <span className="sd-tag accent">含聚焦轨迹</span>}
                </div>

                <button
                  type="button"
                  className={`sd-bs-adopt${isAdopted ? '' : ' primary'}`}
                  onClick={() => onAdopt(opt)}
                >
                  {isAdopted ? '✓ 已采用此方案' : '采用此方案'}
                </button>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
