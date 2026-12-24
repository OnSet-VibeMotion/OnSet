import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText, post } from '../../api';
import { Icon } from '../Icon';
import { MimicCadenceCard, MimicPaletteCard } from './MimicPaletteCard';
import { MimicShotStrip } from './MimicShotStrip';
import { MimicStyleLibrary } from './MimicStyleLibrary';
import { type MimicPromptMode, mimicPrompt } from './prompts';
import { announceMimicStyleChange, type MimicProbeResult, type MimicStyleSummary } from './types';
import '../../mimic.css';
import '../../mimic-library.css';

interface SourceVideo {
  name: string;
  path?: string;
  file?: File;
}

interface Props {
  onClose: () => void;
  onInstalled?: (plugin: MimicStyleSummary) => void;
}

const extensions = /\.(mp4|mov|webm|mkv|m4v)$/i;

export function MimicPanel(props: Props) {
  const [source, setSource] = useState<SourceVideo | null>(null);
  const [result, setResult] = useState<MimicProbeResult | null>(null);
  const [styles, setStyles] = useState<MimicStyleSummary[]>([]);
  const [stylesLoading, setStylesLoading] = useState(true);
  const [busy, setBusy] = useState<'probe' | 'extract' | ''>('');
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [copied, setCopied] = useState('');
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const probeAbort = useRef<AbortController | null>(null);

  const loadStyles = useCallback(async () => {
    setStylesLoading(true);
    try {
      const response = await api<{ styles: MimicStyleSummary[] }>('/api/mimic/styles');
      setStyles(response.styles ?? []);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setStylesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStyles();
    return () => probeAbort.current?.abort();
  }, [loadStyles]);

  const close = () => {
    probeAbort.current?.abort();
    props.onClose();
  };

  const choose = (file: File) => {
    if (!extensions.test(file.name)) {
      setError('请选择 .mp4 / .mov / .webm / .mkv / .m4v 视频文件');
      return;
    }
    if (file.size > 512 * 1024 * 1024) {
      setError('参考视频不能超过 512 MB');
      return;
    }
    setSource({ name: file.name, file });
    setResult(null);
    setSuccess('');
    setError('');
  };

  const chooseNative = async () => {
    if (!window.onset?.selectPublishFile) {
      fileInput.current?.click();
      return;
    }
    const picked = await window.onset.selectPublishFile('video');
    if (!picked) return;
    if (!extensions.test(picked)) {
      setError('请选择 .mp4 / .mov / .webm / .mkv / .m4v 视频文件');
      return;
    }
    setSource({ name: picked.split(/[\\/]/).pop() ?? picked, path: picked });
    setResult(null);
    setSuccess('');
    setError('');
  };

  const probe = async () => {
    if (!source) return;
    probeAbort.current?.abort();
    const controller = new AbortController();
    probeAbort.current = controller;
    setBusy('probe');
    setError('');
    setSuccess('');
    try {
      const init: RequestInit = source.file
        ? {
            method: 'POST',
            headers: {
              'Content-Type': source.file.type || 'application/octet-stream',
              'X-Onset-Filename': encodeURIComponent(source.file.name),
            },
            body: source.file,
            signal: controller.signal,
          }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ videoPath: source.path }),
            signal: controller.signal,
          };
      const response = await api<MimicProbeResult>('/api/mimic/probe', init);
      if (!controller.signal.aborted) setResult(response);
    } catch (err) {
      if (!controller.signal.aborted) setError(errorText(err));
    } finally {
      if (probeAbort.current === controller) {
        probeAbort.current = null;
        setBusy('');
      }
    }
  };

  const extract = async () => {
    if (!result || !name.trim()) return;
    setBusy('extract');
    setError('');
    setSuccess('');
    try {
      const response = await post<{ plugin: MimicStyleSummary }>('/api/mimic/extract-style', {
        runId: result.runId,
        name: name.trim(),
        title: title.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      await loadStyles();
      announceMimicStyleChange();
      props.onInstalled?.(response.plugin);
      setSuccess(`「${response.plugin.title}」已安装为片场风格，新建视频时立即可选。`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  };

  const copy = async (mode: MimicPromptMode | 'video') => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(mode === 'video' ? result.videoMd : mimicPrompt(result, mode));
      setCopied(mode);
      window.setTimeout(() => setCopied((current) => (current === mode ? '' : current)), 1800);
    } catch (err) {
      setError(`复制失败：${errorText(err)}`);
    }
  };

  return (
    <div
      className="modal-backdrop mimic-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && close()}
    >
      <section className="mimic-panel" role="dialog" aria-modal="true" aria-label="参考视频复刻与风格提取 Video Mimic">
        <header className="mimic-header">
          <div>
            <span className="label">VIDEO MIMIC · CLEAN-ROOM STYLE DNA</span>
            <h1>参考视频复刻与风格提取</h1>
            <p>从参考片提取色彩、剪辑节奏与运动语言，不复制原始画面素材。</p>
          </div>
          <button type="button" className="ghost icon" aria-label="关闭 Video Mimic" onClick={close}>
            ×
          </button>
        </header>

        <div className="mimic-steps" aria-label="提取步骤">
          <span className={!result ? 'active' : 'done'}>01 选择参考视频</span>
          <span className={result && !success ? 'active' : result ? 'done' : ''}>02 可视化拉片</span>
          <span className={success ? 'done' : result ? 'active' : ''}>03 安装片场风格</span>
        </div>

        <main className="mimic-content">
          {error && (
            <div className="mimic-banner error" role="alert">
              <Icon name="alert" size={14} />
              {error}
            </div>
          )}
          {success && (
            <div className="mimic-banner success" role="status">
              {success}
            </div>
          )}

          <section className="mimic-source-section">
            <div
              className={`mimic-dropzone${dragging ? ' dragging' : ''}${source ? ' selected' : ''}`}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                const file = event.dataTransfer.files[0];
                if (file) choose(file);
              }}
            >
              <Icon name="upload" size={22} />
              <div>
                <strong>{source ? source.name : '拖入一段参考视频'}</strong>
                <span>
                  {source
                    ? source.path
                      ? '已选择本地路径，可直接开始分析'
                      : '视频已就绪，将安全上传到独立临时分析区'
                    : 'MP4 / MOV / WebM · 最大 512 MB · 无需打开项目'}
                </span>
              </div>
              <button type="button" onClick={() => void chooseNative()} disabled={busy !== ''}>
                选择本地视频
              </button>
              <input
                ref={fileInput}
                className="mimic-file-input"
                type="file"
                aria-label="上传参考视频文件"
                accept=".mp4,.mov,.webm,.mkv,.m4v,video/*"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  if (file) choose(file);
                  event.currentTarget.value = '';
                }}
              />
            </div>
            <div className="mimic-source-actions">
              <span>分析在本机完成，原视频不会进入任何制作项目。</span>
              <button type="button" className="primary" onClick={() => void probe()} disabled={!source || busy !== ''}>
                {busy === 'probe' ? '正在逐帧拉片…' : result ? '重新拉片分析' : '开始拉片分析'}
              </button>
            </div>
          </section>

          {result && (
            <>
              <div className="mimic-analysis-grid">
                <MimicPaletteCard palette={result.dna.palette} />
                <MimicCadenceCard cadence={result.dna.cadence} />
              </div>
              <MimicShotStrip result={result} />
              <details className="mimic-video-md">
                <summary>
                  <span>分层 VIDEO.md</span>
                  <span>给 Agent 的 1:1 复刻 / 换词重拍说明书</span>
                </summary>
                <div className="mimic-video-actions">
                  <button type="button" onClick={() => void copy('video')}>
                    {copied === 'video' ? '已复制 VIDEO.md' : '复制 VIDEO.md'}
                  </button>
                  <button type="button" onClick={() => void copy('clone')}>
                    {copied === 'clone' ? '已复制复刻指令' : '复制 1:1 复刻指令'}
                  </button>
                  <button type="button" onClick={() => void copy('rewrite')}>
                    {copied === 'rewrite' ? '已复制重拍指令' : '复制换词重拍指令'}
                  </button>
                </div>
                <pre>{result.videoMd}</pre>
              </details>

              <section className="mimic-extract-section">
                <div className="mimic-section-head">
                  <div>
                    <span className="label">REUSABLE FILM STYLE</span>
                    <h2>一键提取为可复用片场风格插件</h2>
                  </div>
                  <code>{result.runId}</code>
                </div>
                <div className="mimic-form-grid">
                  <label>
                    风格标识（slug）
                    <input
                      value={name}
                      onChange={(event) => setName(event.currentTarget.value)}
                      placeholder="vox-editorial"
                      maxLength={32}
                    />
                  </label>
                  <label>
                    中文名称
                    <input
                      value={title}
                      onChange={(event) => setTitle(event.currentTarget.value)}
                      placeholder="例如：Vox 编辑风"
                      maxLength={120}
                    />
                  </label>
                  <label className="wide">
                    补充设计说明（可选）
                    <textarea
                      value={notes}
                      onChange={(event) => setNotes(event.currentTarget.value)}
                      placeholder="补充希望保留或避免的视觉与剪辑规则…"
                      rows={3}
                    />
                  </label>
                </div>
                <div className="mimic-extract-actions">
                  <span>安装到真实用户插件目录，并同步到片场全局风格选择器。</span>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => void extract()}
                    disabled={!name.trim() || busy !== ''}
                  >
                    {busy === 'extract' ? '正在编译并安装…' : '提取并安装为片场风格'}
                  </button>
                </div>
              </section>
            </>
          )}

          <MimicStyleLibrary styles={styles} loading={stylesLoading} onRefresh={() => void loadStyles()} />
        </main>
      </section>
    </div>
  );
}
