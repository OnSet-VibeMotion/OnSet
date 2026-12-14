import type { LayoutBlockRole } from '../../types';
import { BLOCK_ROLE_SPECS, BLOCKOUT_PRESETS, MAX_LAYOUT_BLOCKS, SKETCH_COLORS } from './blockout-helpers';

interface Props {
  disabled?: boolean;
  blockCount: number;
  ratio: '16:9' | '9:16';
  snapGrid: boolean;
  focusEnabled: boolean;
  brushMode: boolean;
  brushColor: string;
  strokeCount: number;
  hasSavedSketch: boolean;
  onApplyPreset: (presetId: (typeof BLOCKOUT_PRESETS)[number]['id']) => void;
  onRatioChange: (ratio: '16:9' | '9:16') => void;
  onToggleSnap: () => void;
  onAddBlock: (role: LayoutBlockRole) => void;
  onToggleFocus: () => void;
  onResetFocus: () => void;
  onToggleBrush: () => void;
  onPickColor: (color: string) => void;
  onUndoStroke: () => void;
  onClearSketch: () => void;
}

/** Top toolbar for BlockoutCanvas: presets, aspect ratio, grid snap, add blocks, focus boxes & sketch brush. */
export function BlockoutToolbar({
  disabled = false,
  blockCount,
  ratio,
  snapGrid,
  focusEnabled,
  brushMode,
  brushColor,
  strokeCount,
  hasSavedSketch,
  onApplyPreset,
  onRatioChange,
  onToggleSnap,
  onAddBlock,
  onToggleFocus,
  onResetFocus,
  onToggleBrush,
  onPickColor,
  onUndoStroke,
  onClearSketch,
}: Props) {
  return (
    <div className="sd-bo-toolbar">
      <div className="sd-bo-row">
        <span className="sd-bo-label">一键构图预设</span>
        {BLOCKOUT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="sd-bo-btn"
            disabled={disabled}
            title={preset.en}
            onClick={() => onApplyPreset(preset.id)}
          >
            {preset.zh}
          </button>
        ))}
        <span className="sd-bo-label">画幅</span>
        <button
          type="button"
          className={`sd-bo-btn${ratio === '16:9' ? ' on' : ''}`}
          disabled={disabled}
          onClick={() => onRatioChange('16:9')}
        >
          16:9
        </button>
        <button
          type="button"
          className={`sd-bo-btn${ratio === '9:16' ? ' on' : ''}`}
          disabled={disabled}
          onClick={() => onRatioChange('9:16')}
        >
          9:16
        </button>
        <button
          type="button"
          className={`sd-bo-btn${snapGrid ? ' on' : ''}`}
          disabled={disabled}
          aria-pressed={snapGrid}
          onClick={onToggleSnap}
        >
          吸附网格
        </button>
      </div>

      <div className="sd-bo-row">
        <span className="sd-bo-label">
          添加块 ({blockCount}/{MAX_LAYOUT_BLOCKS})
        </span>
        {BLOCK_ROLE_SPECS.map((spec) => (
          <button
            key={spec.role}
            type="button"
            className="sd-bo-btn"
            disabled={disabled || blockCount >= MAX_LAYOUT_BLOCKS}
            title={`Add ${spec.en} block`}
            onClick={() => onAddBlock(spec.role)}
          >
            + {spec.zh}
          </button>
        ))}
      </div>

      <div className="sd-bo-row">
        <button
          type="button"
          className={`sd-bo-btn${focusEnabled ? ' on' : ''}`}
          disabled={disabled}
          aria-pressed={focusEnabled}
          onClick={onToggleFocus}
        >
          {focusEnabled ? '✓ 开场→落幅聚焦框' : '启用开场→落幅聚焦框'}
        </button>
        {focusEnabled && (
          <button type="button" className="sd-bo-btn" disabled={disabled} onClick={onResetFocus}>
            重置聚焦框
          </button>
        )}
        <button
          type="button"
          className={`sd-bo-btn${brushMode ? ' on' : ''}`}
          disabled={disabled}
          aria-pressed={brushMode}
          onClick={onToggleBrush}
        >
          {brushMode ? '✎ 手绘草图笔（开启）' : '✎ 手绘草图笔'}
        </button>
        {SKETCH_COLORS.map((c) => (
          <button
            key={c.id}
            type="button"
            className={`sd-bo-swatch${brushColor === c.color ? ' on' : ''}`}
            disabled={disabled}
            style={{ background: c.color }}
            aria-label={`画笔颜色：${c.zh} (${c.en})`}
            title={`${c.zh} / ${c.en}`}
            onClick={() => onPickColor(c.color)}
          />
        ))}
        <button type="button" className="sd-bo-btn" disabled={disabled || strokeCount === 0} onClick={onUndoStroke}>
          撤销笔迹
        </button>
        <button
          type="button"
          className="sd-bo-btn danger"
          disabled={disabled || (strokeCount === 0 && !hasSavedSketch)}
          onClick={onClearSketch}
        >
          清空草图
        </button>
      </div>
    </div>
  );
}
