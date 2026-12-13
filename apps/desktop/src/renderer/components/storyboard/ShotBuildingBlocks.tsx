import type {
  CameraMove,
  EnumOptionMeta,
  PacingMood,
  ShotDesign,
  ShotDesignCatalogResponse,
  ShotSubject,
  TextDensity,
  TransitionIn,
} from '../../types';
import { fallbackBlocksFor } from './ShotWireframePreview';

interface Props {
  design: ShotDesign;
  enums: ShotDesignCatalogResponse['enums'] | null;
  assets: string[];
  onChange: (patch: Partial<ShotDesign>) => void;
}

const DEFAULT_SUBJECTS: EnumOptionMeta<ShotSubject>[] = [
  {
    id: 'hero-callout',
    label: { zh: '主角大特写', en: 'Hero Callout' },
    description: { zh: '单核心主体居中配标注', en: 'Single hero with callout' },
  },
  {
    id: 'split-compare',
    label: { zh: '左右/上下对比', en: 'Split Compare' },
    description: { zh: 'A/B 前后反差一眼分明', en: 'Side-by-side comparison' },
  },
  {
    id: 'process-flow',
    label: { zh: '步骤流程图', en: 'Process Flow' },
    description: { zh: '多步节点箭头串联', en: 'Multi-step flow' },
  },
  {
    id: 'data-chart',
    label: { zh: '数据图表', en: 'Data Chart' },
    description: { zh: '指标大数字与趋势图', en: 'KPI & charts' },
  },
  {
    id: 'ui-focus',
    label: { zh: '界面实操聚焦', en: 'UI Focus' },
    description: { zh: '产品截图或终端局部放大', en: 'UI/terminal focus' },
  },
  {
    id: 'scene-3d',
    label: { zh: '3D 空间镜头', en: '3D Scene' },
    description: { zh: '地球航线或立体纵深', en: '3D perspective stage' },
  },
  {
    id: 'layered-25d',
    label: { zh: '2.5D 分层视差', en: 'Layered 2.5D' },
    description: { zh: '前中后三层轻盈景深', en: 'Multi-plane depth' },
  },
  {
    id: 'typography-card',
    label: { zh: '大字观点卡', en: 'Typography Card' },
    description: { zh: '核心金句大标题撑场', en: 'Kinetic headline card' },
  },
];

const DEFAULT_CAMERAS: EnumOptionMeta<CameraMove>[] = [
  {
    id: 'static',
    label: { zh: '稳机定拍', en: 'Static' },
    description: { zh: '机位不动，靠元素编舞', en: 'Locked camera' },
  },
  {
    id: 'push-in',
    label: { zh: '缓慢推进', en: 'Push-In' },
    description: { zh: '靠近主角强化重点', en: 'Smooth push-in' },
  },
  {
    id: 'pull-out',
    label: { zh: '拉远揭示', en: 'Pull-Out' },
    description: { zh: '从局部亮出全局结构', en: 'Reveal full context' },
  },
  {
    id: 'focus-zoom',
    label: { zh: '局部特写缩放', en: 'Focus Zoom' },
    description: { zh: '放大锁定关键局部', en: 'Zoom to detail box' },
  },
  {
    id: 'orbit',
    label: { zh: '环绕巡航', en: 'Orbit' },
    description: { zh: '弧线环绕 3D 主体', en: 'Arc camera orbit' },
  },
  {
    id: 'pan-slide',
    label: { zh: '横向平移', en: 'Pan Slide' },
    description: { zh: '扫过时间轴与步骤', en: 'Lateral pan' },
  },
  {
    id: 'dolly-zoom',
    label: { zh: '希区柯克变焦', en: 'Dolly Zoom' },
    description: { zh: '主体稳住、背景骤缩', en: 'Vertigo dolly zoom' },
  },
];

