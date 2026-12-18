import { type DragEvent, useRef, useState } from 'react';
import type { PublishInboxItem } from '../../types';
import { Icon } from '../Icon';

interface Props {
  items: PublishInboxItem[];
  selectedId: string;
  busy: boolean;
  onSelect: (id: string) => void;
  onImportBundle: () => void;
  onAddLocalVideo: () => void;
  onDropFiles: (files: FileList) => void;
  onDelete: (id: string) => void;
}

const sourceLabel: Record<PublishInboxItem['source_kind'], string> = {
  bundle: '发布包',
  'local-video': '本地视频',
  folder: '便携目录',
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function InboxSidebar(props: Props) {
  const [dragOver, setDragOver] = useState(false);
  const bundleInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);

  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(true);
  };
  const onDragLeave = () => setDragOver(false);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer?.files?.length) props.onDropFiles(e.dataTransfer.files);
  };

  return (
    <aside
      className={'uc-sidebar' + (dragOver ? ' drag-over' : '')}
      aria-label="发布收件箱列表"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="uc-import-bar">
        <button
          type="button"
          className="primary uc-import-btn"
          disabled={props.busy}
          onClick={() => {
            if (window.onset?.selectPublishFile) props.onImportBundle();
            else bundleInput.current?.click();
          }}
        >
          <Icon name="upload" size={13} />
          <span>导入发布包 (.onset-publish.zip)</span>
        </button>
        <button
          type="button"
          className="uc-import-btn"
          disabled={props.busy}
          onClick={() => {
            if (window.onset?.selectPublishFile) props.onAddLocalVideo();
            else videoInput.current?.click();
          }}
        >
          <Icon name="film" size={13} />
          <span>选择本地视频 (.mp4)</span>
        </button>
        <input
          ref={bundleInput}
          type="file"
          accept=".zip"
          className="uc-hidden-input"
          aria-label="上传发布包文件"
          onChange={(e) => {
            if (e.currentTarget.files?.length) props.onDropFiles(e.currentTarget.files);
            e.currentTarget.value = '';
          }}
        />
        <input
          ref={videoInput}
          type="file"
          accept=".mp4,.mov,.mkv,.webm,.m4v,video/*"
          className="uc-hidden-input"
          aria-label="上传本地视频文件"
          onChange={(e) => {
            if (e.currentTarget.files?.length) props.onDropFiles(e.currentTarget.files);
            e.currentTarget.value = '';
          }}
        />
        <p className="uc-drop-hint">支持拖拽 .onset-publish.zip 或任意本地视频到此处 · 无需打开项目</p>
      </div>

      <div className="uc-list-head">
        <span>待上传条目</span>
        <span className="mono">{props.items.length}</span>
      </div>

      {props.items.length === 0 ? (
        <div className="uc-list-empty">
          还没有待上传视频。从另一台设备导出的 <code>.onset-publish.zip</code> 或任意本地 <code>.mp4</code>{' '}
          都可以直接导入这里。
        </div>
      ) : (
        <ul className="uc-item-list">
          {props.items.map((item) => {
            const active = item.id === props.selectedId;
            const title = item.draft.primary_title || item.label || item.id;
            return (
              <li key={item.id} className={'uc-item-row' + (active ? ' active' : '')}>
                <button
                  type="button"
                  className="uc-item-btn"
                  aria-current={active ? 'true' : undefined}
                  onClick={() => props.onSelect(item.id)}
                >
                  <div className="uc-item-thumb">
                    {item.cover_url ? (
                      <img src={item.cover_url} alt="" />
                    ) : (
                      <span className="uc-item-thumb-placeholder">
                        <Icon name="film" size={16} />
                      </span>
                    )}
                  </div>
                  <div className="uc-item-info">
                    <strong className="ellipsis">{title}</strong>
                    <div className="uc-item-meta">
                      <span className="uc-source-pill">{sourceLabel[item.source_kind]}</span>
                      {item.video_bytes > 0 && <span className="mono">{formatBytes(item.video_bytes)}</span>}
                    </div>
                    {item.stations.length > 0 && (
                      <div className="uc-station-pills">
                        {item.stations.map((st) => (
                          <span
                            key={st.station_id}
                            className={'uc-st-pill ' + st.status}
                            title={st.detail || st.station_name}
                          >
                            {st.station_name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </button>
                <button
                  type="button"
                  className="ghost icon uc-item-del"
                  aria-label={`删除 ${title}`}
                  title="从上传中心移除"
                  disabled={props.busy}
                  onClick={() => props.onDelete(item.id)}
                >
                  <Icon name="trash" size={12} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
