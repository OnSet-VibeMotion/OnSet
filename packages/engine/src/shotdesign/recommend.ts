/**
 * Narration-driven automatic visual recommender combining OnSet's 67 deterministic
 * Shot Patterns and 10 offline Showcase FX components.
 */
import fs from 'node:fs';
import path from 'node:path';
import { goTrimSpace } from '../gofmt';
import { compareBytes } from '../gojson';
import { normalizeRatio, type ShotAspectRatio, type ShotPattern, searchShotPatterns } from '../shotpatterns';
import { formatShotDesignCliCommand, renderAsciiWireframe } from './ascii';
import { defaultLayoutBlocksFor, inferSubjectForPattern, searchShowcaseFx } from './catalog';
import type {
  CameraMove,
  PacingMood,
  ShotDesign,
  ShotRecommendation,
  ShowcaseFxSpec,
  TextDensity,
  TransitionIn,
} from './types';

export interface SceneVisualContext {
  sceneId: string;
  ratio: ShotAspectRatio;
  narration: string;
  summary: string;
  visualRole: string;
  promptSnippet: string;
  combinedQuery: string;
}

function readJsonSafe(file: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(file)) return null;
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function detectProjectRatio(projectDir: string): ShotAspectRatio {
  try {
    const frameFile = path.join(projectDir, 'frame.md');
    if (!fs.existsSync(frameFile)) return '16:9';
    const text = fs.readFileSync(frameFile, 'utf8');
    const wMatch = /width_px:\s*(\d+)/.exec(text);
    const hMatch = /height_px:\s*(\d+)/.exec(text);
    if (wMatch && hMatch) {
      const w = Number(wMatch[1]);
      const h = Number(hMatch[1]);
      if (w > 0 && h > 0) {
        const r = w / h;
        if (Math.abs(r - 16 / 9) < 0.15) return '16:9';
        if (Math.abs(r - 9 / 16) < 0.1) return '9:16';
        if (Math.abs(r - 3 / 4) < 0.1) return '3:4';
        if (Math.abs(r - 1) < 0.1) return '1:1';
        return w >= h ? '16:9' : '9:16';
      }
    }
  } catch {
    // Fallback cleanly to 16:9
  }
  return '16:9';
}

/** Read narration, brief, summary, visual_role, and canvas ratio for a scene from project files. */
export function readSceneVisualContext(
  projectDir: string,
  sceneId: string,
  ratioOverride?: string,
  queryOverride?: string,
): SceneVisualContext {
  const ratio = (ratioOverride ? normalizeRatio(ratioOverride) : null) ?? detectProjectRatio(projectDir);
  let narration = '';
  let summary = '';
  let visualRole = '';
  let promptSnippet = '';
  let sceneDir = path.join(projectDir, 'scenes', sceneId);

  const plan = readJsonSafe(path.join(projectDir, 'production', 'scene-plan.json'));
  if (plan && Array.isArray(plan.scenes)) {
    const entry = plan.scenes.find(
      (item) => item && typeof item === 'object' && (item as Record<string, unknown>).id === sceneId,
    ) as Record<string, unknown> | undefined;
    if (entry) {
      if (typeof entry.summary === 'string') summary = goTrimSpace(entry.summary);
      if (typeof entry.visual_role === 'string') visualRole = goTrimSpace(entry.visual_role);
      if (typeof entry.dir === 'string' && !path.isAbsolute(entry.dir) && !entry.dir.includes('..')) {
        sceneDir = path.join(projectDir, entry.dir);
      }
    }
  }

  const launchSb = readJsonSafe(path.join(projectDir, 'production', 'launch', 'storyboard.json'));
  if (launchSb && Array.isArray(launchSb.shots)) {
    const shot = launchSb.shots.find(
      (item) => item && typeof item === 'object' && (item as Record<string, unknown>).id === sceneId,
    ) as Record<string, unknown> | undefined;
    if (shot) {
      if (!summary && typeof shot.headline === 'string') summary = goTrimSpace(shot.headline);
      if (!narration && typeof shot.voiceover === 'string') narration = goTrimSpace(shot.voiceover);
      if (!promptSnippet && typeof shot.visual_direction === 'string')
        promptSnippet = goTrimSpace(shot.visual_direction);
      if (!visualRole && typeof shot.act === 'string') visualRole = goTrimSpace(shot.act);
    }
  }

  const sceneJson = readJsonSafe(path.join(sceneDir, 'scene.json'));
  if (sceneJson && typeof sceneJson.text === 'string' && goTrimSpace(sceneJson.text)) {
    narration = goTrimSpace(sceneJson.text);
  }

  try {
    const promptPath = path.join(sceneDir, 'prompt.md');
    if (fs.existsSync(promptPath)) {
      const content = goTrimSpace(fs.readFileSync(promptPath, 'utf8'));
      if (content) promptSnippet = content.slice(0, 320);
    }
  } catch {
    // Ignore missing prompt.md
  }

  const explicit = goTrimSpace(queryOverride ?? '');
  const combinedParts = explicit ? [explicit, summary, narration] : [summary, visualRole, narration, promptSnippet];
  const combinedQuery = goTrimSpace(combinedParts.filter(Boolean).join(' '));

  return {
    sceneId,
    ratio,
    narration: narration || summary || explicit,
    summary,
    visualRole,
    promptSnippet,
    combinedQuery,
  };
}

