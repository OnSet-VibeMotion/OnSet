/**
 * Studio HTTP sub-resource handlers for the Visual Shot Designer Phase 2:
 *   GET    /api/shot-design/:sceneId/sketch          — serve saved PNG sketch safely
 *   POST   /api/shot-design/:sceneId/sketch          — validate & persist base64 PNG sketch (<= 2 MB)
 *   DELETE /api/shot-design/:sceneId/sketch          — delete saved sketch & clear sketchPath
 *   POST   /api/shot-design/:sceneId/preview-render  — isolated half-res `--preview` ultrafast render
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as config from '../config';
import * as envutil from '../envutil';
import * as scene from '../scene';
import * as schedule from '../schedule';
import * as shotdesign from '../shotdesign';
import { methodNotAllowed, notFound, serveFile, writeError, writeJSON } from './http';
import { discoverScenes, fileExists } from './scenes';
import { containedPath } from './sessions';
import type { Project, Server } from './studio';
import { addTask, updateTask, writeTaskError } from './tasks';

/** Max JSON request body for sketch upload (3 MB fits 2 MB PNG base64 + JSON envelope). */
const MAX_SKETCH_JSON_BYTES = 3 * 1024 * 1024;

export type ScenePreviewRunner = typeof scene.encodeScenePreview;

let previewRunner: ScenePreviewRunner = scene.encodeScenePreview;

/** Replace the half-res preview renderer in unit tests (pass undefined to restore default). */
export function setShotPreviewRunnerForTest(fn?: ScenePreviewRunner): void {
  previewRunner = fn ?? scene.encodeScenePreview;
}

/** Build cache-busted Studio URL for a scene's saved sketch image. */
export function sketchAssetUrl(sceneId: string, stamp = Date.now()): string {
  return `/api/shot-design/${encodeURIComponent(sceneId)}/sketch?v=${stamp}`;
}

/** Locate the canonical scene directory inside `projectDir` for `sceneId`, or null if absent. */
export function findCanonicalSceneDir(projectDir: string, sceneId: string): string | null {
  for (const sc of discoverScenes(projectDir)) {
    if (sc.id === sceneId) return sc.directory;
  }
  const planFile = path.join(projectDir, 'production', 'scene-plan.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(planFile, 'utf8')) as { scenes?: unknown };
    if (Array.isArray(parsed.scenes)) {
      for (const entry of parsed.scenes) {
        const rec = entry as { id?: unknown; dir?: unknown } | null;
        if (rec?.id === sceneId && typeof rec.dir === 'string' && rec.dir.trim()) {
          try {
            return containedPath(projectDir, rec.dir.trim());
          } catch {
            return null;
          }
        }
      }
    }
  } catch {
    // Ignore missing or unreadable scene-plan.json; fall back to default scenes/<id>.
  }
  const fallback = path.join(projectDir, 'scenes', sceneId);
  const rel = path.relative(projectDir, fallback);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return null;
  return fs.existsSync(fallback) ? fallback : null;
}

/** Inspect whether a scene has index.html and whether an isolated half-res preview MP4 already exists. */
export function inspectScenePreviewStatus(
  projectDir: string,
  sceneId: string,
): {
  hasHtml: boolean;
  previewVideo: { previewPath: string; url: string } | null;
} {
  const dir = findCanonicalSceneDir(projectDir, sceneId);
  if (!dir) return { hasHtml: false, previewVideo: null };
  const hasHtml = fileExists(path.join(dir, 'index.html'));
  let previewVideo: { previewPath: string; url: string } | null = null;
  try {
    const sc = scene.load(dir);
    const dest = scene.previewOutputPath(sc);
    if (fileExists(dest)) {
      const rel = path.relative(projectDir, dest).split(path.sep).join('/');
      const stat = fs.statSync(dest);
      previewVideo = {
        previewPath: rel,
        url: `/api/raw?path=${encodeURIComponent(rel)}&v=${Math.floor(stat.mtimeMs)}`,
      };
    }
  } catch {
    // Scene may not have a full scene.json yet.
  }
  return { hasHtml, previewVideo };
}

