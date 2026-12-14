/**
 * Deterministic 3-option diverse Shot Brainstormer:
 * produces 3 maximally distinct visual directions for any scene:
 *   Option 1: Direct Visual / UI Focus
 *   Option 2: Structural Diagram / Comparison
 *   Option 3: High-Impact Cinematic / FX Metaphor
 */
import { listShotPatterns, type ShotAspectRatio, type ShotPattern, searchShotPatterns } from '../shotpatterns';
import { formatShotDesignCliCommand, renderAsciiWireframe } from './ascii';
import { defaultLayoutBlocksFor, SHOWCASE_FX_CATALOG, searchShowcaseFx } from './catalog';
import { buildDesignFromFx, buildDesignFromPattern, readSceneVisualContext, recommendShotDesigns } from './recommend';
import type { ShotBrainstormOption, ShotDesign, ShotRecommendResult, ShowcaseFxSpec } from './types';

function pickFirstUnusedPattern(
  query: string,
  categories: readonly string[],
  ratio: ShotAspectRatio,
  usedIds: ReadonlySet<string>,
): ShotPattern | undefined {
  for (const cat of categories) {
    const hits = searchShotPatterns(query, { category: cat, ratio, limit: 8 });
    const match = hits.find((h) => !usedIds.has(h.pattern.id));
    if (match) return match.pattern;
  }
  for (const cat of categories) {
    const fallback = listShotPatterns({ category: cat, ratio }).find((p) => !usedIds.has(p.id));
    if (fallback) return fallback;
  }
  return listShotPatterns({ ratio }).find((p) => !usedIds.has(p.id));
}

function pickUnusedFx(
  query: string,
  preferredIds: readonly string[],
  ratio: ShotAspectRatio,
  usedFx: ReadonlySet<string>,
): ShowcaseFxSpec {
  const hits = searchShowcaseFx(query, ratio).filter((h) => !usedFx.has(h.fx.id));
  const preferredHit = hits.find((h) => h.score >= 14 && preferredIds.includes(h.fx.id));
  if (preferredHit) return preferredHit.fx;
  if (hits.length > 0 && hits[0]!.score >= 22) return hits[0]!.fx;
  for (const id of preferredIds) {
    const spec = SHOWCASE_FX_CATALOG.find((f) => f.id === id && !usedFx.has(f.id));
    if (spec) return spec;
  }
  return SHOWCASE_FX_CATALOG.find((f) => !usedFx.has(f.id)) ?? SHOWCASE_FX_CATALOG[0]!;
}

/**
 * Deterministically generate 3 maximally distinct ready-to-apply ShotDesign proposals
 * for a scene so creators and CLI agents never face a blank text box.
 */
