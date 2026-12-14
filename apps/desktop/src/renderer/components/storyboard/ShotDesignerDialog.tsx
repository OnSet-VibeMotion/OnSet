import { useEffect, useRef, useState } from 'react';
import { api, del, errorText, put } from '../../api';
import type {
  ShotAspectRatio,
  ShotDesign,
  ShotDesignCatalogResponse,
  ShotDesignRecommendResponse,
  ShotDesignSaveResponse,
  StoryboardScene,
} from '../../types';
import { ShotBuildingBlocks } from './ShotBuildingBlocks';
import { ShotPatternPicker } from './ShotPatternPicker';
import { ShotWireframeStage } from './ShotWireframePreview';
import './shot-designer.css';

interface Props {
  scene: StoryboardScene;
  sceneNo: string;
  busy: string;
  onSaved: () => void;
  onRenderWithDesign: (text: string) => void;
  onClose: () => void;
}

/**
 * Visual Shot Designer Drawer / Modal (Phase 1):
 * Replaces blank-page prompt writing with:
 *   1) Visual Pattern & Showcase FX Picker ("看图选招" + 3 brainstorm options)
 *   2) 4-Step Building Blocks (Subject, Camera Move, Pacing/Mood, Density/Transition + Assets)
 *   3) Live 0-Token Animated Wireframe Preview (16:9 / 9:16)
 *   4) Direct save to `production/shot-designs.json` + one-click re-render handoff
 */
export function ShotDesignerDialog({ scene, sceneNo, busy, onSaved, onRenderWithDesign, onClose }: Props) {
  const initial: ShotDesign = scene.shot_design
    ? { ...scene.shot_design, sceneId: scene.id }
    : {
        sceneId: scene.id,
        subject: 'hero-callout',
        cameraMove: 'push-in',
        pacingMood: 'crisp-explainer',
        textDensity: 'minimal',
        transitionIn: 'auto',
      };

  const [draft, setDraft] = useState<ShotDesign>(initial);
  const dirtyRef = useRef(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const [catalog, setCatalog] = useState<ShotDesignCatalogResponse | null>(null);
  const [recommend, setRecommend] = useState<ShotDesignRecommendResponse | null>(null);
  const [assets, setAssets] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    dirtyRef.current = false;
    setLoading(true);
    const loadCatalog = api<ShotDesignCatalogResponse>('/api/shot-design/catalog').catch(() => null);
    const loadRec = api<ShotDesignRecommendResponse>(
      `/api/shot-design/recommend?scene=${encodeURIComponent(scene.id)}`,
    ).catch((err) => {
      if (live) setError(errorText(err));
      return null;
    });
    const loadAssets = api<{ assets?: { path: string }[] }>('/api/assets')
      .then((res) => (res.assets ?? []).map((a) => a.path))
      .catch(() => [] as string[]);

    void Promise.all([loadCatalog, loadRec, loadAssets]).then(([cat, rec, assetPaths]) => {
      if (!live) return;
      if (cat) setCatalog(cat);
      if (rec) {
        setRecommend(rec);
        if (!dirtyRef.current) {
          if (rec.current) {
            setDraft({ ...rec.current, sceneId: scene.id });
          } else if (!scene.shot_design && rec.recommendations[0]?.suggestedDesign) {
            setDraft({ ...rec.recommendations[0].suggestedDesign, sceneId: scene.id });
          }
        }
      }
      setAssets(assetPaths);
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [scene.id, scene.shot_design]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => {
      if (opener && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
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
  }, [onClose, saving]);

  const applyPatch = (patch: Partial<ShotDesign>, replaceAll = false) => {
    dirtyRef.current = true;
    setError('');
    setDraft((prev) => (replaceAll ? { sceneId: scene.id, ...patch } : { ...prev, ...patch, sceneId: scene.id }));
  };

  const persist = async (): Promise<ShotDesignSaveResponse | null> => {
    setSaving(true);
    setError('');
    try {
      const res = await put<ShotDesignSaveResponse>(`/api/shot-design/${encodeURIComponent(scene.id)}`, draft);
      onSaved();
      return res;
    } catch (err) {
      setError(errorText(err));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    const res = await persist();
    if (res) onClose();
  };

  const handleSaveAndRender = async () => {
    const res = await persist();
    if (!res) return;
    const tag = res.design.fxComponent
      ? `离线特效 ${res.design.fxComponent}`
      : res.design.patternId
        ? `镜头招式 ${res.design.patternId}`
        : `主体 ${res.design.subject ?? 'hero-callout'}`;
    const summary = `我已更新镜头 ${sceneNo}（${scene.id}）的可视化镜头设计（${tag}，运镜 ${res.design.cameraMove ?? 'static'}，节奏 ${res.design.pacingMood ?? 'crisp-explainer'}），保存在 production/shot-designs.json。请按这份镜头设计契约更新并重渲镜头 ${scene.id}。`;
    onRenderWithDesign(summary);
    onClose();
  };

  const handleClear = async () => {
    setSaving(true);
    setError('');
    try {
      await del(`/api/shot-design/${encodeURIComponent(scene.id)}`);
      onSaved();
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const ratio: ShotAspectRatio = recommend?.ratio ?? '16:9';
  const hasSaved = Boolean(scene.shot_design || recommend?.current);

  return (
    <div
      className="modal-backdrop sd-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}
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
              {scene.summary || scene.text || '不用从空白框手写画面描述：看图选招 + 4 步积木点选，0 Token 实时看效果'}
            </p>
          </div>
          <button type="button" className="ghost icon sd-close" onClick={onClose} aria-label="关闭镜头设计器">
            ×
          </button>
        </header>

        {error && (
          <p className="sd-error" role="alert">
            {error}
          </p>
        )}

        <div className="sd-workspace">
          <ShotPatternPicker
            sceneId={scene.id}
            design={draft}
            catalog={catalog}
            recommendations={recommend?.recommendations ?? []}
            brainstorm={recommend?.brainstorm ?? []}
            loading={loading}
            onApply={applyPatch}
          />
          <ShotBuildingBlocks design={draft} enums={catalog?.enums ?? null} assets={assets} onChange={applyPatch} />
          <ShotWireframeStage design={draft} defaultRatio={ratio} narration={scene.text || recommend?.narration} />
        </div>

        <footer className="sd-foot">
          <div className="sd-foot-left">
            {hasSaved && (
              <button type="button" className="ghost" disabled={saving} onClick={() => void handleClear()}>
                恢复 AI 自动
              </button>
            )}
          </div>
          <div className="sd-foot-right">
            <button type="button" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button type="button" disabled={saving} onClick={() => void handleSave()}>
              {saving ? '保存中…' : '保存镜头设计'}
            </button>
            <button
              type="button"
              className="primary"
              disabled={saving || Boolean(busy)}
              title={busy ? 'AI 正在工作，等当前轮次结束' : '保存并让导演按新设计重渲本镜头'}
              onClick={() => void handleSaveAndRender()}
            >
              保存并按此重渲本镜
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
