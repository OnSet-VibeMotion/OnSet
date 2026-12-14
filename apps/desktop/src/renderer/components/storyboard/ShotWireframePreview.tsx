import { useState } from 'react';
import type {
  CameraMove,
  PacingMood,
  ShotAspectRatio,
  ShotDesign,
  ShotLayoutBlock,
  ShotPreviewVideoInfo,
  ShotSubject,
} from '../../types';
import { ROLE_SPEC_MAP } from './blockout-helpers';
import { ShotRenderPreviewBox } from './ShotRenderPreviewBox';
import './shot-preview.css';

const MOOD_TIMING: Record<
  PacingMood,
  { duration: string; easing: string; staggerMs: number; holdMs: number; label: string }
> = {
  'crisp-explainer': { duration: '3.2s', easing: 'snappyOut', staggerMs: 55, holdMs: 900, label: '干脆讲解' },
  hypercut: { duration: '2.0s', easing: 'drawerOut', staggerMs: 35, holdMs: 700, label: '高能快切' },
  'cinematic-breath': { duration: '4.6s', easing: 'smoothInOut', staggerMs: 85, holdMs: 1400, label: '电影呼吸感' },
  'playful-spring': { duration: '2.8s', easing: 'spring(0.45,0.22)', staggerMs: 65, holdMs: 950, label: '轻快微弹' },
};

export function fallbackBlocksFor(subject: ShotSubject, vertical: boolean): ShotLayoutBlock[] {
  switch (subject) {
    case 'split-compare':
      return vertical
        ? [
            { id: 't', role: 'title', x: 0.1, y: 0.08, w: 0.8, h: 0.1, label: '对比标题' },
            { id: 'a', role: 'hero', x: 0.1, y: 0.22, w: 0.8, h: 0.28, label: '之前 / A' },
            { id: 'b', role: 'callout', x: 0.1, y: 0.54, w: 0.8, h: 0.28, label: '之后 / B' },
          ]
        : [
            { id: 't', role: 'title', x: 0.12, y: 0.08, w: 0.76, h: 0.12, label: '对比标题' },
            { id: 'a', role: 'hero', x: 0.08, y: 0.26, w: 0.39, h: 0.56, label: '之前 / A' },
            { id: 'vs', role: 'arrow', x: 0.48, y: 0.48, w: 0.04, h: 0.12, label: 'VS' },
            { id: 'b', role: 'callout', x: 0.53, y: 0.26, w: 0.39, h: 0.56, label: '之后 / B' },
          ];
    case 'process-flow':
      return vertical
        ? [
            { id: 't', role: 'title', x: 0.1, y: 0.08, w: 0.8, h: 0.09, label: '流程节点' },
            { id: 's1', role: 'hero', x: 0.14, y: 0.22, w: 0.72, h: 0.16, label: '步骤 1' },
            { id: 's2', role: 'hero', x: 0.14, y: 0.43, w: 0.72, h: 0.16, label: '步骤 2' },
            { id: 's3', role: 'callout', x: 0.14, y: 0.64, w: 0.72, h: 0.16, label: '结果' },
          ]
        : [
            { id: 't', role: 'title', x: 0.1, y: 0.08, w: 0.8, h: 0.11, label: '核心流程' },
            { id: 's1', role: 'hero', x: 0.08, y: 0.3, w: 0.24, h: 0.46, label: '输入' },
            { id: 'a1', role: 'arrow', x: 0.33, y: 0.48, w: 0.05, h: 0.1, label: '→' },
            { id: 's2', role: 'hero', x: 0.39, y: 0.3, w: 0.24, h: 0.46, label: '处理' },
            { id: 'a2', role: 'arrow', x: 0.64, y: 0.48, w: 0.05, h: 0.1, label: '→' },
            { id: 's3', role: 'callout', x: 0.7, y: 0.3, w: 0.22, h: 0.46, label: '结果' },
          ];
    case 'data-chart':
      return vertical
        ? [
            { id: 't', role: 'title', x: 0.1, y: 0.08, w: 0.8, h: 0.1, label: '核心指标' },
            { id: 'c', role: 'chart', x: 0.09, y: 0.22, w: 0.82, h: 0.42, label: '图表区' },
            { id: 'k', role: 'callout', x: 0.12, y: 0.68, w: 0.76, h: 0.14, label: '结论' },
          ]
        : [
            { id: 't', role: 'title', x: 0.08, y: 0.08, w: 0.56, h: 0.12, label: '核心指标' },
            { id: 'c', role: 'chart', x: 0.08, y: 0.25, w: 0.58, h: 0.6, label: '数据图表' },
            { id: 'k', role: 'callout', x: 0.7, y: 0.25, w: 0.22, h: 0.26, label: 'KPI' },
            { id: 'b', role: 'bullets', x: 0.7, y: 0.55, w: 0.22, h: 0.3, label: '解读' },
          ];
    case 'ui-focus':
      return vertical
        ? [
            { id: 't', role: 'title', x: 0.1, y: 0.08, w: 0.8, h: 0.09, label: '功能亮点' },
            { id: 'h', role: 'hero', x: 0.08, y: 0.2, w: 0.84, h: 0.48, label: 'UI 聚焦区' },
            { id: 'c', role: 'callout', x: 0.14, y: 0.71, w: 0.72, h: 0.12, label: '局部放大' },
          ]
        : [
            { id: 'h', role: 'hero', x: 0.08, y: 0.14, w: 0.58, h: 0.72, label: '产品界面 / 终端' },
            { id: 't', role: 'title', x: 0.7, y: 0.18, w: 0.24, h: 0.16, label: '亮点' },
            { id: 'c', role: 'callout', x: 0.7, y: 0.4, w: 0.24, h: 0.24, label: '标注' },
          ];
    case 'scene-3d':
    case 'layered-25d':
      return [
        {
          id: 'h',
          role: 'hero',
          x: 0.12,
          y: 0.15,
          w: 0.76,
          h: 0.62,
          label: subject === 'scene-3d' ? '3D 立体舞台' : '2.5D 分层视差',
        },
        { id: 't', role: 'title', x: 0.18, y: 0.08, w: 0.64, h: 0.1, label: '标题' },
        { id: 'c', role: 'callout', x: 0.22, y: 0.74, w: 0.56, h: 0.1, label: '空间标注' },
      ];
    case 'typography-card':
      return [
        { id: 't', role: 'title', x: 0.12, y: 0.26, w: 0.76, h: 0.26, label: '核心大字金句' },
        { id: 'b', role: 'bullets', x: 0.18, y: 0.56, w: 0.64, h: 0.18, label: '副标题支撑' },
      ];
    default:
      return [
        { id: 'h', role: 'hero', x: 0.1, y: 0.16, w: 0.52, h: 0.68, label: '主视觉' },
        { id: 't', role: 'title', x: 0.66, y: 0.2, w: 0.26, h: 0.16, label: '标题' },
        { id: 'c', role: 'callout', x: 0.66, y: 0.42, w: 0.26, h: 0.3, label: '标注' },
      ];
  }
}