export function brainstormShotDesigns(
  projectDir: string,
  sceneId: string,
  opts: { ratio?: string; query?: string } = {},
): { ratio: ShotAspectRatio; narration: string; options: ShotBrainstormOption[] } {
  const ctx = readSceneVisualContext(projectDir, sceneId, opts.ratio, opts.query);
  const query = ctx.combinedQuery;
  const usedPatterns = new Set<string>();
  const usedFx = new Set<string>();

  // Option 1: Direct Visual / UI / Data Focus
  const pat1 = pickFirstUnusedPattern(query, ['ui-product', 'data-finance', 'ai-agents'], ctx.ratio, usedPatterns);
  let design1: ShotDesign;
  if (pat1) {
    usedPatterns.add(pat1.id);
    design1 = {
      ...buildDesignFromPattern(sceneId, pat1, ctx.ratio),
      subject: pat1.category === 'data-finance' ? 'data-chart' : 'ui-focus',
      cameraMove: 'focus-zoom',
      pacingMood: 'crisp-explainer',
      textDensity: 'minimal',
      transitionIn: 'match-cut',
    };
    design1.layoutBlocks = defaultLayoutBlocksFor(design1.subject!, ctx.ratio);
    design1.focusStart = { x: 0.06, y: 0.1, w: 0.88, h: 0.8 };
    design1.focusEnd = { x: 0.16, y: 0.2, w: 0.48, h: 0.48 };
  } else {
    const fx1 = pickUnusedFx(query, ['fisheye-focus', 'terminal-typer'], ctx.ratio, usedFx);
    usedFx.add(fx1.id);
    design1 = buildDesignFromFx(sceneId, fx1, ctx.ratio);
  }

  // Option 2: Structural Diagram / Comparison
  const pat2 = pickFirstUnusedPattern(
    query,
    ['algorithms-systems', 'storytelling-transitions', 'narrative-editorial'],
    ctx.ratio,
    usedPatterns,
  );
  let design2: ShotDesign;
  if (pat2) {
    usedPatterns.add(pat2.id);
    const subject2 =
      pat2.category === 'algorithms-systems'
        ? 'process-flow'
        : pat2.category === 'narrative-editorial'
          ? 'typography-card'
          : 'split-compare';
    design2 = {
      ...buildDesignFromPattern(sceneId, pat2, ctx.ratio),
      subject: subject2,
      cameraMove: subject2 === 'process-flow' ? 'pan-slide' : 'static',
      pacingMood: 'crisp-explainer',
      textDensity: 'balanced',
      transitionIn: 'smooth-evolve',
      layoutBlocks: defaultLayoutBlocksFor(subject2, ctx.ratio),
    };
  } else {
    design2 = {
      sceneId,
      subject: 'split-compare',
      cameraMove: 'static',
      pacingMood: 'crisp-explainer',
      textDensity: 'balanced',
      transitionIn: 'smooth-evolve',
      layoutBlocks: defaultLayoutBlocksFor('split-compare', ctx.ratio),
    };
  }

  // Option 3: High-Impact Cinematic / FX Metaphor
  const fx3 = pickUnusedFx(
    query,
    ['dolly-zoom-3d', 'spotlight-reveal', 'globe-arcs-3d', 'colorize-swirl', 'layered-25d', 'photo-ticker-3d'],
    ctx.ratio,
    usedFx,
  );
  usedFx.add(fx3.id);
  const design3: ShotDesign = {
    ...buildDesignFromFx(sceneId, fx3, ctx.ratio),
    pacingMood: fx3.id === 'colorize-swirl' || fx3.id === 'photo-ticker-3d' ? 'hypercut' : 'cinematic-breath',
  };

  const options: ShotBrainstormOption[] = [
    {
      index: 1,
      label: { zh: '方向一：直观聚焦 / 界面与指标直给', en: 'Option 1: Direct Visual & UI Focus' },
      angle: { zh: '少废话、局部特写放大，观众一眼看懂重点', en: 'Immediate clarity with focused zoom callouts' },
      rationale: {
        zh: `以 ${design1.patternId ?? design1.fxComponent} 为骨架，配合 focus-zoom 局部特写与干脆讲解节奏，降低理解门槛。`,
        en: `Anchors on ${design1.patternId ?? design1.fxComponent} with focus-zoom framing and crisp-explainer timing.`,
      },
      design: design1,
      asciiPreview: renderAsciiWireframe(design1, ctx.ratio),
      cliCommand: formatShotDesignCliCommand(design1),
    },
    {
      index: 2,
      label: { zh: '方向二：结构拆解 / 流程与对比图解', en: 'Option 2: Structural Diagram & Comparison' },
      angle: {
        zh: '把抽象逻辑拆成清晰节点或左右反差，稳重耐看',
        en: 'Clear multi-step flow or side-by-side comparison',
      },
      rationale: {
        zh: `采用 ${design2.patternId ?? design2.subject} 结构化版式，图文均衡排布，让因果关系或优劣对比一目了然。`,
        en: `Uses ${design2.patternId ?? design2.subject} with balanced copy density to clarify structure and contrast.`,
      },
      design: design2,
      asciiPreview: renderAsciiWireframe(design2, ctx.ratio),
      cliCommand: formatShotDesignCliCommand(design2),
    },
    {
      index: 3,
      label: { zh: '方向三：电影感特效隐喻 / 高记忆点视觉', en: 'Option 3: High-Impact Cinematic FX Metaphor' },
      angle: {
        zh: '用离线特效组件与纵深运镜制造视觉高潮与记忆锚点',
        en: 'Offline showcase-fx + spatial camera move for memorable punch',
      },
      rationale: {
        zh: `选用离线特效 ${fx3.title.zh}（${fx3.id}）搭配 ${design3.cameraMove} 运镜，把关键转折做成全场记忆点。`,
        en: `Pairs offline ${fx3.title.en} (${fx3.id}) with ${design3.cameraMove} motion for dramatic visual impact.`,
      },
      design: design3,
      asciiPreview: renderAsciiWireframe(design3, ctx.ratio),
      cliCommand: formatShotDesignCliCommand(design3),
    },
  ];

  return { ratio: ctx.ratio, narration: ctx.narration, options };
}

/** Combined recommendation + 3-option brainstorm payload for Studio `/api/shot-design/recommend`. */
export function buildShotRecommendResult(
  projectDir: string,
  sceneId: string,
  opts: { top?: number; ratio?: string; query?: string } = {},
): ShotRecommendResult {
  const { context, recommendations } = recommendShotDesigns(projectDir, sceneId, opts);
  const { options } = brainstormShotDesigns(projectDir, sceneId, {
    ratio: context.ratio,
    query: opts.query,
  });
  return {
    sceneId,
    ratio: context.ratio,
    narration: context.narration,
    queryUsed: context.combinedQuery,
    recommendations,
    brainstorm: options,
  };
}
