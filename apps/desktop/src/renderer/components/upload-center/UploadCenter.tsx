import { useCallback, useEffect, useState } from 'react';
import { api, del, errorText, patch, post } from '../../api';
import type { PublishInboxItem, PublishInboxListResponse } from '../../types';
import { Icon } from '../Icon';
import type { RunAction } from '../Preview';
import { InboxDraftEditor } from './InboxDraftEditor';
import { InboxPluginsPanel } from './InboxPluginsPanel';
import { InboxSidebar } from './InboxSidebar';
import '../../upload-center.css';

interface Props {
  version: number;
  pluginsVersion: number;
  run: RunAction;
  hasProject: boolean;
  onBack: () => void;
  onOpenMarket: () => void;
  notify: (message: string) => void;
}

export function UploadCenter(props: Props) {
  const [items, setItems] = useState<PublishInboxItem[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedHint, setSavedHint] = useState('');
  const [error, setError] = useState('');

  const loadItems = useCallback(async (preferId?: string, keepError = false) => {
    try {
      const res = await api<PublishInboxListResponse>('/api/publish-inbox');
      const list = res.items ?? [];
      setItems(list);
      if (!keepError) setError('');
      setSelectedId((prev) => {
        if (preferId && list.some((it) => it.id === preferId)) return preferId;
        if (prev && list.some((it) => it.id === prev)) return prev;
        return list[0]?.id ?? '';
      });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadItems();
  }, [loadItems, props.version, props.pluginsVersion]);

  const selected = items.find((it) => it.id === selectedId) ?? null;

  const importBundleByDialog = async () => {
    const picked = await window.onset?.selectPublishFile?.('bundle');
    if (!picked) return;
    setBusy(true);
    setError('');
    try {
      const res = await post<{ item: PublishInboxItem }>('/api/publish-inbox/import-bundle', { path: picked });
      await loadItems(res.item.id);
      props.notify(`已导入发布包：${res.item.draft.primary_title || res.item.label}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const addLocalVideoByDialog = async () => {
    const picked = await window.onset?.selectPublishFile?.('video');
    if (!picked) return;
    setBusy(true);
    setError('');
    try {
      const res = await post<{ item: PublishInboxItem }>('/api/publish-inbox/from-local', { video_path: picked });
      await loadItems(res.item.id);
      props.notify(`已添加本地视频：${res.item.draft.primary_title || res.item.label}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDropFiles = async (fileList: FileList) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setBusy(true);
    setError('');
    let lastId = '';
    try {
      for (const file of files) {
        const lower = file.name.toLowerCase();
        const form = new FormData();
        if (lower.endsWith('.zip')) {
          form.append('file', file, file.name);
          const res = await api<{ item: PublishInboxItem }>('/api/publish-inbox/import-bundle', {
            method: 'POST',
            body: form,
          });
          lastId = res.item.id;
        } else {
          form.append('video', file, file.name);
          const res = await api<{ item: PublishInboxItem }>('/api/publish-inbox/from-local', {
            method: 'POST',
            body: form,
          });
          lastId = res.item.id;
        }
      }
      await loadItems(lastId);
      props.notify(files.length > 1 ? `已导入 ${files.length} 个文件到上传中心` : `已导入 ${files[0].name}`);
    } catch (err) {
      const msg = errorText(err);
      if (lastId) await loadItems(lastId, true);
      setError(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusy(true);
    setError('');
    try {
      await del(`/api/publish-inbox/${encodeURIComponent(id)}`);
      await loadItems();
      props.notify('已从上传中心移除');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDraft = async (payload: {
    primary_title: string;
    introduction: string;
    hashtags: string[];
    platform_titles: Record<string, string>;
  }): Promise<boolean> => {
    if (!selected) return false;
    setSaving(true);
    setError('');
    try {
      const res = await patch<{ item: PublishInboxItem }>(
        `/api/publish-inbox/${encodeURIComponent(selected.id)}`,
        payload,
      );
      setItems((prev) => prev.map((it) => (it.id === res.item.id ? res.item : it)));
      setSavedHint('已保存并同步 publish.md');
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handlePickCoverPath = async () => {
    if (!selected) return;
    const picked = await window.onset?.selectPublishFile?.('cover');
    if (!picked) return;
    setBusy(true);
    try {
      const res = await post<{ item: PublishInboxItem }>(
        `/api/publish-inbox/${encodeURIComponent(selected.id)}/cover`,
        { path: picked },
      );
      setItems((prev) => prev.map((it) => (it.id === res.item.id ? res.item : it)));
      setSavedHint('封面已更新并同步 publish.md');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUploadCoverFile = async (file: File) => {
    if (!selected) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      const res = await api<{ item: PublishInboxItem }>(`/api/publish-inbox/${encodeURIComponent(selected.id)}/cover`, {
        method: 'POST',
        body: form,
      });
      setItems((prev) => prev.map((it) => (it.id === res.item.id ? res.item : it)));
      setSavedHint('封面已更新并同步 publish.md');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClearCover = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const res = await patch<{ item: PublishInboxItem }>(`/api/publish-inbox/${encodeURIComponent(selected.id)}`, {
        cover_path: '',
      });
      setItems((prev) => prev.map((it) => (it.id === res.item.id ? res.item : it)));
      setSavedHint('已移除封面');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="upload-center">
      <header className="uc-header">
        <button type="button" className="ghost" onClick={props.onBack}>
          <Icon name="prev" size={13} />
          <span>{props.hasProject ? '返回项目' : '返回首页'}</span>
        </button>
        <div className="uc-header-title">
          <h2>上传中心 · Upload Center</h2>
          <span className="uc-muted">独立于制作项目：直接导入便携发布包或本地视频，通过上传插件发布到各平台</span>
        </div>
        <span className="spacer" />
        <button type="button" onClick={props.onOpenMarket}>
          <Icon name="plug" size={13} />
          <span>管理上传插件</span>
        </button>
      </header>

      {error && (
        <div className="uc-banner error" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}

      <div className="uc-body">
        <InboxSidebar
          items={items}
          selectedId={selectedId}
          busy={busy}
          onSelect={(id) => {
            setSelectedId(id);
            setSavedHint('');
          }}
          onImportBundle={() => void importBundleByDialog()}
          onAddLocalVideo={() => void addLocalVideoByDialog()}
          onDropFiles={(list) => void handleDropFiles(list)}
          onDelete={(id) => void handleDelete(id)}
        />

        <main className="uc-main">
          {loading ? (
            <div className="uc-empty-stage">正在读取上传中心…</div>
          ) : !selected ? (
            <div className="uc-empty-stage">
              <div className="uc-empty-card">
                <Icon name="upload" size={26} />
                <h3>无需打开项目，直接上传成片</h3>
                <p className="uc-muted">
                  在设备 A 用 CLI 运行 <code>onset publish pack</code> 生成轻量 <code>.onset-publish.zip</code>，
                  或直接选择电脑上的任意 <code>.mp4</code> 视频，即可使用小红书 / 抖音 / B 站上传助手完成发布。
                </p>
                <div className="uc-empty-actions">
                  <button type="button" className="primary" onClick={() => void importBundleByDialog()}>
                    导入发布包 (.onset-publish.zip)
                  </button>
                  <button type="button" onClick={() => void addLocalVideoByDialog()}>
                    选择本地视频 (.mp4)
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="uc-detail">
              <InboxDraftEditor
                item={selected}
                saving={saving}
                savedHint={savedHint}
                onSave={handleSaveDraft}
                onPickCoverPath={handlePickCoverPath}
                onUploadCoverFile={handleUploadCoverFile}
                onClearCover={handleClearCover}
              />
              <InboxPluginsPanel
                item={selected}
                version={props.version}
                pluginsVersion={props.pluginsVersion}
                run={props.run}
                onOpenMarket={props.onOpenMarket}
              />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