const DEFAULT_MOODS: EnumOptionMeta<PacingMood>[] = [
  {
    id: 'crisp-explainer',
    label: { zh: '干脆讲解', en: 'Crisp Explainer' },
    description: { zh: 'snappyOut · 55ms 交错 · 清晰利落', en: 'Snappy explainer' },
  },
  {
    id: 'hypercut',
    label: { zh: '高能快切', en: 'Hypercut' },
    description: { zh: 'drawerOut · 35ms 交错 · 节奏紧凑', en: 'High-energy punchy cuts' },
  },
  {
    id: 'cinematic-breath',
    label: { zh: '电影呼吸感', en: 'Cinematic Breath' },
    description: { zh: 'smoothInOut · 85ms · 稳重留白', en: 'Deliberate breathing holds' },
  },
  {
    id: 'playful-spring',
    label: { zh: '轻快微弹', en: 'Playful Spring' },
    description: { zh: 'spring · 1.08x 回弹 · 生动亲和', en: 'Elastic playful settle' },
  },
];

const DEFAULT_DENSITIES: EnumOptionMeta<TextDensity>[] = [
  {
    id: 'none',
    label: { zh: '纯画面无字', en: 'Visual Only' },
    description: { zh: '不放额外文字，全靠画面与字幕', en: 'No on-screen copy' },
  },
  {
    id: 'minimal',
    label: { zh: '极简关键词', en: 'Minimal' },
    description: { zh: '1 句短标题或 2-3 个数字标签', en: 'Short title or tags' },
  },
  {
    id: 'balanced',
    label: { zh: '图文均衡', en: 'Balanced' },
    description: { zh: '主视觉 + 短标题 + 精简要点', en: 'Hero + title + bullets' },
  },
];

const DEFAULT_TRANSITIONS: EnumOptionMeta<TransitionIn>[] = [
  { id: 'auto', label: { zh: '自动衔接', en: 'Auto' }, description: { zh: '按前后镜头上下文决定', en: 'Auto match' } },
  {
    id: 'match-cut',
    label: { zh: '匹配剪辑', en: 'Match Cut' },
    description: { zh: '延续上一镜主体变形入场', en: 'Morph shared geometry' },
  },
  {
    id: 'smooth-evolve',
    label: { zh: '平滑演进', en: 'Smooth Evolve' },
    description: { zh: '柔和展开、无硬跳变', en: 'Gentle layered reveal' },
  },
  {
    id: 'hard-cut',
    label: { zh: '利落硬切', en: 'Hard Cut' },
    description: { zh: '第 0 帧满画幅定格切入', en: 'Crisp direct cut' },
  },
  {
    id: 'wipe-pan',
    label: { zh: '横扫推进', en: 'Wipe Pan' },
    description: { zh: '方向性甩镜横扫带入', en: 'Directional whip-pan' },
  },
  {
    id: 'swirl-colorize',
    label: { zh: '旋涡染色', en: 'Swirl Colorize' },
    description: { zh: '单色经旋涡点亮为全彩', en: 'Colorize swirl reveal' },
  },
];

/**
 * 4-Step Visual Building Blocks ("4 步积木点选"):
 * ① Subject / Hero Visual (+ reference assets)
 * ② Camera Motion
 * ③ Pacing & Mood (Disney 12 parameters)
 * ④ Text Density & Transition + optional short notes
 */