function inferCameraForPattern(pattern: ShotPattern): CameraMove {
  if (pattern.renderTech === 'threejs') return 'orbit';
  if (pattern.id.includes('zoom') || pattern.id.includes('focus') || pattern.id.includes('cursor')) return 'focus-zoom';
  if (pattern.id.includes('timeline') || pattern.id.includes('pipeline') || pattern.id.includes('pan'))
    return 'pan-slide';
  if (pattern.category === 'narrative-editorial') return 'push-in';
  if (pattern.category === 'storytelling-transitions') return 'pull-out';
  return 'static';
}

function inferMoodForPattern(pattern: ShotPattern): PacingMood {
  if (pattern.motionTokens.staggerMs <= 45) return 'hypercut';
  if (pattern.motionTokens.easing.includes('spring')) return 'playful-spring';
  if (pattern.motionTokens.easing === 'smoothInOut') return 'cinematic-breath';
  return 'crisp-explainer';
}

function inferDensityForPattern(pattern: ShotPattern): TextDensity {
  if (pattern.category === 'narrative-editorial') return 'balanced';
  if (pattern.category === 'storytelling-transitions' || pattern.renderTech === 'threejs') return 'minimal';
  return 'minimal';
}

function inferTransitionForPattern(pattern: ShotPattern): TransitionIn {
  if (pattern.id.includes('match')) return 'match-cut';
  if (pattern.id.includes('whip') || pattern.id.includes('wipe')) return 'wipe-pan';
  if (pattern.category === 'storytelling-transitions') return 'smooth-evolve';
  return 'auto';
}

export function buildDesignFromPattern(sceneId: string, pattern: ShotPattern, ratio: ShotAspectRatio): ShotDesign {
  const subject = inferSubjectForPattern(pattern);
  const cameraMove = inferCameraForPattern(pattern);
  const pacingMood = inferMoodForPattern(pattern);
  const textDensity = inferDensityForPattern(pattern);
  const transitionIn = inferTransitionForPattern(pattern);
  const layoutBlocks = defaultLayoutBlocksFor(subject, ratio);
  const design: ShotDesign = {
    sceneId,
    patternId: pattern.id,
    subject,
    cameraMove,
    pacingMood,
    textDensity,
    transitionIn,
    layoutBlocks,
  };
  if (cameraMove === 'focus-zoom') {
    design.focusStart = { x: 0.06, y: 0.1, w: 0.88, h: 0.8 };
    design.focusEnd = { x: 0.18, y: 0.22, w: 0.48, h: 0.48 };
  }
  return design;
}

export function buildDesignFromFx(sceneId: string, fx: ShowcaseFxSpec, ratio: ShotAspectRatio): ShotDesign {
  const layoutBlocks = defaultLayoutBlocksFor(fx.defaultSubject, ratio);
  const design: ShotDesign = {
    sceneId,
    fxComponent: fx.id,
    subject: fx.defaultSubject,
    cameraMove: fx.defaultCamera,
    pacingMood: fx.defaultMood,
    textDensity: fx.defaultDensity,
    transitionIn: fx.defaultTransition,
    layoutBlocks,
  };
  if (fx.defaultCamera === 'focus-zoom') {
    design.focusStart = { x: 0.08, y: 0.12, w: 0.84, h: 0.76 };
    design.focusEnd = { x: 0.2, y: 0.24, w: 0.44, h: 0.44 };
  }
  return design;
}

export interface RecommendOptions {
  top?: number;
  ratio?: string;
  query?: string;
}

