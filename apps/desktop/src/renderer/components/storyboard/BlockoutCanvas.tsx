import { useEffect, useRef, useState } from 'react';
import type { LayoutBlockRole, NormalizedBox, ShotDesign, ShotLayoutBlock } from '../../types';
import { BlockoutFocusOverlay } from './BlockoutFocusOverlay';
import { BlockoutToolbar } from './BlockoutToolbar';
import {
  BLOCKOUT_PRESETS,
  clampBoxMove,
  clampBoxResize,
  DEFAULT_FOCUS_END,
  DEFAULT_FOCUS_START,
  drawStrokesOnContext,
  fmtBoxPct,
  MAX_LAYOUT_BLOCKS,
  makeNextBlock,
  ROLE_SPEC_MAP,
  SKETCH_COLORS,
  type SketchStroke,
} from './blockout-helpers';
import { fallbackBlocksFor } from './ShotWireframePreview';

interface Props {
  design: ShotDesign;
  ratio: '16:9' | '9:16' | '3:4';
  disabled?: boolean;
  onRatioChange: (ratio: '16:9' | '9:16' | '3:4') => void;
  existingSketchUrl: string | null;
  sketchCleared: boolean;
  strokes: SketchStroke[];
  onChangeDesign: (patch: Partial<ShotDesign>) => void;
  onStrokesChange: (next: SketchStroke[]) => void;
  onClearSketch: () => void;
}

type DragTarget =
  | { kind: 'block'; id: string; mode: 'move' | 'resize'; startX: number; startY: number; origin: NormalizedBox }
  | { kind: 'focusStart' | 'focusEnd'; mode: 'move' | 'resize'; startX: number; startY: number; origin: NormalizedBox };

/**
 * Interactive Spatial Blockout & Freehand Sketch Canvas:
 * - 16:9 / 9:16 canvas with rule-of-thirds guides & optional snap-to-grid
 * - Add / Drag / Resize / Rename / Delete layout blocks + 4 one-click presets
 * - Toggleable green Start -> gold End camera focus boxes with live directional arrow
 * - Freehand highlight sketch pen (amber/red/cyan + Undo + Clear) over existing sketch
 */
