import { useState } from 'react';
import { Icon } from '../Icon';
import { clock } from '../preview/shared';
import { type AnnotationShape, type FrameAnnotationItem, normalizedBBoxToVideoPixels } from './frameAnnotationMath';

export interface FrameAnnotationPanelProps {
  active: boolean;
  shape: AnnotationShape;
  items: readonly FrameAnnotationItem[];
  selectedId: string | null;
  currentFrame: number;
  timeSec: number;
  mappedSceneId?: string;
  sending?: boolean;
  error?: string;
  feedback?: string;
  onShape: (shape: AnnotationShape) => void;
  onExit: () => void;
  onJump: (item: FrameAnnotationItem) => void;
  onUpdateNote: (id: string, note: string) => void;
  onRemove: (id: string) => void;
  onClearAll: () => void;
  onSendToAgent: () => void;
}

export function FrameAnnotationPanel(props: FrameAnnotationPanelProps) {
  const {
    active,
    shape,
    items,
    selectedId,
    currentFrame,
    timeSec,
    mappedSceneId,
    sending,
    error,
    feedback,
    onShape,
    onExit,
    onJump,
    onUpdateNote,
    onRemove,
    onClearAll,
    onSendToAgent,
  } = props;

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');

  if (!active && items.length === 0 && !feedback && !error) return null;

  const startEdit = (item: FrameAnnotationItem) => {
    setEditingId(item.id);
    setEditDraft(item.note);
  };

  const commitEdit = () => {
    if (!editingId) return;
    const clean = editDraft.trim();
    if (clean) onUpdateNote(editingId, clean);
    setEditingId(null);
    setEditDraft('');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft('');
  };

  return (
    <section className="frame-annot-panel" aria-label="画面标注审片面板">
      {active && (
        <div className="frame-annot-toolbar">
          <div className="frame-annot-shapes" role="group" aria-label="标注形状">
            <button
              type="button"
              className={`frame-annot-shape-btn${shape === 'box' ? ' on' : ''}`}
              aria-pressed={shape === 'box'}
              onClick={() => onShape('box')}
              title="矩形框选（Box）"
            >
              <Icon name="square" size={12} /> 矩形
            </button>
            <button
              type="button"
              className={`frame-annot-shape-btn${shape === 'circle' ? ' on' : ''}`}
              aria-pressed={shape === 'circle'}
              onClick={() => onShape('circle')}
              title="圆框圈选（Circle）"
            >
              <Icon name="circle" size={12} /> 圆框
            </button>
          </div>
          <span className="frame-annot-readout">
            帧 {currentFrame} · {clock(timeSec)}
            {mappedSceneId ? ` · ${mappedSceneId}` : ''}
          </span>
          <span className="frame-annot-hint">在画面上拖动框选，松手写批注</span>
          <button type="button" className="ghost frame-annot-exit" onClick={onExit}>
            退出标注
          </button>
        </div>
      )}

      {items.length > 0 && (
        <div className="frame-annot-queue">
          <div className="frame-annot-queue-head">
            <span className="frame-annot-queue-title">待发画面批注（{items.length}）</span>
            <div className="frame-annot-queue-actions">
              <button type="button" className="ghost" onClick={onClearAll}>
                清空
              </button>
              <button
                type="button"
                id="send-frame-annotations"
                className="primary"
                disabled={sending}
                onClick={onSendToAgent}
                title="把全部画面批注按精确帧号与区域坐标发给导演，触发局部返修"
              >
                <Icon name="send" size={11} /> {sending ? '发送中…' : '发送批注给导演'}
              </button>
            </div>
          </div>

          <ul className="frame-annot-list">
            {items.map((item, idx) => {
              const px = normalizedBBoxToVideoPixels(item.bbox, item.resolution);
              const isSelected = selectedId === item.id;
              const isEditing = editingId === item.id;
              const coordTip = `bbox=[${item.bbox.map((n) => n.toFixed(4)).join(', ')}] · ${item.resolution.width}×${item.resolution.height} (${px.x},${px.y} ${px.w}×${px.h})`;
              return (
                <li key={item.id} className={`frame-annot-item${isSelected ? ' selected' : ''}`}>
                  <button
                    type="button"
                    className="frame-annot-jump"
                    onClick={() => onJump(item)}
                    title={`定位到帧 ${item.frame}（${coordTip}）`}
                  >
                    <span className="frame-annot-num">{idx + 1}</span>
                    {item.sceneId && <span className="frame-annot-scene">{item.sceneId}</span>}
                    <span className="frame-annot-frame">
                      {item.target
                        ? item.sceneFrame !== undefined
                          ? `全片帧 ${item.frame} → 镜头内帧 ${item.sceneFrame}`
                          : `全片帧 ${item.frame} · ${item.timeSec.toFixed(2)}s`
                        : `帧 ${item.frame} · ${item.timeSec.toFixed(2)}s`}
                    </span>
                    <span className="frame-annot-kind">{item.shape === 'circle' ? '圆框' : '矩形'}</span>
                  </button>

                  {isEditing ? (
                    <div className="frame-annot-edit-row">
                      <input
                        type="text"
                        className="frame-annot-edit-input"
                        aria-label="编辑批注内容"
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            commitEdit();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelEdit();
                          }
                        }}
                      />
                      <button type="button" className="primary" disabled={!editDraft.trim()} onClick={commitEdit}>
                        保存
                      </button>
                      <button type="button" className="ghost" onClick={cancelEdit}>
                        取消
                      </button>
                    </div>
                  ) : (
                    <div className="frame-annot-note-row">
                      <p className="frame-annot-note" title={coordTip}>
                        {item.note}
                      </p>
                      <div className="frame-annot-item-actions">
                        <button
                          type="button"
                          className="ghost icon"
                          aria-label={`编辑批注 #${idx + 1}`}
                          title="编辑批注"
                          onClick={() => startEdit(item)}
                        >
                          <Icon name="edit" size={11} />
                        </button>
                        <button
                          type="button"
                          className="ghost icon"
                          aria-label={`删除批注 #${idx + 1}`}
                          title="删除批注"
                          onClick={() => onRemove(item.id)}
                        >
                          <Icon name="trash" size={11} />
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {error && <p className="error-line frame-annot-feedback">{error}</p>}
      {feedback && <p className="ok-line frame-annot-feedback">{feedback}</p>}
    </section>
  );
}
