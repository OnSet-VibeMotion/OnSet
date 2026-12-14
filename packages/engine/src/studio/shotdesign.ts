/**
 * Studio HTTP APIs for the Visual Shot Designer:
 *   GET    /api/shot-design/catalog
 *   GET    /api/shot-design/recommend?scene=<id>&query=<q>&top=<n>&ratio=<r>
 *   GET    /api/shot-design/:sceneId
 *   PUT    /api/shot-design/:sceneId
 *   DELETE /api/shot-design/:sceneId
 *   GET|POST|DELETE /api/shot-design/:sceneId/sketch
 *   POST   /api/shot-design/:sceneId/preview-render
 */
import * as shotdesign from '../shotdesign';
import * as shotpatterns from '../shotpatterns';
import { DecodeError, decodeJSON, methodNotAllowed, writeError, writeJSON } from './http';
import {
  inspectScenePreviewStatus,
  shotDesignPreviewRenderAPI,
  shotDesignSketchAPI,
  sketchAssetUrl,
} from './shotdesign_actions';
import type { Server } from './studio';
import { writeTaskError } from './tasks';

/** GET /api/shot-design/catalog — 67 shotpatterns + 10 showcase-fx + bilingual enum metadata. */
export function shotDesignCatalogAPI(request: Request): Response {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const categories = shotpatterns.listShotPatternCategories();
  const patterns = shotpatterns.SHOT_PATTERNS.map((p) => ({
    id: p.id,
    title: p.title,
    category: p.category,
    summary: p.summary,
    intents: p.intents,
    supportedRatios: p.supportedRatios,
    recommendedDurationSec: p.recommendedDurationSec,
    renderTech: p.renderTech,
    motionTokens: p.motionTokens,
    defaultSubject: shotdesign.inferSubjectForPattern(p),
  }));
  return writeJSON(200, {
    totalPatterns: patterns.length,
    totalFx: shotdesign.SHOWCASE_FX_CATALOG.length,
    categories,
    patterns,
    fx: shotdesign.SHOWCASE_FX_CATALOG,
    enums: shotdesign.SHOT_DESIGN_ENUMS,
  });
}

/** GET /api/shot-design/recommend?scene=<id>&query=<q>&top=<n>&ratio=<r> */
export function shotDesignRecommendAPI(s: Server, request: Request): Response {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const p = s.projectOr404();
  if (p instanceof Response) return p;

  const url = new URL(request.url);
  const rawScene = url.searchParams.get('scene') ?? '';
  let sceneId: string;
  try {
    sceneId = shotdesign.validateSceneId(rawScene);
  } catch (err) {
    return writeError(400, 'invalid_scene', (err as Error).message);
  }

  const query = url.searchParams.get('query') ?? undefined;
  const ratio = url.searchParams.get('ratio') ?? undefined;
  const topRaw = url.searchParams.get('top');
  const top = topRaw ? Math.max(1, Math.min(20, Number.parseInt(topRaw, 10) || 6)) : 6;

  const result = shotdesign.buildShotRecommendResult(p.path, sceneId, { top, ratio, query });
  const current = shotdesign.readSceneShotDesign(p.path, sceneId);
  const previewStatus = inspectScenePreviewStatus(p.path, sceneId);
  return writeJSON(200, {
    ...result,
    current,
    sketchUrl: current?.sketchPath ? sketchAssetUrl(sceneId) : null,
    hasHtml: previewStatus.hasHtml,
    previewVideo: previewStatus.previewVideo,
  });
}

/**
 * /api/shot-design/:sceneId
 * /api/shot-design/:sceneId/sketch
 * /api/shot-design/:sceneId/preview-render
 */
export async function shotDesignSceneAPI(s: Server, request: Request, rest: string): Promise<Response> {
  const p = s.projectOr404();
  if (p instanceof Response) return p;

  const parts = rest
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean);
  if (parts.length === 0 || parts.length > 2) {
    return writeError(400, 'invalid_scene', '请指定单个镜头 ID（/api/shot-design/<sceneId>）');
  }
  const [rawId, subAction] = parts;
  let sceneId: string;
  try {
    sceneId = shotdesign.validateSceneId(rawId!);
  } catch (err) {
    return writeError(400, 'invalid_scene', (err as Error).message);
  }

  if (subAction === 'sketch') {
    return shotDesignSketchAPI(s, p, request, sceneId);
  }
  if (subAction === 'preview-render') {
    return shotDesignPreviewRenderAPI(s, p, request, sceneId);
  }
  if (subAction !== undefined) {
    return writeError(404, 'not_found', `未知的镜头设计子接口：${subAction}`);
  }

  if (request.method === 'GET') {
    const design = shotdesign.readSceneShotDesign(p.path, sceneId);
    const previewStatus = inspectScenePreviewStatus(p.path, sceneId);
    return writeJSON(200, {
      sceneId,
      design,
      sketchUrl: design?.sketchPath ? sketchAssetUrl(sceneId) : null,
      hasHtml: previewStatus.hasHtml,
      previewVideo: previewStatus.previewVideo,
      motion: design ? shotdesign.mapShotDesignMotion(design) : null,
      promptSection: design ? shotdesign.formatShotDesignForPrompt(design) : '',
    });
  }

  if (request.method === 'PUT') {
    let body: Record<string, unknown>;
    try {
      body = await decodeJSON(request);
    } catch (err) {
      return writeError(400, 'invalid_json', err instanceof DecodeError ? err.message : (err as Error).message);
    }
    let validated: shotdesign.ShotDesign;
    try {
      validated = shotdesign.validateShotDesign({ ...body, sceneId }, sceneId);
    } catch (err) {
      const status = err instanceof shotdesign.ShotDesignValidationError ? 400 : 500;
      return writeError(status, 'invalid_shot_design', (err as Error).message);
    }
    try {
      s.acquire(p.path, '保存镜头视觉设计 ' + sceneId);
    } catch (err) {
      return writeTaskError(err);
    }
    try {
      const saved = shotdesign.writeSceneShotDesign(p.path, validated);
      return writeJSON(200, {
        ok: true,
        design: saved,
        motion: shotdesign.mapShotDesignMotion(saved),
        promptSection: shotdesign.formatShotDesignForPrompt(saved),
      });
    } catch (err) {
      const status = err instanceof shotdesign.ShotDesignValidationError ? 400 : 500;
      return writeError(status, 'invalid_shot_design', (err as Error).message);
    } finally {
      s.release(p.path);
    }
  }

  if (request.method === 'DELETE') {
    try {
      s.acquire(p.path, '清除镜头视觉设计 ' + sceneId);
    } catch (err) {
      return writeTaskError(err);
    }
    try {
      shotdesign.deleteSceneSketch(p.path, sceneId);
      const res = shotdesign.clearSceneShotDesign(p.path, sceneId);
      return writeJSON(200, { ok: true, sceneId, removed: res.removed });
    } catch (err) {
      return writeError(400, 'invalid_shot_design', (err as Error).message);
    } finally {
      s.release(p.path);
    }
  }

  return methodNotAllowed('GET, PUT, DELETE');
}
