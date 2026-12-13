import { useMemo, useState } from 'react';
import type {
  CatalogFxItem,
  CatalogPatternItem,
  ShotBrainstormOption,
  ShotDesign,
  ShotDesignCatalogResponse,
  ShotRecommendationItem,
} from '../../types';
import { fallbackBlocksFor, MiniWireframeThumb } from './ShotWireframePreview';

interface Props {
  sceneId: string;
  design: ShotDesign;
  catalog: ShotDesignCatalogResponse | null;
  recommendations: ShotRecommendationItem[];
  brainstorm: ShotBrainstormOption[];
  loading: boolean;
  onApply: (patch: Partial<ShotDesign>, replaceAll?: boolean) => void;
}

/**
 * Visual Pattern & FX Picker ("看图选招"):
 * - Top 3 diverse brainstorm directions (1-click apply)
 * - Auto-ranked recommendations matched to the scene's narration
 * - Full searchable & category-filterable 67 shotpatterns + 10 showcase-fx gallery
 */
export function ShotPatternPicker({ sceneId, design, catalog, recommendations, brainstorm, loading, onApply }: Props) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'recommended' | 'all' | 'showcase-fx' | string>('recommended');

  const q = query.trim().toLowerCase();

  const filteredFx = useMemo(() => {
    const list = catalog?.fx ?? [];
    if (!q) return list;
    return list.filter(
      (f) =>
        f.id.toLowerCase().includes(q) ||
        f.title.zh.toLowerCase().includes(q) ||
        f.title.en.toLowerCase().includes(q) ||
        f.summary.zh.toLowerCase().includes(q) ||
        f.intents.some((i) => i.toLowerCase().includes(q)),
    );
  }, [catalog, q]);

  const filteredPatterns = useMemo(() => {
    const list = catalog?.patterns ?? [];
    return list.filter((p) => {
      if (category !== 'all' && category !== 'recommended' && category !== 'showcase-fx' && p.category !== category) {
        return false;
      }
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        p.title.zh.toLowerCase().includes(q) ||
        p.title.en.toLowerCase().includes(q) ||
        p.summary.zh.toLowerCase().includes(q) ||
        p.intents.some((i) => i.toLowerCase().includes(q))
      );
    });
  }, [catalog, category, q]);

  const pickPattern = (pat: CatalogPatternItem) => {
    onApply({
      patternId: pat.id,
      fxComponent: undefined,
      subject: pat.defaultSubject,
      layoutBlocks: fallbackBlocksFor(pat.defaultSubject, false),
    });
  };

  const pickFx = (fx: CatalogFxItem) => {
    onApply({
      fxComponent: fx.id,
      patternId: undefined,
      subject: fx.defaultSubject,
      cameraMove: fx.defaultCamera,
      pacingMood: fx.defaultMood,
      textDensity: fx.defaultDensity,
      transitionIn: fx.defaultTransition,
      layoutBlocks: fallbackBlocksFor(fx.defaultSubject, false),
      focusStart: fx.defaultCamera === 'focus-zoom' ? { x: 0.08, y: 0.12, w: 0.84, h: 0.76 } : undefined,
      focusEnd: fx.defaultCamera === 'focus-zoom' ? { x: 0.2, y: 0.24, w: 0.44, h: 0.44 } : undefined,
    });
  };

  const showRecommended = category === 'recommended' && !q;
  const showFxSection = category === 'showcase-fx' || category === 'all' || (Boolean(q) && category === 'recommended');
  const showPatternsSection = category !== 'showcase-fx' && (!showRecommended || Boolean(q));

  return (
    <section className="sd-picker-pane" aria-label="看图选招">
      <div className="sd-section-head">
        <h4>看图选招</h4>
        <span className="sd-muted">
          {catalog ? `${catalog.totalPatterns} 招式 + ${catalog.totalFx} 特效` : '加载目录…'}
        </span>
      </div>

      {brainstorm.length > 0 && (
        <div className="sd-brainstorm-strip" role="group" aria-label="3 套快速构思方向">
          {brainstorm.map((opt) => (
            <button
              key={opt.index}
              type="button"
              className="sd-idea-btn"
              onClick={() => onApply({ ...opt.design, sceneId }, true)}
              title={opt.rationale.zh}
            >
              <strong>方向 {opt.index}</strong>
              <span>{opt.label.zh.replace(/^方向[一二三]：/, '')}</span>
            </button>
          ))}
        </div>
      )}

      <div className="sd-search-row">
        <input
          type="search"
          className="sd-search"
          placeholder="搜索 67 招式 + 10 特效：对比、终端、K线、3D、聚焦…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="搜索视觉招式与特效"
        />
      </div>

      <div className="sd-cat-bar" role="tablist" aria-label="招式分类">
        <button
          type="button"
          role="tab"
          aria-selected={category === 'recommended'}
          className={`sd-cat-chip${category === 'recommended' ? ' on' : ''}`}
          onClick={() => setCategory('recommended')}
        >
          智能推荐
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={category === 'showcase-fx'}
          className={`sd-cat-chip${category === 'showcase-fx' ? ' on' : ''}`}
          onClick={() => setCategory('showcase-fx')}
        >
          离线特效 ({catalog?.totalFx ?? 10})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={category === 'all'}
          className={`sd-cat-chip${category === 'all' ? ' on' : ''}`}
          onClick={() => setCategory('all')}
        >
          全部 ({(catalog?.totalPatterns ?? 0) + (catalog?.totalFx ?? 0)})
        </button>
        {(catalog?.categories ?? []).map((cat) => (
          <button
            key={cat.id}
            type="button"
            role="tab"
            aria-selected={category === cat.id}
            className={`sd-cat-chip${category === cat.id ? ' on' : ''}`}
            onClick={() => setCategory(cat.id)}
          >
            {cat.title.zh}
          </button>
        ))}
      </div>

      <div className="sd-card-scroll">
        {loading && recommendations.length === 0 && <p className="sd-empty">正在按本镜口播匹配最佳视觉招式…</p>}

        {showRecommended && recommendations.length > 0 && (
          <div className="sd-card-grid">
            {recommendations.map((rec) => {
              const selected =
                (rec.patternId && design.patternId === rec.patternId) ||
                (rec.fxComponent && design.fxComponent === rec.fxComponent);
              return (
                <button
                  key={`${rec.kind}:${rec.id}`}
                  type="button"
                  className={`sd-visual-card${selected ? ' selected' : ''}`}
                  data-pattern-card={rec.id}
                  onClick={() => onApply({ ...rec.suggestedDesign, sceneId }, true)}
                >
                  <MiniWireframeThumb
                    subject={rec.suggestedDesign.subject ?? 'hero-callout'}
                    isFx={rec.kind === 'fx'}
                  />
                  <div className="sd-card-body">
                    <div className="sd-card-top">
                      <strong>{rec.title.zh}</strong>
                      <span className={`sd-kind-tag${rec.kind === 'fx' ? ' fx' : ''}`}>
                        {rec.kind === 'fx' ? 'FX' : '招式'}
                      </span>
                    </div>
                    <span className="sd-card-desc">{rec.rationale.zh}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {showFxSection && filteredFx.length > 0 && (
          <>
            <h5 className="sd-group-label">离线特效组件（Showcase FX · {filteredFx.length}）</h5>
            <div className="sd-card-grid">
              {filteredFx.map((fx) => {
                const selected = design.fxComponent === fx.id;
                return (
                  <button
                    key={fx.id}
                    type="button"
                    className={`sd-visual-card${selected ? ' selected' : ''}`}
                    data-fx-card={fx.id}
                    onClick={() => pickFx(fx)}
                  >
                    <MiniWireframeThumb subject={fx.defaultSubject} isFx />
                    <div className="sd-card-body">
                      <div className="sd-card-top">
                        <strong>{fx.title.zh}</strong>
                        <span className="sd-kind-tag fx">{fx.needsThree ? '3D FX' : 'FX'}</span>
                      </div>
                      <span className="sd-card-desc">{fx.summary.zh}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </>
        )}

        {showPatternsSection && filteredPatterns.length > 0 && (
          <>
            <h5 className="sd-group-label">确定性镜头模式（{filteredPatterns.length}）</h5>
            <div className="sd-card-grid">
              {filteredPatterns.map((pat) => {
                const selected = design.patternId === pat.id;
                return (
                  <button
                    key={pat.id}
                    type="button"
                    className={`sd-visual-card${selected ? ' selected' : ''}`}
                    data-pattern-card={pat.id}
                    onClick={() => pickPattern(pat)}
                  >
                    <MiniWireframeThumb subject={pat.defaultSubject} />
                    <div className="sd-card-body">
                      <div className="sd-card-top">
                        <strong>{pat.title.zh}</strong>
                        <span className="sd-kind-tag">{pat.renderTech}</span>
                      </div>
                      <span className="sd-card-desc">{pat.summary.zh}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </>
        )}

        {!loading && !showRecommended && filteredFx.length === 0 && filteredPatterns.length === 0 && (
          <p className="sd-empty">没有匹配「{query}」的招式或特效，试试更简短的关键词。</p>
        )}
      </div>
    </section>
  );
}