/** Animated 0-token mini wireframe thumbnail used inside every Pattern / FX card. */
export function MiniWireframeThumb({ subject, isFx }: { subject: ShotSubject; isFx?: boolean }) {
  const blocks = fallbackBlocksFor(subject, false);
  return (
    <svg className={`sd-mini-thumb${isFx ? ' fx' : ''}`} viewBox="0 0 120 68" aria-hidden="true">
      <rect width="120" height="68" rx="4" fill="var(--well)" />
      {blocks.map((b, i) => {
        const st = ROLE_SPEC_MAP[b.role];
        return (
          <rect
            key={b.id}
            className="sd-mini-blk"
            style={{ animationDelay: `${i * 120}ms` }}
            x={Math.round(b.x * 120)}
            y={Math.round(b.y * 68)}
            width={Math.max(6, Math.round(b.w * 120))}
            height={Math.max(5, Math.round(b.h * 68))}
            rx="2.5"
            fill={st.fill}
            stroke={st.stroke}
            strokeWidth="1.2"
          />
        );
      })}
      {isFx && <circle className="sd-mini-fx-dot" cx="106" cy="12" r="4" fill="var(--accent)" />}
    </svg>
  );
}

interface StageProps {
  design: ShotDesign;
  defaultRatio?: ShotAspectRatio;
  ratio?: '16:9' | '9:16';
  onRatioChange?: (next: '16:9' | '9:16') => void;
  narration?: string;
  hasSketch?: boolean;
  previewMode?: 'wireframe' | 'render';
  onPreviewModeChange?: (mode: 'wireframe' | 'render') => void;
  hasHtml?: boolean;
  previewVideo?: ShotPreviewVideoInfo | null;
  previewRendering?: boolean;
  previewError?: string;
  onRunPreviewRender?: () => void;
}

