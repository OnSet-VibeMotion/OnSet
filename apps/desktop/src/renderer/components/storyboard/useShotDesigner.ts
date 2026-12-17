import { useEffect, useRef, useState } from 'react';
import { api, del, errorText, post, put } from '../../api';
import type {
  ShotBrainstormOption,
  ShotDesign,
  ShotDesignCatalogResponse,
  ShotDesignRecommendResponse,
  ShotDesignSaveResponse,
  ShotPreviewRenderResponse,
  ShotPreviewVideoInfo,
  ShotSketchUploadResponse,
  StoryboardScene,
} from '../../types';
import { exportSketchPngDataUrl, loadSketchImage, type SketchStroke } from './blockout-helpers';

/**
 * State & persistence hook for ShotDesignerDialog:
 * - Loads catalog, scene recommendations, existing sketch URL, and project assets with dirty-state guard
 * - Handles atomic sketch PNG upload / deletion alongside ShotDesign PUT save
 * - Triggers isolated half-res `--preview` render (`POST /api/shot-design/:sceneId/preview-render`)
 */
export function useShotDesigner(
  scene: StoryboardScene,
  sceneNo: string,
  onSaved: () => void,
  onRenderWithDesign: (text: string) => void,
  onClose: () => void,
) {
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
  const [ratio, setRatio] = useState<'16:9' | '9:16' | '3:4'>('16:9');
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);

  const [catalog, setCatalog] = useState<ShotDesignCatalogResponse | null>(null);
  const [recommend, setRecommend] = useState<ShotDesignRecommendResponse | null>(null);
  const [assets, setAssets] = useState<string[]>([]);
  const [existingSketchUrl, setExistingSketchUrl] = useState<string | null>(
    scene.shot_design?.sketchPath ? `/api/shot-design/${encodeURIComponent(scene.id)}/sketch` : null,
  );
  const [strokes, setStrokes] = useState<SketchStroke[]>([]);
  const [sketchCleared, setSketchCleared] = useState(false);

  const [hasHtml, setHasHtml] = useState(Boolean(scene.has_html));
  const [previewVideo, setPreviewVideo] = useState<ShotPreviewVideoInfo | null>(null);
  const [previewRendering, setPreviewRendering] = useState(false);
  const [previewError, setPreviewError] = useState('');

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
        setRatio(rec.ratio === '9:16' || rec.ratio === '3:4' ? rec.ratio : '16:9');
        if (rec.sketchUrl !== undefined) setExistingSketchUrl(rec.sketchUrl);
        if (rec.hasHtml !== undefined) setHasHtml(rec.hasHtml);
        if (rec.previewVideo) setPreviewVideo(rec.previewVideo);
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

  const applyPatch = (patch: Partial<ShotDesign>, replaceAll = false) => {
    if (savingRef.current) return;
    dirtyRef.current = true;
    setError('');
    setDraft((prev) => {
      if (replaceAll) {
        const preservedSketch = prev.sketchPath && !sketchCleared ? { sketchPath: prev.sketchPath } : {};
        return { sceneId: scene.id, ...preservedSketch, ...patch };
      }
      return { ...prev, ...patch, sceneId: scene.id };
    });
  };

  const handleStrokesChange = (next: SketchStroke[]) => {
    if (savingRef.current) return;
    dirtyRef.current = true;
    setStrokes(next);
  };

  const handleClearSketch = () => {
    if (savingRef.current) return;
    dirtyRef.current = true;
    setStrokes([]);
    setSketchCleared(true);
    setDraft((prev) => ({ ...prev, sketchPath: undefined }));
  };

  const handleAdoptBrainstorm = (opt: ShotBrainstormOption) => {
    applyPatch({ ...opt.design, sceneId: scene.id }, true);
  };

  const persist = async (): Promise<ShotDesignSaveResponse | null> => {
    if (savingRef.current) return null;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      let nextDraft: ShotDesign = { ...draft, sceneId: scene.id };
      const encodedId = encodeURIComponent(scene.id);
      const strokesSnapshot = strokes;

      if (strokesSnapshot.length > 0) {
        const exportW = ratio === '9:16' ? 360 : ratio === '3:4' ? 480 : 640;
        const exportH = ratio === '16:9' ? 360 : 640;
        const baseImage = existingSketchUrl && !sketchCleared ? await loadSketchImage(existingSketchUrl) : null;
        const dataUrl = exportSketchPngDataUrl(exportW, exportH, strokesSnapshot, baseImage);
        const uploaded = await post<ShotSketchUploadResponse>(`/api/shot-design/${encodedId}/sketch`, { dataUrl });
        nextDraft = { ...nextDraft, sketchPath: uploaded.sketchPath };
        setDraft((prev) => ({ ...prev, sketchPath: uploaded.sketchPath }));
        setExistingSketchUrl(uploaded.url);
        setStrokes([]);
        setSketchCleared(false);
      } else if (sketchCleared) {
        if (existingSketchUrl || scene.shot_design?.sketchPath || recommend?.current?.sketchPath) {
          await del(`/api/shot-design/${encodedId}/sketch`);
        }
        nextDraft = { ...nextDraft, sketchPath: undefined };
        setDraft((prev) => ({ ...prev, sketchPath: undefined }));
        setExistingSketchUrl(null);
      }

      const res = await put<ShotDesignSaveResponse>(`/api/shot-design/${encodedId}`, nextDraft);
      onSaved();
      return res;
    } catch (err) {
      setError(errorText(err));
      return null;
    } finally {
      savingRef.current = false;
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
    const sketchHint = res.design.sketchPath ? `，并附带空间草图 ${res.design.sketchPath}` : '';
    const summary = `我已更新镜头 ${sceneNo}（${scene.id}）的可视化镜头设计（${tag}，运镜 ${res.design.cameraMove ?? 'static'}，节奏 ${res.design.pacingMood ?? 'crisp-explainer'}${sketchHint}），保存在 production/shot-designs.json。请按这份镜头设计契约更新并重渲镜头 ${scene.id}。`;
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

  const handlePreviewRender = async () => {
    setPreviewRendering(true);
    setPreviewError('');
    try {
      const res = await post<ShotPreviewRenderResponse>(
        `/api/shot-design/${encodeURIComponent(scene.id)}/preview-render`,
        {},
      );
      setHasHtml(true);
      setPreviewVideo({
        previewPath: res.previewPath,
        url: res.url,
        width: res.width,
        height: res.height,
        durationSec: res.durationSec,
        elapsedMs: res.elapsedMs,
      });
    } catch (err) {
      setPreviewError(errorText(err));
    } finally {
      setPreviewRendering(false);
    }
  };

  return {
    draft,
    ratio,
    setRatio,
    catalog,
    recommend,
    assets,
    existingSketchUrl,
    strokes,
    sketchCleared,
    hasHtml,
    previewVideo,
    previewRendering,
    previewError,
    loading,
    saving,
    error,
    applyPatch,
    handleStrokesChange,
    handleClearSketch,
    handleAdoptBrainstorm,
    handleSave,
    handleSaveAndRender,
    handleClear,
    handlePreviewRender,
  };
}
