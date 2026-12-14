import { useEffect, useRef, useState } from 'react';
import type { StoryboardScene } from '../../types';
import { BlockoutCanvas } from './BlockoutCanvas';
import { BrainstormCompare } from './BrainstormCompare';
import { ShotBuildingBlocks } from './ShotBuildingBlocks';
import { ShotPatternPicker } from './ShotPatternPicker';
import { ShotWireframeStage } from './ShotWireframePreview';
import { useShotDesigner } from './useShotDesigner';
import './shot-designer.css';
import './shot-blockout.css';

export type DesignerViewTab = 'blocks' | 'blockout' | 'brainstorm';
export type PreviewStageMode = 'wireframe' | 'render';

interface Props {
  scene: StoryboardScene;
  sceneNo: string;
  busy: string;
  initialTab?: DesignerViewTab;
  initialPreviewMode?: PreviewStageMode;
  onSaved: () => void;
  onRenderWithDesign: (text: string) => void;
  onClose: () => void;
}

/**
 * Visual Shot Designer Drawer / Modal (Phase 1 + Phase 2):
 *   1) 「积木与范式」: Visual Pattern & Showcase FX Picker + 4-Step Building Blocks
 *   2) 「空间草图画布 (Blockout)」: Interactive layout blocks, Start->End focus boxes, freehand sketch pen
 *   3) 「3 选 1 脑洞提案」: Side-by-side comparison of 3 maximally distinct visual directions
 *   4) Right Preview Pane: 0-Token live wireframe <-> isolated `--preview` half-res fast render
 */
export function ShotDesignerDialog({
  scene,
  sceneNo,
  busy,
  initialTab = 'blocks',
  initialPreviewMode = 'wireframe',
  onSaved,
  onRenderWithDesign,
  onClose,
}: Props) {
  const [activeTab, setActiveTab] = useState<DesignerViewTab>(initialTab);
  const [previewMode, setPreviewMode] = useState<PreviewStageMode>(initialPreviewMode);
  const dialogRef = useRef<HTMLElement | null>(null);

  const sd = useShotDesigner(scene, sceneNo, onSaved, onRenderWithDesign, onClose);
  const locked = sd.saving || sd.previewRendering;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => {
      if (opener && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !locked) {
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = [
          ...dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ];
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey && (active === first || !dialogRef.current.contains(active))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (active === last || !dialogRef.current.contains(active))) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, locked]);

  const hasSaved = Boolean(scene.shot_design || sd.recommend?.current);
  const hasSketch = Boolean((sd.existingSketchUrl && !sd.sketchCleared) || sd.strokes.length > 0);
  const brainstormList = sd.recommend?.brainstorm ?? [];

  const previewStage = (
    <ShotWireframeStage
      design={sd.draft}
      ratio={sd.ratio}
      onRatioChange={sd.setRatio}
      narration={scene.text || sd.recommend?.narration}
      hasSketch={hasSketch}
      previewMode={previewMode}
      onPreviewModeChange={setPreviewMode}
      hasHtml={sd.hasHtml}
      previewVideo={sd.previewVideo}
      previewRendering={sd.previewRendering}
      previewError={sd.previewError}
      onRunPreviewRender={() => void sd.handlePreviewRender()}
    />
  );

  return (
    <div
      className="modal-backdrop sd-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && !locked && onClose()}
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="sd-dialog"
        id="shot-designer-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`设计镜头 ${sceneNo}（${scene.id}）`}
      >
        <header className="sd-head">
          <div className="sd-head-title">
            <h2>
              可视化镜头设计 · 镜头 {sceneNo} <span className="sd-scene-id">{scene.id}</span>
            </h2>
            <p className="sd-head-sub">
              {scene.summary || scene.text || '看图选招 + 空间草图画布 + 3 选 1 脑洞提案 + 半清快渲试看'}
            </p>
          </div>
          <button
            type="button"
            className="ghost icon sd-close"
            disabled={locked}
            onClick={onClose}
            aria-label="关闭镜头设计器"
          >
            ×
          </button>
        </header>

        <nav className="sd-mode-tabs" role="tablist" aria-label="镜头设计视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'blocks'}
            className={`sd-mode-tab${activeTab === 'blocks' ? ' on' : ''}`}
            onClick={() => setActiveTab('blocks')}
          >
            积木与范式
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'blockout'}
            className={`sd-mode-tab${activeTab === 'blockout' ? ' on' : ''}`}
            onClick={() => setActiveTab('blockout')}
          >
            空间草图画布 (Blockout)
            {(hasSketch || sd.draft.focusStart || sd.draft.focusEnd) && <span className="sd-mode-tab-badge">●</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'brainstorm'}
            className={`sd-mode-tab${activeTab === 'brainstorm' ? ' on' : ''}`}
            onClick={() => setActiveTab('brainstorm')}
          >
            3 选 1 脑洞提案
            {brainstormList.length > 0 && <span className="sd-mode-tab-badge">({brainstormList.length})</span>}
          </button>
        </nav>

        {sd.error && (
          <p className="sd-error" role="alert">
            {sd.error}
          </p>
        )}

        <div className={`sd-workspace mode-${activeTab}`}>
          {activeTab === 'blocks' && (
            <>
              <ShotPatternPicker
                sceneId={scene.id}
                design={sd.draft}
                catalog={sd.catalog}
                recommendations={sd.recommend?.recommendations ?? []}
                brainstorm={brainstormList}
                loading={sd.loading}
                onApply={sd.applyPatch}
              />
              <ShotBuildingBlocks
                design={sd.draft}
                enums={sd.catalog?.enums ?? null}
                assets={sd.assets}
                onChange={sd.applyPatch}
              />
              {previewStage}
            </>
          )}

          {activeTab === 'blockout' && (
            <>
              <BlockoutCanvas
                design={sd.draft}
                ratio={sd.ratio}
                onRatioChange={sd.setRatio}
                existingSketchUrl={sd.existingSketchUrl}
                sketchCleared={sd.sketchCleared}
                strokes={sd.strokes}
                sketchImgRef={sd.sketchImgRef}
                onChangeDesign={(patch) => sd.applyPatch(patch)}
                onStrokesChange={sd.handleStrokesChange}
                onClearSketch={sd.handleClearSketch}
              />
              {previewStage}
            </>
          )}

          {activeTab === 'brainstorm' && (
            <BrainstormCompare
              sceneId={scene.id}
              currentDesign={sd.draft}
              options={brainstormList}
              ratio={sd.ratio}
              loading={sd.loading}
              onAdopt={sd.handleAdoptBrainstorm}
            />
          )}
        </div>

        <footer className="sd-foot">
          <div className="sd-foot-left">
            {hasSaved && (
              <button type="button" className="ghost" disabled={locked} onClick={() => void sd.handleClear()}>
                恢复 AI 自动
              </button>
            )}
          </div>
          <div className="sd-foot-right">
            <button type="button" disabled={locked} onClick={onClose}>
              取消
            </button>
            <button type="button" disabled={locked} onClick={() => void sd.handleSave()}>
              {sd.saving ? '保存中…' : '保存镜头设计'}
            </button>
            <button
              type="button"
              className="primary"
              disabled={locked || Boolean(busy)}
              title={busy ? 'AI 正在工作，等当前轮次结束' : '保存并让导演按新设计重渲本镜头'}
              onClick={() => void sd.handleSaveAndRender()}
            >
              保存并按此重渲本镜
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
