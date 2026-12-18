import { useEffect, useRef, useState } from 'react';
import type { PublishInboxItem } from '../../types';
import { Icon } from '../Icon';

interface DraftSavePayload {
  primary_title: string;
  introduction: string;
  hashtags: string[];
  platform_titles: Record<string, string>;
}

interface Props {
  item: PublishInboxItem;
  saving: boolean;
  savedHint: string;
  onSave: (payload: DraftSavePayload) => Promise<boolean>;
  onPickCoverPath: () => Promise<void>;
  onUploadCoverFile: (file: File) => Promise<void>;
  onClearCover: () => Promise<void>;
}

function charLen(text: string): number {
  return [...text.trim()].length;
}

function splitTags(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，、\n]+/)) {
    const clean = part.trim().replace(/^#+/, '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function InboxDraftEditor(props: Props) {
  const { item } = props;
  const [title, setTitle] = useState(item.draft.primary_title);
  const [intro, setIntro] = useState(item.draft.introduction);
  const [tagsText, setTagsText] = useState((item.draft.hashtags ?? []).join(', '));
  const [xhsTitle, setXhsTitle] = useState(item.draft.platform_titles?.xiaohongshu ?? '');
  const [douyinTitle, setDouyinTitle] = useState(item.draft.platform_titles?.douyin ?? '');
  const [biliTitle, setBiliTitle] = useState(item.draft.platform_titles?.bilibili ?? '');
  const [dirty, setDirty] = useState(false);
  const lastItemId = useRef(item.id);
  const dirtyRef = useRef(false);
  const editSeqRef = useRef(0);
  const coverInput = useRef<HTMLInputElement>(null);

  const markDirty = () => {
    editSeqRef.current++;
    dirtyRef.current = true;
    setDirty(true);
  };

  useEffect(() => {
    const switched = lastItemId.current !== item.id;
    lastItemId.current = item.id;
    // 切换条目或当前没有未保存修改时才同步服务端字段，避免更换封面或保存期间丢弃正在编辑的文案。
    if (!switched && dirtyRef.current) return;
    setTitle(item.draft.primary_title);
    setIntro(item.draft.introduction);
    setTagsText((item.draft.hashtags ?? []).join(', '));
    setXhsTitle(item.draft.platform_titles?.xiaohongshu ?? '');
    setDouyinTitle(item.draft.platform_titles?.douyin ?? '');
    setBiliTitle(item.draft.platform_titles?.bilibili ?? '');
    dirtyRef.current = false;
    setDirty(false);
  }, [item.id, item.updated_at]);

  const parsedTags = splitTags(tagsText);
  const xhsCount = charLen(xhsTitle || title);
  const douyinCount = charLen(douyinTitle || title);

  const handleSave = async () => {
    const seqAtSubmit = editSeqRef.current;
    // 保留编辑器未直接展示的其他平台标题（例如 youtube / channels），只更新或清理这三个平台键。
    const platform_titles: Record<string, string> = { ...(item.draft.platform_titles ?? {}) };
    if (xhsTitle.trim()) platform_titles.xiaohongshu = xhsTitle.trim();
    else delete platform_titles.xiaohongshu;
    if (douyinTitle.trim()) platform_titles.douyin = douyinTitle.trim();
    else delete platform_titles.douyin;
    if (biliTitle.trim()) platform_titles.bilibili = biliTitle.trim();
    else delete platform_titles.bilibili;

    const ok = await props.onSave({
      primary_title: title.trim(),
      introduction: intro,
      hashtags: parsedTags,
      platform_titles,
    });
    if (ok && editSeqRef.current === seqAtSubmit) {
      dirtyRef.current = false;
      setDirty(false);
    }
  };

  const specParts = [
    item.draft.video.duration_seconds ? `${item.draft.video.duration_seconds}s` : '',
    item.draft.video.width_px && item.draft.video.height_px
      ? `${item.draft.video.width_px}×${item.draft.video.height_px}`
      : '',
    item.draft.video.fps ? `${item.draft.video.fps} fps` : '',
  ].filter(Boolean);

  return (
    <section className="uc-editor-card" aria-label="发布素材与文案编辑">
      <div className="uc-media-grid">
        <div className="uc-video-box">
          <div className="uc-media-head">
            <span className="eyebrow">成片预览 · Video</span>
            {specParts.length > 0 && <span className="mono uc-muted">{specParts.join(' · ')}</span>}
          </div>
          <video key={item.video_url} className="uc-video" controls preload="metadata" src={item.video_url} />
        </div>

        <div className="uc-cover-box">
          <div className="uc-media-head">
            <span className="eyebrow">封面 · Cover</span>
            <div className="uc-cover-actions">
              <button
                type="button"
                className="link"
                onClick={() => {
                  if (window.onset?.selectPublishFile) void props.onPickCoverPath();
                  else coverInput.current?.click();
                }}
              >
                {item.cover_url ? '更换封面' : '选择封面'}
              </button>
              {item.cover_url && (
                <button type="button" className="link danger" onClick={() => void props.onClearCover()}>
                  移除
                </button>
              )}
            </div>
          </div>
          <input
            ref={coverInput}
            type="file"
            accept=".png,.jpg,.jpeg,.webp,image/*"
            className="uc-hidden-input"
            aria-label="上传封面图片"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              if (file) void props.onUploadCoverFile(file);
              e.currentTarget.value = '';
            }}
          />
          {item.cover_url ? (
            <div className="uc-cover-preview">
              <img src={item.cover_url} alt="视频封面预览" />
            </div>
          ) : (
            <div className="uc-cover-empty">
              <Icon name="film" size={18} />
              <span>尚未设置封面（部分平台可选或自动抽帧）</span>
            </div>
          )}
        </div>
      </div>

      <div className="uc-form">
        <label className="uc-field">
          <span className="uc-field-head">
            <span>主标题 · Primary Title</span>
            <span className="mono uc-muted">{charLen(title)} 字</span>
          </span>
          <input
            aria-label="主标题"
            value={title}
            placeholder="输入发布主标题"
            onChange={(e) => {
              setTitle(e.currentTarget.value);
              markDirty();
            }}
          />
        </label>

        <label className="uc-field">
          <span className="uc-field-head">
            <span>简介 / 正文 · Description</span>
            <span className="mono uc-muted">{charLen(intro)} 字</span>
          </span>
          <textarea
            aria-label="简介"
            rows={4}
            value={intro}
            placeholder="输入视频介绍、文案或章节要点…"
            onChange={(e) => {
              setIntro(e.currentTarget.value);
              markDirty();
            }}
          />
        </label>

        <label className="uc-field">
          <span className="uc-field-head">
            <span>话题标签 · Hashtags（逗号分隔）</span>
            <span className="mono uc-muted">{parsedTags.length} 个</span>
          </span>
          <input
            aria-label="话题标签"
            value={tagsText}
            placeholder="例如：片场, AI视频, 效率工具"
            onChange={(e) => {
              setTagsText(e.currentTarget.value);
              markDirty();
            }}
          />
          {parsedTags.length > 0 && (
            <div className="uc-tag-chips">
              {parsedTags.map((tag) => (
                <span key={tag} className="uc-tag-chip">
                  #{tag}
                </span>
              ))}
            </div>
          )}
        </label>

        <div className="uc-platform-overrides">
          <span className="eyebrow">按平台覆盖标题（可选 · Platform Title Overrides）</span>
          <div className="uc-platform-grid">
            <label className="uc-field">
              <span className="uc-field-head">
                <span>小红书标题</span>
                <span className={'mono ' + (xhsCount > 20 ? 'uc-warn' : 'uc-muted')}>{xhsCount}/20 字</span>
              </span>
              <input
                aria-label="小红书标题"
                value={xhsTitle}
                placeholder="留空则使用主标题（建议 ≤20 字）"
                onChange={(e) => {
                  setXhsTitle(e.currentTarget.value);
                  markDirty();
                }}
              />
            </label>
            <label className="uc-field">
              <span className="uc-field-head">
                <span>抖音标题</span>
                <span className={'mono ' + (douyinCount > 30 ? 'uc-warn' : 'uc-muted')}>{douyinCount}/30 字</span>
              </span>
              <input
                aria-label="抖音标题"
                value={douyinTitle}
                placeholder="留空则使用主标题（建议 ≤30 字）"
                onChange={(e) => {
                  setDouyinTitle(e.currentTarget.value);
                  markDirty();
                }}
              />
            </label>
            <label className="uc-field">
              <span className="uc-field-head">
                <span>B 站标题</span>
                <span className="mono uc-muted">{charLen(biliTitle || title)} 字</span>
              </span>
              <input
                aria-label="B 站标题"
                value={biliTitle}
                placeholder="留空则使用主标题"
                onChange={(e) => {
                  setBiliTitle(e.currentTarget.value);
                  markDirty();
                }}
              />
            </label>
          </div>
        </div>

        <div className="uc-form-footer">
          <span className="uc-save-note">
            {dirty
              ? '有未保存的修改，保存后会立即同步 publish.md 给下方全部上传插件'
              : props.savedHint || 'publish.md 已同步'}
          </span>
          <button type="button" className="primary" disabled={props.saving || !dirty} onClick={() => void handleSave()}>
            {props.saving ? '正在保存…' : '保存文案并同步 publish.md'}
          </button>
        </div>
      </div>
    </section>
  );
}