/** GET / POST / DELETE /api/shot-design/:sceneId/sketch */
export async function shotDesignSketchAPI(s: Server, p: Project, request: Request, sceneId: string): Promise<Response> {
  if (request.method === 'GET' || request.method === 'HEAD') {
    const design = shotdesign.readSceneShotDesign(p.path, sceneId);
    const rel = design?.sketchPath;
    if (!rel) return notFound();
    let abs: string;
    try {
      abs = shotdesign.resolveSketchAbsPath(p.path, rel);
      containedPath(p.path, rel);
    } catch {
      return notFound();
    }
    return serveFile(request, abs, { 'Cache-Control': 'no-cache' });
  }

  if (request.method === 'POST') {
    const rawBuf = Buffer.from(await request.arrayBuffer());
    if (rawBuf.length > MAX_SKETCH_JSON_BYTES) {
      return writeError(413, 'payload_too_large', '草图上传体积超出 2 MB 限制');
    }
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBuf.toString('utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return writeError(400, 'invalid_json', '请求体必须是 JSON 对象');
      }
      body = parsed as Record<string, unknown>;
    } catch (err) {
      return writeError(400, 'invalid_json', `解析草图 JSON 失败：${(err as Error).message}`);
    }

    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    let pngBuf: Buffer;
    try {
      pngBuf = shotdesign.decodeSketchDataUrl(dataUrl);
    } catch (err) {
      return writeError(400, 'invalid_sketch', (err as Error).message);
    }

    try {
      s.acquire(p.path, '保存镜头草图 ' + sceneId);
    } catch (err) {
      return writeTaskError(err);
    }
    try {
      const { sketchPath, design } = shotdesign.saveSceneSketch(p.path, sceneId, pngBuf);
      return writeJSON(200, {
        ok: true,
        sceneId,
        sketchPath,
        url: sketchAssetUrl(sceneId),
        design,
      });
    } catch (err) {
      const status = err instanceof shotdesign.ShotDesignValidationError ? 400 : 500;
      return writeError(status, 'invalid_sketch', (err as Error).message);
    } finally {
      s.release(p.path);
    }
  }

  if (request.method === 'DELETE') {
    try {
      s.acquire(p.path, '清除镜头草图 ' + sceneId);
    } catch (err) {
      return writeTaskError(err);
    }
    try {
      const res = shotdesign.deleteSceneSketch(p.path, sceneId);
      return writeJSON(200, {
        ok: true,
        sceneId,
        removed: res.removed,
        design: res.design,
      });
    } catch (err) {
      const status = err instanceof shotdesign.ShotDesignValidationError ? 400 : 500;
      return writeError(status, 'invalid_sketch', (err as Error).message);
    } finally {
      s.release(p.path);
    }
  }

  return methodNotAllowed('GET, POST, DELETE');
}

/** POST /api/shot-design/:sceneId/preview-render — isolated half-res `--preview` render. */
export async function shotDesignPreviewRenderAPI(
  s: Server,
  p: Project,
  request: Request,
  sceneId: string,
): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');

  const sceneDir = findCanonicalSceneDir(p.path, sceneId);
  if (!sceneDir || !fileExists(path.join(sceneDir, 'scene.json')) || !fileExists(path.join(sceneDir, 'index.html'))) {
    return writeError(
      409,
      'scene_html_missing',
      '请先生成该镜头画面，再执行半清试渲 / Generate this scene first before half-res preview render',
    );
  }

  try {
    s.acquire(p.path, '半清试渲 ' + sceneId);
  } catch (err) {
    return writeTaskError(err);
  }

  const task = addTask(s, 'shot.preview_render', '半清试渲 ' + sceneId);
  const controller = new AbortController();
  s.tasks.cancel.set(task.task_id, controller);
  updateTask(s, task.task_id, 'running', `正在半清快渲 ${sceneId}`, 0.15, null);

  const startedAt = Date.now();
  try {
    const cfg = config.load(p.path, null);
    let loaded = scene.load(sceneDir);
    const budget = schedule.renderBudget(os.availableParallelism(), schedule.systemMemory(), os.freemem(), 1, 1);
    loaded = scene.withRenderWorkers(loaded, budget.workers);
    const logs: string[] = [];
    const res = await previewRunner(
      loaded,
      cfg,
      envutil.isUnsafe(s.config.unsafe),
      envutil.envMap(),
      { write: (chunk: string) => logs.push(chunk) },
      controller.signal,
    );
    const elapsedMs = Date.now() - startedAt;
    const previewPath = path.relative(p.path, res.output).split(path.sep).join('/');
    const url = `/api/raw?path=${encodeURIComponent(previewPath)}&v=${Date.now()}`;
    updateTask(s, task.task_id, 'succeeded', `半清试渲完成 ${sceneId}`, 1, null);
    return writeJSON(200, {
      ok: true,
      sceneId,
      previewPath,
      url,
      width: res.widthPx,
      height: res.heightPx,
      durationSec: loaded.duration_seconds,
      elapsedMs,
      fps: res.fps,
      frames: res.frames,
      method: res.method,
    });
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    s.log('error', 'studio.shotdesign', `preview-render ${sceneId} failed: ${error.message}`, error.stack);
    updateTask(s, task.task_id, 'failed', error.message, 1, error);
    return writeError(500, 'preview_render_failed', error.message);
  } finally {
    s.tasks.cancel.delete(task.task_id);
    s.release(p.path);
  }
}