/**
 * Automatically rank the best matching visual Shot Patterns & Showcase FX components
 * for a scene using its narration/brief or explicit query.
 */
export function recommendShotDesigns(
  projectDir: string,
  sceneId: string,
  opts: RecommendOptions = {},
): { context: SceneVisualContext; recommendations: ShotRecommendation[] } {
  const top = Math.max(1, Math.min(20, opts.top ?? 5));
  const context = readSceneVisualContext(projectDir, sceneId, opts.ratio, opts.query);
  const query = context.combinedQuery;

  const patternHits = searchShotPatterns(query, { ratio: context.ratio, limit: Math.max(top * 2, 12) });
  const fxHits = searchShowcaseFx(query, context.ratio);

  const candidates: ShotRecommendation[] = [];

  for (const hit of patternHits) {
    const design = buildDesignFromPattern(sceneId, hit.pattern, context.ratio);
    const termsText = hit.matchedTerms.slice(0, 4).join('、');
    candidates.push({
      id: hit.pattern.id,
      kind: 'pattern',
      patternId: hit.pattern.id,
      title: hit.pattern.title,
      category: hit.pattern.category,
      summary: hit.pattern.summary,
      score: hit.score,
      matchedTerms: [...hit.matchedTerms],
      rationale: {
        zh: termsText
          ? `贴合本镜语义关键词（${termsText}），内置 ${hit.pattern.renderTech} 离线确定性骨架与 Disney 动效节奏。`
          : `通用高质量 ${hit.pattern.category} 视觉招式，可直接复用其构图与节奏参数。`,
        en: termsText
          ? `Matches scene cues (${hit.matchedTerms.slice(0, 4).join(', ')}) with deterministic ${hit.pattern.renderTech} blueprint.`
          : `Versatile ${hit.pattern.category} deterministic shot blueprint ready for ${context.ratio}.`,
      },
      suggestedDesign: design,
      asciiPreview: renderAsciiWireframe(design, context.ratio),
      cliCommand: formatShotDesignCliCommand(design),
    });
  }

  for (const hit of fxHits) {
    // Only include FX with real match (or fallback when query is empty)
    if (query && hit.score < 14) continue;
    const design = buildDesignFromFx(sceneId, hit.fx, context.ratio);
    const termsText = hit.matchedTerms.slice(0, 4).join('、');
    candidates.push({
      id: hit.fx.id,
      kind: 'fx',
      fxComponent: hit.fx.id,
      title: hit.fx.title,
      category: 'showcase-fx',
      summary: hit.fx.summary,
      score: hit.score + (hit.matchedTerms.length >= 2 ? 12 : 0),
      matchedTerms: [...hit.matchedTerms],
      rationale: {
        zh: termsText
          ? `命中特效关键词（${termsText}），开箱即用的离线原子特效组件，零外网高质感呈现。`
          : `片场内置离线视觉特效组件，适合作为高记忆点视觉亮点。`,
        en: termsText
          ? `Matches FX intent (${hit.matchedTerms.slice(0, 4).join(', ')}) with zero-network offline showcase-fx component.`
          : `Built-in offline showcase-fx visual highlight ready for ${context.ratio}.`,
      },
      suggestedDesign: design,
      asciiPreview: renderAsciiWireframe(design, context.ratio),
      cliCommand: formatShotDesignCliCommand(design),
    });
  }

  // Fallback if narration had no matching keywords at all
  if (candidates.length === 0) {
    const fallback = searchShotPatterns('', { ratio: context.ratio, limit: top });
    for (const hit of fallback) {
      const design = buildDesignFromPattern(sceneId, hit.pattern, context.ratio);
      candidates.push({
        id: hit.pattern.id,
        kind: 'pattern',
        patternId: hit.pattern.id,
        title: hit.pattern.title,
        category: hit.pattern.category,
        summary: hit.pattern.summary,
        score: 1,
        matchedTerms: [],
        rationale: {
          zh: '通用高清晰度镜头骨架，适合作为本镜基础视觉结构。',
          en: 'Clean general-purpose deterministic blueprint for this shot.',
        },
        suggestedDesign: design,
        asciiPreview: renderAsciiWireframe(design, context.ratio),
        cliCommand: formatShotDesignCliCommand(design),
      });
    }
  }

  candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : compareBytes(a.id, b.id)));
  return { context, recommendations: candidates.slice(0, top) };
}