export function ShotBuildingBlocks({ design, enums, assets, onChange }: Props) {
  const subjects = enums?.subjects ?? DEFAULT_SUBJECTS;
  const cameras = enums?.cameraMoves ?? DEFAULT_CAMERAS;
  const moods = enums?.pacingMoods ?? DEFAULT_MOODS;
  const densities = enums?.textDensities ?? DEFAULT_DENSITIES;
  const transitions = enums?.transitionsIn ?? DEFAULT_TRANSITIONS;
  const selectedRefs = new Set(design.referenceAssets ?? []);

  const toggleAsset = (rel: string) => {
    const next = new Set(selectedRefs);
    if (next.has(rel)) next.delete(rel);
    else next.add(rel);
    onChange({ referenceAssets: next.size > 0 ? [...next] : undefined });
  };

  return (
    <section className="sd-blocks-pane" aria-label="4 步积木点选">
      <div className="sd-step-group">
        <header className="sd-step-head">
          <span className="sd-step-no">①</span>
          <strong>画面主角（放什么）</strong>
        </header>
        <div className="sd-choice-grid two-col" role="radiogroup" aria-label="画面主角">
          {subjects.map((opt) => {
            const active = (design.subject ?? 'hero-callout') === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`sd-choice-pill${active ? ' on' : ''}`}
                onClick={() =>
                  onChange({
                    subject: opt.id,
                    layoutBlocks: fallbackBlocksFor(opt.id, false),
                  })
                }
                title={opt.description.zh}
              >
                <span className="sd-choice-title">{opt.label.zh}</span>
                <span className="sd-choice-sub">{opt.description.zh}</span>
              </button>
            );
          })}
        </div>
        {assets.length > 0 && (
          <div className="sd-assets-picker">
            <span className="sd-sub-label">附带项目素材（可选）：</span>
            <div className="sd-asset-chips">
              {assets.slice(0, 12).map((rel) => {
                const picked = selectedRefs.has(rel);
                const short = rel.split('/').pop() ?? rel;
                return (
                  <button
                    key={rel}
                    type="button"
                    className={`sd-mini-chip${picked ? ' on' : ''}`}
                    onClick={() => toggleAsset(rel)}
                    title={rel}
                  >
                    {picked ? '✓ ' : '+ '}
                    {short}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="sd-step-group">
        <header className="sd-step-head">
          <span className="sd-step-no">②</span>
          <strong>运镜方式（镜头怎么动）</strong>
        </header>
        <div className="sd-choice-grid compact" role="radiogroup" aria-label="运镜方式">
          {cameras.map((opt) => {
            const active = (design.cameraMove ?? 'static') === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`sd-choice-pill${active ? ' on' : ''}`}
                onClick={() =>
                  onChange({
                    cameraMove: opt.id,
                    focusStart: opt.id === 'focus-zoom' ? { x: 0.08, y: 0.12, w: 0.84, h: 0.76 } : design.focusStart,
                    focusEnd: opt.id === 'focus-zoom' ? { x: 0.2, y: 0.22, w: 0.48, h: 0.48 } : design.focusEnd,
                  })
                }
                title={opt.description.zh}
              >
                <span className="sd-choice-title">{opt.label.zh}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="sd-step-group">
        <header className="sd-step-head">
          <span className="sd-step-no">③</span>
          <strong>节奏与情绪（Disney 12 节奏参数）</strong>
        </header>
        <div className="sd-choice-grid two-col" role="radiogroup" aria-label="节奏与情绪">
          {moods.map((opt) => {
            const active = (design.pacingMood ?? 'crisp-explainer') === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`sd-choice-pill${active ? ' on' : ''}`}
                onClick={() => onChange({ pacingMood: opt.id })}
              >
                <span className="sd-choice-title">{opt.label.zh}</span>
                <span className="sd-choice-sub">{opt.description.zh}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="sd-step-group">
        <header className="sd-step-head">
          <span className="sd-step-no">④</span>
          <strong>画面字量与入场转场</strong>
        </header>
        <div className="sd-choice-grid three-col" role="radiogroup" aria-label="画面字量">
          {densities.map((opt) => {
            const active = (design.textDensity ?? 'minimal') === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`sd-choice-pill${active ? ' on' : ''}`}
                onClick={() => onChange({ textDensity: opt.id })}
                title={opt.description.zh}
              >
                <span className="sd-choice-title">{opt.label.zh}</span>
              </button>
            );
          })}
        </div>
        <div className="sd-choice-grid compact mt-sm" role="radiogroup" aria-label="入场转场">
          {transitions.map((opt) => {
            const active = (design.transitionIn ?? 'auto') === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`sd-choice-pill${active ? ' on' : ''}`}
                onClick={() => onChange({ transitionIn: opt.id })}
                title={opt.description.zh}
              >
                <span className="sd-choice-title">{opt.label.zh}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="sd-step-group">
        <label className="sd-note-label" htmlFor="sd-notes-input">
          补充说明（可选，不填也能直接出片）
        </label>
        <input
          id="sd-notes-input"
          className="sd-note-input"
          type="text"
          maxLength={600}
          placeholder="例如：右上角高亮 3.4x 性能对比数字，保留足够留白"
          value={design.notes ?? ''}
          onChange={(e) => onChange({ notes: e.target.value || undefined })}
        />
      </div>
    </section>
  );
}