export function BlockoutCanvas({
  design,
  ratio,
  disabled = false,
  onRatioChange,
  existingSketchUrl,
  sketchCleared,
  strokes,
  onChangeDesign,
  onStrokesChange,
  onClearSketch,
}: Props) {
  const vertical = ratio === '9:16' || ratio === '3:4';
  const blocks: ShotLayoutBlock[] =
    design.layoutBlocks && design.layoutBlocks.length > 0
      ? design.layoutBlocks
      : fallbackBlocksFor(design.subject ?? 'hero-callout', vertical);

  const [selectedId, setSelectedId] = useState<string | null>(blocks[0]?.id ?? null);
  const [snapGrid, setSnapGrid] = useState(true);
  const [brushMode, setBrushMode] = useState(false);
  const [brushColor, setBrushColor] = useState<string>(SKETCH_COLORS[0].color);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const drawingRef = useRef<boolean>(false);

  const focusEnabled = Boolean(design.focusStart || design.focusEnd);
  const focusStart = design.focusStart ?? DEFAULT_FOCUS_START;
  const focusEnd = design.focusEnd ?? DEFAULT_FOCUS_END;
  const selectedBlock = blocks.find((b) => b.id === selectedId) ?? null;
  const showSavedSketch = Boolean(existingSketchUrl && !sketchCleared);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext?.('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawStrokesOnContext(ctx, canvas.width, canvas.height, strokes);
  }, [strokes, ratio]);

  const commitBlocks = (next: ShotLayoutBlock[]) => onChangeDesign({ layoutBlocks: next });

  const applyPreset = (presetId: (typeof BLOCKOUT_PRESETS)[number]['id']) => {
    const preset = BLOCKOUT_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const next = preset.build(vertical);
    commitBlocks(next);
    setSelectedId(next[0]?.id ?? null);
  };

  const addBlock = (role: LayoutBlockRole) => {
    if (blocks.length >= MAX_LAYOUT_BLOCKS) return;
    const created = makeNextBlock(role, blocks);
    commitBlocks([...blocks, created]);
    setSelectedId(created.id);
    setBrushMode(false);
  };

  const deleteSelectedBlock = () => {
    if (disabled || !selectedBlock || blocks.length <= 1) return;
    const next = blocks.filter((b) => b.id !== selectedBlock.id);
    commitBlocks(next);
    setSelectedId(next[0]?.id ?? null);
  };

  const updateSelectedLabel = (label: string) => {
    if (disabled || !selectedBlock) return;
    commitBlocks(blocks.map((b) => (b.id === selectedBlock.id ? { ...b, label: label || undefined } : b)));
  };

  const toggleFocusBoxes = () => {
    if (disabled) return;
    if (focusEnabled) {
      onChangeDesign({ focusStart: undefined, focusEnd: undefined });
    } else {
      onChangeDesign({ focusStart: { ...DEFAULT_FOCUS_START }, focusEnd: { ...DEFAULT_FOCUS_END } });
    }
  };

  const beginDrag = (e: React.PointerEvent, target: DragTarget) => {
    if (disabled || brushMode) return;
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = target;
    if (target.kind === 'block') setSelectedId(target.id);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const handleStagePointerMove = (e: React.PointerEvent) => {
    if (disabled) return;
    const drag = dragRef.current;
    const stage = stageRef.current;
    if (!drag || !stage) return;
    const rect = stage.getBoundingClientRect();
    const width = rect.width || (vertical ? 280 : 640);
    const height = rect.height || (vertical ? 498 : 360);
    const dx = (e.clientX - drag.startX) / width;
    const dy = (e.clientY - drag.startY) / height;
    const nextBox =
      drag.mode === 'move'
        ? clampBoxMove(drag.origin, dx, dy, snapGrid)
        : clampBoxResize(drag.origin, dx, dy, snapGrid);

    if (drag.kind === 'block') {
      commitBlocks(blocks.map((b) => (b.id === drag.id ? { ...b, ...nextBox } : b)));
    } else if (drag.kind === 'focusStart') {
      onChangeDesign({ focusStart: nextBox, focusEnd });
    } else {
      onChangeDesign({ focusStart, focusEnd: nextBox });
    }
  };

  const normCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const w = rect.width || (vertical ? 280 : 640);
    const h = rect.height || (vertical ? 498 : 360);
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / w)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / h)),
    };
  };

  const handleBrushDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || !brushMode) return;
    e.preventDefault();
    drawingRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    onStrokesChange([...strokes, { color: brushColor, width: 4, points: [normCanvasPoint(e)] }]);
  };

  const handleBrushMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || !brushMode || !drawingRef.current || strokes.length === 0) return;
    const last = strokes[strokes.length - 1]!;
    onStrokesChange([...strokes.slice(0, -1), { ...last, points: [...last.points, normCanvasPoint(e)] }]);
  };

  const canvasW = ratio === '9:16' ? 360 : ratio === '3:4' ? 480 : 640;
  const canvasH = ratio === '16:9' ? 360 : 640;

  return (
    <section className="sd-blockout-pane" aria-label="空间草图画布">
      <BlockoutToolbar
        disabled={disabled}
        blockCount={blocks.length}
        ratio={ratio}
        snapGrid={snapGrid}
        focusEnabled={focusEnabled}
        brushMode={brushMode}
        brushColor={brushColor}
        strokeCount={strokes.length}
        hasSavedSketch={showSavedSketch}
        onApplyPreset={applyPreset}
        onRatioChange={onRatioChange}
        onToggleSnap={() => setSnapGrid((v) => !v)}
        onAddBlock={addBlock}
        onToggleFocus={toggleFocusBoxes}
        onResetFocus={() =>
          onChangeDesign({ focusStart: { ...DEFAULT_FOCUS_START }, focusEnd: { ...DEFAULT_FOCUS_END } })
        }
        onToggleBrush={() => setBrushMode((v) => !v)}
        onPickColor={(color) => {
          setBrushColor(color);
          setBrushMode(true);
        }}
        onUndoStroke={() => strokes.length > 0 && onStrokesChange(strokes.slice(0, -1))}
        onClearSketch={onClearSketch}
      />

      <div className="sd-bo-stage-shell">
        <div
          ref={stageRef}
          className={`sd-bo-stage${ratio === '9:16' ? ' vertical' : ratio === '3:4' ? ' portrait-3x4' : ''}`}
          data-testid="blockout-stage"
          onPointerMove={handleStagePointerMove}
          onPointerUp={() => {
            dragRef.current = null;
          }}
          onPointerCancel={() => {
            dragRef.current = null;
          }}
        >
          <svg className="sd-bo-guides" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <line
              x1="33.33"
              y1="0"
              x2="33.33"
              y2="100"
              stroke="rgba(128,140,160,0.22)"
              strokeDasharray="2 2"
              strokeWidth="0.4"
            />
            <line
              x1="66.67"
              y1="0"
              x2="66.67"
              y2="100"
              stroke="rgba(128,140,160,0.22)"
              strokeDasharray="2 2"
              strokeWidth="0.4"
            />
            <line
              x1="0"
              y1="33.33"
              x2="100"
              y2="33.33"
              stroke="rgba(128,140,160,0.22)"
              strokeDasharray="2 2"
              strokeWidth="0.4"
            />
            <line
              x1="0"
              y1="66.67"
              x2="100"
              y2="66.67"
              stroke="rgba(128,140,160,0.22)"
              strokeDasharray="2 2"
              strokeWidth="0.4"
            />
            <rect x="0" y="86" width="100" height="14" fill="rgba(0,0,0,0.16)" />
          </svg>

          {showSavedSketch && <img className="sd-bo-sketch-img" src={existingSketchUrl!} alt="已保存的镜头手绘草图" />}

          {blocks.map((block) => {
            const spec = ROLE_SPEC_MAP[block.role];
            const isSelected = block.id === selectedId;
            return (
              <div
                key={block.id}
                className={`sd-bo-block${isSelected ? ' selected' : ''}`}
                data-block-id={block.id}
                style={{
                  left: `${block.x * 100}%`,
                  top: `${block.y * 100}%`,
                  width: `${block.w * 100}%`,
                  height: `${block.h * 100}%`,
                  background: spec.fill,
                  borderColor: spec.stroke,
                }}
                onPointerDown={(e) =>
                  beginDrag(e, {
                    kind: 'block',
                    id: block.id,
                    mode: 'move',
                    startX: e.clientX,
                    startY: e.clientY,
                    origin: { x: block.x, y: block.y, w: block.w, h: block.h },
                  })
                }
              >
                <span className="sd-bo-block-tag" style={{ color: spec.stroke }}>
                  {spec.tag}
                </span>
                <span className="sd-bo-block-title">{block.label || spec.zh}</span>
                <div
                  className="sd-bo-resize"
                  aria-label={`调整 ${block.label || block.id} 尺寸`}
                  onPointerDown={(e) =>
                    beginDrag(e, {
                      kind: 'block',
                      id: block.id,
                      mode: 'resize',
                      startX: e.clientX,
                      startY: e.clientY,
                      origin: { x: block.x, y: block.y, w: block.w, h: block.h },
                    })
                  }
                />
              </div>
            );
          })}

          {focusEnabled && (
            <BlockoutFocusOverlay
              focusStart={focusStart}
              focusEnd={focusEnd}
              onStartMove={(e, kind, origin) =>
                beginDrag(e, { kind, mode: 'move', startX: e.clientX, startY: e.clientY, origin })
              }
              onStartResize={(e, kind, origin) =>
                beginDrag(e, { kind, mode: 'resize', startX: e.clientX, startY: e.clientY, origin })
              }
            />
          )}

          <canvas
            ref={canvasRef}
            width={canvasW}
            height={canvasH}
            data-testid="sketch-canvas"
            className={`sd-bo-sketch-canvas${brushMode ? ' drawing' : ''}`}
            onPointerDown={handleBrushDown}
            onPointerMove={handleBrushMove}
            onPointerUp={() => {
              drawingRef.current = false;
            }}
            onPointerCancel={() => {
              drawingRef.current = false;
            }}
          />
        </div>
      </div>

      <div className="sd-bo-inspector">
        <div className="sd-bo-inspector-left">
          {selectedBlock ? (
            <>
              <span className="sd-tag accent">{ROLE_SPEC_MAP[selectedBlock.role].zh}</span>
              <input
                type="text"
                className="sd-bo-label-input"
                aria-label="当前块短标签"
                placeholder="输入块短标签…"
                maxLength={80}
                disabled={disabled}
                value={selectedBlock.label ?? ''}
                onChange={(e) => updateSelectedLabel(e.target.value)}
              />
              <span className="sd-muted">{fmtBoxPct(selectedBlock)}</span>
              <button
                type="button"
                className="sd-bo-btn danger"
                disabled={disabled || blocks.length <= 1}
                title={blocks.length <= 1 ? '画布至少保留 1 个布局块' : '删除选中的布局块'}
                onClick={deleteSelectedBlock}
              >
                删除块
              </button>
            </>
          ) : (
            <span className="sd-muted">点击画布中的色块可编辑标签或拖动调整位置</span>
          )}
        </div>
        <span className="sd-muted">
          {strokes.length > 0
            ? `已绘制 ${strokes.length} 笔（保存时自动生成草图 PNG）`
            : sketchCleared
              ? '已清空草图（保存时移除）'
              : showSavedSketch
                ? '已加载历史手绘草图'
                : '可开启手绘草图笔圈画焦点或箭头'}
        </span>
      </div>
    </section>
  );
}
