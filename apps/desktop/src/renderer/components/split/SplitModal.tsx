import { useCallback, useEffect, useMemo, useState } from 'react';
import { errorText } from '../../api';
import type { RunAction } from '../preview/shared';
import { SplitCutStrip } from './SplitCutStrip';
import {
  cancelSplitSuggest,
  extractCutIndices,
  fetchSplitAnalyze,
  formatMmSs,
  previewCutUrl,
  rebuildPlanFromCuts,
  requestSplitSuggest,
  type SplitAnalysis,
  type SplitBoundaryCandidate,
  type SplitPlan,
  saveSplitPlanApi,
} from './splitTypes';
import './split.css';

export interface SplitModalProps {
  open: boolean;
  onClose: () => void;
  run: RunAction;
}

type SplitDeliveryMode = 'export' | 'series';

export function SplitModal({ open, onClose, run }: SplitModalProps) {
  const [analysis, setAnalysis] = useState<SplitAnalysis | null>(null);
  const [plan, setPlan] = useState<SplitPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [mode, setMode] = useState<SplitDeliveryMode>('export');
  const [seriesName, setSeriesName] = useState('');
  const [banner, setBanner] = useState('');
  const [error, setError] = useState('');
  const [previewEp, setPreviewEp] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    setError('');
    setBanner('');
    setPreviewEp(null);
    fetchSplitAnalyze().then(
      (data) => {
        if (!live) return;
        setAnalysis(data);
        setPlan(data.saved_plan ?? data.default_plan);
        setSeriesName(data.project_title);
        setLoading(false);
      },
      (err) => {
        if (!live) return;
        setError(errorText(err));
        setLoading(false);
      },
    );
    return () => {
      live = false;
      void cancelSplitSuggest().catch(() => {});
    };
  }, [open]);

  const cuts = useMemo(() => (analysis && plan ? extractCutIndices(plan, analysis.scenes) : []), [analysis, plan]);

  const applyCuts = useCallback(
    (nextCuts: number[]) => {
      if (!analysis || !plan) return;
      setPlan(rebuildPlanFromCuts(analysis, nextCuts, plan));
      setPreviewEp(null);
    },
    [analysis, plan],
  );

  const handleToggleCut = useCallback(
    (afterIndex: number) => {
      const next = cuts.includes(afterIndex)
        ? cuts.filter((c) => c !== afterIndex)
        : [...cuts, afterIndex].sort((a, b) => a - b);
      applyCuts(next);
      setBanner('');
    },
    [cuts, applyCuts],
  );

  const handleBlockedClick = useCallback(
    (boundary: SplitBoundaryCandidate) => {
      if (!analysis) return;
      const safe = analysis.boundaries
        .filter((b) => b.grade !== 'blocked')
        .sort(
          (a, b) => Math.abs(a.after_index - boundary.after_index) - Math.abs(b.after_index - boundary.after_index),
        )[0];
      if (safe && !cuts.includes(safe.after_index)) {
        setBanner(
          `已阻止红灯切点 ${boundary.after_scene_id}（${boundary.warnings[0] ?? '劈断语句'}），已自动吸附到最近安全切点 ${safe.after_scene_id}。`,
        );
        applyCuts([...cuts, safe.after_index]);
      } else {
        setBanner(`切点 ${boundary.after_scene_id} 为红灯阻塞边界，禁止在此直接硬切。`);
      }
    },
    [analysis, cuts, applyCuts],
  );

  const handleChapterAuto = useCallback(() => {
    if (!analysis) return;
    const chapterCuts = analysis.boundaries
      .filter((b) => b.cross_chapter && b.grade !== 'blocked')
      .map((b) => b.after_index);
    if (chapterCuts.length === 0) {
      setBanner('未检测到可切分的章节交界，已保留当前方案。');
      return;
    }
    applyCuts(chapterCuts);
    setBanner(`已按章节边界自动切分为 ${chapterCuts.length + 1} 集。`);
  }, [analysis, applyCuts]);

  const handlePresetEpisodes = useCallback((count: number) => {
    setError('');
    fetchSplitAnalyze({ episodes: count }).then(
      (data) => {
        setAnalysis(data);
        setPlan((prev) => ({ ...data.default_plan, options: prev?.options ?? data.default_plan.options }));
        setBanner(`已生成 ${data.default_plan.episodes.length} 集均衡切分方案。`);
      },
      (err) => setError(errorText(err)),
    );
  }, []);

  const handleAiSuggest = useCallback(async () => {
    if (!plan) return;
    setSuggesting(true);
    setError('');
    try {
      const res = await requestSplitSuggest({ target_episodes: Math.max(2, plan.episodes.length) });
      setPlan({ ...res.plan, options: plan.options });
      setBanner(res.rationale || `AI（${res.tool}）已推荐 ${res.plan.episodes.length} 集方案。`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSuggesting(false);
    }
  }, [plan]);

  const updateTitle = (idx: number, title: string) => {
    setPlan((prev) =>
      prev ? { ...prev, episodes: prev.episodes.map((ep, i) => (i === idx ? { ...ep, title } : ep)) } : prev,
    );
  };

  const updateOption = (patch: Partial<SplitPlan['options']>) => {
    setPlan((prev) => (prev ? { ...prev, options: { ...prev.options, ...patch } } : prev));
  };

  const handleSubmit = async () => {
    if (!plan || plan.episodes.length < 2) {
      setError('请至少设置 1 个切点（拆分成 2 集及以上）');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await saveSplitPlanApi(plan);
      if (mode === 'export') {
        run('/api/split/export', { plan, overwrite: true }, () => onClose());
      } else {
        run('/api/split/to-series', { plan, series_name: seriesName.trim() || undefined, overwrite: true }, () =>
          onClose(),
        );
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const smoothBoundaryOn =
    (plan?.options.boundary_visual_fade_frames ?? 0) > 0 || (plan?.options.closing_hold_frames ?? 0) > 0;
  const renderedCount = analysis ? analysis.scenes.filter((s) => s.exists).length : 0;

  return (
    <div className="split-backdrop" role="dialog" aria-modal="true" aria-label="拆分成多集">
      <div className="split-modal">
        <header className="split-head">
          <div>
            <h2>拆分成多集</h2>
            {analysis && (
              <p className="split-sub">
                {analysis.project_title} · {formatMmSs(analysis.duration_seconds)} · 共 {analysis.scenes.length} 镜
              </p>
            )}
          </div>
          <button type="button" className="ghost icon" aria-label="关闭拆集窗口" onClick={onClose}>
            ✕
          </button>
        </header>

        <div className="split-body">
          {loading && <p className="split-muted">正在分析镜头边界、词元对齐与静音谷…</p>}
          {error && <div className="split-alert bad">{error}</div>}
          {banner && <div className="split-alert info">{banner}</div>}

          {analysis && plan && (
            <>
              <div className="split-toolbar">
                <div className="split-presets">
                  {[2, 3, 4].map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={plan.episodes.length === n ? 'armed' : ''}
                      disabled={analysis.scenes.length < n}
                      onClick={() => handlePresetEpisodes(n)}
                    >
                      拆成 {n} 集
                    </button>
                  ))}
                  <button type="button" onClick={handleChapterAuto}>
                    按章节自动切
                  </button>
                </div>
                <button type="button" disabled={suggesting} onClick={() => void handleAiSuggest()}>
                  {suggesting ? 'AI 规划中…' : 'AI 智能推荐分集'}
                </button>
              </div>

              <SplitCutStrip
                scenes={analysis.scenes}
                boundaries={analysis.boundaries}
                cuts={cuts}
                onToggleCut={handleToggleCut}
                onBlockedClick={handleBlockedClick}
              />

              <ul className="split-ep-list">
                {plan.episodes.map((ep, idx) => {
                  const dur = (ep.end_frame_exclusive - ep.start_frame) / analysis.fps;
                  const rb = ep.boundary_right;
                  const showingPreview = previewEp === ep.episode && rb;
                  return (
                    <li key={`${ep.episode}-${ep.scene_ids[0]}`} className="split-ep-card">
                      <div className="split-ep-row">
                        <span className="split-ep-badge mono">EP{String(ep.episode).padStart(2, '0')}</span>
                        <input
                          type="text"
                          className="split-ep-title"
                          aria-label={`第 ${ep.episode} 集标题`}
                          value={ep.title}
                          onChange={(e) => updateTitle(idx, e.currentTarget.value)}
                        />
                        <span className="split-ep-meta mono">
                          {formatMmSs(dur)} · {ep.scene_ids.length} 镜
                        </span>
                        {rb ? (
                          <span className={`split-grade ${rb.grade}`}>
                            {rb.grade === 'clean' ? '绿灯' : rb.grade === 'tight_safe' ? '黄灯' : '红灯'}
                          </span>
                        ) : (
                          <span className="split-grade clean">收官</span>
                        )}
                      </div>
                      {rb && (
                        <div className="split-ep-foot">
                          <span className="split-ep-note">
                            {rb.warnings[0] ?? `切口静音间隙 ${rb.align_gap_ms ?? '—'}ms`}
                          </span>
                          <button
                            type="button"
                            className="link"
                            onClick={() => setPreviewEp(showingPreview ? null : ep.episode)}
                          >
                            {showingPreview ? '收起试听' : '▶ 试听切口'}
                          </button>
                        </div>
                      )}
                      {showingPreview && (
                        <video
                          className="split-preview-player"
                          controls
                          autoPlay
                          src={previewCutUrl(ep.audio_end_seconds, plan.options.audio_micro_fade_ms)}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>

              <div className="split-modes" role="radiogroup" aria-label="输出方式">
                <label className={`split-mode-card${mode === 'export' ? ' on' : ''}`}>
                  <input
                    type="radio"
                    name="split-mode"
                    checked={mode === 'export'}
                    onChange={() => setMode('export')}
                  />
                  <div>
                    <strong>形态 A · 极速无损多集导出</strong>
                    <p>零重渲导出至 exports/episodes/，带归零字幕与独立响度校验，不改动原工程。</p>
                  </div>
                </label>
                <label className={`split-mode-card${mode === 'series' ? ' on' : ''}`}>
                  <input
                    type="radio"
                    name="split-mode"
                    checked={mode === 'series'}
                    onChange={() => setMode('series')}
                  />
                  <div>
                    <strong>形态 B · 一键升格原生专栏（Series）</strong>
                    <p>
                      派生独立子项目 EP01..EP{String(plan.episodes.length).padStart(2, '0')}
                      （可单集加片头/精修），原长视频只读留档作完整合订本。
                    </p>
                  </div>
                </label>
              </div>

              {mode === 'series' && (
                <label className="split-series-name">
                  <span>专栏名称</span>
                  <input
                    type="text"
                    value={seriesName}
                    onChange={(e) => setSeriesName(e.currentTarget.value)}
                    placeholder="新建或复用专栏名称"
                  />
                </label>
              )}

              <div className="split-checks">
                <label>
                  <input
                    type="checkbox"
                    checked={smoothBoundaryOn}
                    onChange={(e) =>
                      updateOption({
                        boundary_visual_fade_frames: e.currentTarget.checked ? 10 : 0,
                        closing_hold_frames: e.currentTarget.checked ? 15 : 0,
                      })
                    }
                  />
                  <span>切口 10 帧微淡入淡出 + 15 帧尾垫定格（关闭即纯 -c copy 硬切）</span>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={plan.options.remix_audio}
                    onChange={(e) => updateOption({ remix_audio: e.currentTarget.checked })}
                  />
                  <span>每集独立重混响度（保障各集 LUFS / 真峰达标）</span>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={plan.options.outro_card?.enabled === true}
                    onChange={(e) =>
                      updateOption({
                        outro_card: { enabled: e.currentTarget.checked, duration_frames: 45 },
                      })
                    }
                  />
                  <span>非末集末尾附 1.5 秒「下集预告」静态引导卡（零 HyperFrames 渲染）</span>
                </label>
              </div>
            </>
          )}
        </div>

        <footer className="split-footer">
          <span className="split-muted mono">
            {analysis ? `复用 ${renderedCount}/${analysis.scenes.length} 镜 · 0 次重渲染 · 0 次重配音` : ''}
          </span>
          <div className="split-footer-actions">
            <button type="button" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={!plan || plan.episodes.length < 2 || submitting}
              onClick={() => void handleSubmit()}
            >
              {submitting ? '正在提交…' : mode === 'export' ? '开始极速导出多集' : '一键升格为专栏多集'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