/**
 * Right-hand Preview Pane inside ShotDesignerDialog:
 * Segmented toggle between:
 *   1) 0-Token Animated Wireframe Preview (16:9 / 9:16 + Start->End Focus trajectory)
 *   2) Isolated Half-Res `--preview` Fast Render Video Player
 */
export function ShotWireframeStage({
  design,
  defaultRatio = '16:9',
  ratio: controlledRatio,
  onRatioChange,
  narration,
  hasSketch = false,
  previewMode: controlledMode,
  onPreviewModeChange,
  hasHtml = false,
  previewVideo = null,
  previewRendering = false,
  previewError = '',
  onRunPreviewRender,
}: StageProps) {
  const [localRatio, setLocalRatio] = useState<'16:9' | '9:16'>(
    defaultRatio === '9:16' || defaultRatio === '3:4' ? '9:16' : '16:9',
  );
  const [localMode, setLocalMode] = useState<'wireframe' | 'render'>('wireframe');
  const [playing, setPlaying] = useState(true);

  const ratio = controlledRatio ?? localRatio;
  const setRatio = onRatioChange ?? setLocalRatio;
  const mode = controlledMode ?? localMode;
  const setMode = onPreviewModeChange ?? setLocalMode;

  const vertical = ratio === '9:16';
  const vw = vertical ? 270 : 480;
  const vh = vertical ? 480 : 270;
  const subject: ShotSubject = design.subject ?? 'hero-callout';
  const cameraMove: CameraMove = design.cameraMove ?? 'static';
  const mood: PacingMood = design.pacingMood ?? 'crisp-explainer';
  const timing = MOOD_TIMING[mood];
  const density = design.textDensity ?? 'minimal';
  const blocks =
    design.layoutBlocks && design.layoutBlocks.length > 0 ? design.layoutBlocks : fallbackBlocksFor(subject, vertical);
  const visibleBlocks = density === 'none' ? blocks.filter((b) => b.role !== 'bullets' && b.role !== 'title') : blocks;
  const renderedBlocks = visibleBlocks.length > 0 ? visibleBlocks : blocks;

  return (
    <div className="sd-preview-pane">
      <div className="sd-preview-seg" role="tablist" aria-label="预览模式切换">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'wireframe'}
          className={`sd-preview-seg-btn${mode === 'wireframe' ? ' on' : ''}`}
          onClick={() => setMode('wireframe')}
        >
          0-Token 骨架预演
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'render'}
          className={`sd-preview-seg-btn${mode === 'render' ? ' on' : ''}`}
          onClick={() => setMode('render')}
        >
          半清实拍试渲 (--preview)
        </button>
      </div>

      {mode === 'wireframe' ? (
        <>
          <div className="sd-preview-head">
            <div>
              <h4>0-Token 动态骨架预览</h4>
              <span className="sd-preview-sub">
                {timing.label} · {timing.easing} · 交错 {timing.staggerMs}ms · 停留 &ge;{timing.holdMs}ms
              </span>
            </div>
            <div className="sd-preview-controls">
              <button
                type="button"
                className={`sd-pill-btn${ratio === '16:9' ? ' on' : ''}`}
                onClick={() => setRatio('16:9')}
              >
                16:9
              </button>
              <button
                type="button"
                className={`sd-pill-btn${ratio === '9:16' ? ' on' : ''}`}
                onClick={() => setRatio('9:16')}
              >
                9:16
              </button>
              <button type="button" className="sd-pill-btn" onClick={() => setPlaying((p) => !p)}>
                {playing ? '暂停' : '播放'}
              </button>
            </div>
          </div>

          <div className={`sd-stage-wrap${vertical ? ' vertical' : ''}`}>
            <svg
              className={`sd-stage-svg${playing ? ' playing' : ' paused'}`}
              viewBox={`0 0 ${vw} ${vh}`}
              role="img"
              aria-label={`镜头 ${design.sceneId} 动态骨架预览（${ratio}，${cameraMove}，${mood}）`}
              style={{ '--sd-dur': timing.duration } as React.CSSProperties}
            >
              <defs>
                <pattern id="sd-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                  <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(128,140,160,0.12)" strokeWidth="1" />
                </pattern>
                <marker id="sd-stage-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
                  <path d="M0,0 L7,3.5 L0,7 Z" fill="#eab308" />
                </marker>
              </defs>
              <rect width={vw} height={vh} fill="url(#sd-grid)" />
              <g className={`sd-cam-group sd-cam-${cameraMove}`}>
                {renderedBlocks.map((b, idx) => {
                  const st = ROLE_SPEC_MAP[b.role];
                  const bx = Math.round(b.x * vw);
                  const by = Math.round(b.y * vh);
                  const bw = Math.max(20, Math.round(b.w * vw));
                  const bh = Math.max(18, Math.round(b.h * vh));
                  return (
                    <g
                      key={b.id}
                      className={`sd-wire-blk sd-mood-${mood}`}
                      style={{ animationDelay: `${idx * timing.staggerMs}ms` }}
                    >
                      <rect
                        x={bx}
                        y={by}
                        width={bw}
                        height={bh}
                        rx="8"
                        fill={st.fill}
                        stroke={st.stroke}
                        strokeWidth="2"
                      />
                      <text x={bx + 8} y={by + 16} fill={st.stroke} fontSize="9" fontFamily="var(--mono)">
                        {st.tag}
                      </text>
                      {bw >= 44 && (
                        <text
                          x={bx + bw / 2}
                          y={by + bh / 2 + 4}
                          textAnchor="middle"
                          fill="var(--text)"
                          fontSize="11"
                          fontWeight="600"
                        >
                          {b.label || b.id}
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
                    rx="6"
                    fill="none"
                    stroke="#22c55e"
                    strokeWidth="1.8"
                    strokeDasharray="6 4"
                  />
                )}
                {(cameraMove === 'focus-zoom' || design.focusEnd) && (
                  <rect
                    className="sd-focus-box"
                    x={Math.round((design.focusEnd?.x ?? 0.2) * vw)}
                    y={Math.round((design.focusEnd?.y ?? 0.22) * vh)}
                    width={Math.round((design.focusEnd?.w ?? 0.48) * vw)}
                    height={Math.round((design.focusEnd?.h ?? 0.48) * vh)}
                    rx="6"
                    fill="none"
                    stroke="#eab308"
                    strokeWidth="2"
                    strokeDasharray="6 4"
                  />
                )}
                {design.focusStart && design.focusEnd && (
                  <line
                    x1={Math.round((design.focusStart.x + design.focusStart.w / 2) * vw)}
                    y1={Math.round((design.focusStart.y + design.focusStart.h / 2) * vh)}
                    x2={Math.round((design.focusEnd.x + design.focusEnd.w / 2) * vw)}
                    y2={Math.round((design.focusEnd.y + design.focusEnd.h / 2) * vh)}
                    stroke="#eab308"
                    strokeWidth="2"
                    strokeDasharray="4 3"
                    markerEnd="url(#sd-stage-arrow)"
                  />
                )}
              </g>
              <rect x="0" y={Math.round(vh * 0.86)} width={vw} height={Math.round(vh * 0.14)} fill="rgba(0,0,0,0.22)" />
              <text x={vw / 2} y={Math.round(vh * 0.94)} textAnchor="middle" fill="var(--muted)" fontSize="10">
                字幕安全区（避让）
              </text>
            </svg>
          </div>
        </>
      ) : (
        <ShotRenderPreviewBox
          hasHtml={hasHtml}
          previewVideo={previewVideo}
          previewRendering={previewRendering}
          previewError={previewError}
          onRunPreviewRender={onRunPreviewRender}
        />
      )}

      <div className="sd-preview-summary">
        <div className="sd-summary-pills">
          {design.patternId && <span className="sd-tag accent">招式：{design.patternId}</span>}
          {design.fxComponent && <span className="sd-tag fx">特效：{design.fxComponent}</span>}
          <span className="sd-tag">主角：{subject}</span>
          <span className="sd-tag">运镜：{cameraMove}</span>
          <span className="sd-tag">字量：{density}</span>
          {design.focusStart && design.focusEnd && <span className="sd-tag accent">聚焦轨迹</span>}
          {hasSketch && <span className="sd-tag accent">含手绘草图</span>}
          {design.transitionIn && design.transitionIn !== 'auto' && (
            <span className="sd-tag">转场：{design.transitionIn}</span>
          )}
        </div>
        {narration && (
          <p className="sd-narration-note">
            「{narration.slice(0, 90)}
            {narration.length > 90 ? '…' : ''}」
          </p>
        )}
      </div>
    </div>
  );
}
