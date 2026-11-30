/**
 * 长视频拆分成多集（Split into Episodes）的 Studio 后端接口：/api/split/*。
 *
 *   GET    /api/split/analyze    扫描项目全部候选切点（三色分级）与默认方案
 *   POST   /api/split/suggest    调用 AI 智能推荐分集与拟题（零新增 API Key）
 *   DELETE /api/split/suggest    取消进行中的 AI 分集建议
 *   PUT    /api/split/plan       校验并保存 production/split-plan.json
 *   GET    /api/split/preview    生成并返回切点前后 2.5s 的音画试听片段（video/mp4）
 *   POST   /api/split/export     后台任务执行形态 A：极速无损多集导出
 *   POST   /api/split/to-series  后台任务执行形态 B：一键升格原生 Series 多集子项目
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as config from '../config';
import { envMap, parsePassthrough } from '../envutil';
import { newToolchain } from '../mediaprobe';
import * as series from '../series';
import * as split from '../split';
import { DecodeError, decodeJSON, goMap, methodNotAllowed, writeError, writeJSON } from './http';
import { BusyError } from './sessions';
import type { Server } from './studio';
import { addTask, runTask, taskJSON, updateTask } from './tasks';

type SuggestRunner = (prompt: string, signal?: AbortSignal) => Promise<string>;
let activeSuggestCtrl: AbortController | null = null;
let testSuggestRunner: SuggestRunner | null = null;

export function setSplitSuggestRunnerForTest(runner: SuggestRunner | null): void {
  testSuggestRunner = runner;
}

function currentProjectOrErr(s: Server): { path: string } | Response {
  try {
    return s.currentProject();
  } catch {
    return writeError(404, 'no_project', '当前没有打开任何项目');
  }
}

function optionalPositiveNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

function optionalString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

function parsePlanFromBody(raw: unknown): split.SplitPlan | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return raw as split.SplitPlan;
}

async function handleAnalyze(s: Server, request: Request): Promise<Response> {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const proj = currentProjectOrErr(s);
  if (proj instanceof Response) return proj;
  try {
    const url = new URL(request.url);
    const analysis = split.analyzeSplitCandidates(proj.path);
    const epParam = Number(url.searchParams.get('episodes') ?? '');
    const minParam = Number(url.searchParams.get('target_minutes') ?? '');
    if ((Number.isInteger(epParam) && epParam >= 2) || (Number.isFinite(minParam) && minParam > 0)) {
      analysis.default_plan = split.buildDefaultSplitPlan(analysis, {
        ...(Number.isInteger(epParam) && epParam >= 2 ? { episodes: epParam } : {}),
        ...(Number.isFinite(minParam) && minParam > 0 ? { targetMinutes: minParam } : {}),
      });
    }
    return writeJSON(200, goMap(analysis as unknown as Record<string, unknown>));
  } catch (err) {
    return writeError(400, 'split_analyze_error', (err as Error).message);
  }
}

async function handleSuggest(s: Server, request: Request): Promise<Response> {
  if (request.method === 'DELETE') {
    activeSuggestCtrl?.abort();
    activeSuggestCtrl = null;
    return writeJSON(200, goMap({ cancelled: true }));
  }
  if (request.method !== 'POST') return methodNotAllowed('POST, DELETE');
  const proj = currentProjectOrErr(s);
  if (proj instanceof Response) return proj;

  let body: Record<string, unknown> = {};
  try {
    body = await decodeJSON(request);
  } catch (err) {
    return writeError(400, 'invalid_json', err instanceof DecodeError ? err.message : (err as Error).message);
  }

  activeSuggestCtrl?.abort();
  const controller = new AbortController();
  activeSuggestCtrl = controller;
  try {
    const analysis = split.analyzeSplitCandidates(proj.path);
    const cfg = config.load(proj.path, null);
    const baseEnv = envMap();
    const env = config.childEnvironment(
      cfg,
      baseEnv,
      s.config.unsafe,
      parsePassthrough(baseEnv.ONSET_PASSTHROUGH_ENV ?? ''),
    );
    const result = await split.suggestSplitPlan(
      {
        analysis,
        targetEpisodes: optionalPositiveNumber(body.target_episodes),
        targetMinutes: optionalPositiveNumber(body.target_minutes),
        instruction: optionalString(body.instruction),
      },
      {
        cfg,
        env,
        unsafe: s.config.unsafe,
        signal: controller.signal,
        ...(testSuggestRunner ? { call: (prompt) => testSuggestRunner!(prompt, controller.signal) } : {}),
      },
    );
    return writeJSON(200, goMap(result as unknown as Record<string, unknown>));
  } catch (err) {
    if (controller.signal.aborted) return writeError(409, 'cancelled', '已取消分集建议');
    return writeError(400, 'split_suggest_error', (err as Error).message);
  } finally {
    if (activeSuggestCtrl === controller) activeSuggestCtrl = null;
  }
}

async function handleSavePlan(s: Server, request: Request): Promise<Response> {
  if (request.method !== 'PUT') return methodNotAllowed('PUT');
  const proj = currentProjectOrErr(s);
  if (proj instanceof Response) return proj;

  let body: Record<string, unknown>;
  try {
    body = await decodeJSON(request);
  } catch (err) {
    return writeError(400, 'invalid_json', err instanceof DecodeError ? err.message : (err as Error).message);
  }
  const plan = parsePlanFromBody(body.plan ?? body);
  if (!plan) return writeError(400, 'invalid_plan', '缺少合法的 split-plan 对象');
  try {
    const analysis = split.analyzeSplitCandidates(proj.path);
    split.validateSplitPlan(plan, analysis);
    const saved = split.saveSplitPlan(proj.path, plan);
    return writeJSON(200, goMap({ ok: true, path: path.relative(proj.path, saved), plan }));
  } catch (err) {
    return writeError(400, 'invalid_plan', (err as Error).message);
  }
}

async function handlePreview(s: Server, request: Request): Promise<Response> {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const proj = currentProjectOrErr(s);
  if (proj instanceof Response) return proj;

  const url = new URL(request.url);
  const cutSec = Number(url.searchParams.get('cut_seconds') ?? '');
  const fadeMs = Number(url.searchParams.get('fade_ms') ?? split.DefaultAudioMicroFadeMs);
  if (!Number.isFinite(cutSec) || cutSec <= 0) {
    return writeError(400, 'invalid_cut', '请提供大于 0 的 cut_seconds');
  }
  try {
    const cacheKey = crypto
      .createHash('sha256')
      .update(`${proj.path}:${cutSec.toFixed(3)}:${Math.round(fadeMs)}`)
      .digest('hex')
      .slice(0, 16);
    const clipPath = path.join(os.tmpdir(), 'onset-split-preview', `${cacheKey}.mp4`);
    if (!fs.existsSync(clipPath)) {
      const tc = newToolchain(envMap());
      await split.renderBoundaryPreviewClip({
        sourceRoot: proj.path,
        cutSeconds: cutSec,
        microFadeMs: Number.isFinite(fadeMs) ? fadeMs : split.DefaultAudioMicroFadeMs,
        destPath: clipPath,
        toolchain: tc,
      });
    }
    const data = fs.readFileSync(clipPath);
    return new Response(data, {
      status: 200,
      headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return writeError(400, 'preview_error', (err as Error).message);
  }
}

async function handleExport(s: Server, request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const proj = currentProjectOrErr(s);
  if (proj instanceof Response) return proj;

  let body: Record<string, unknown> = {};
  try {
    body = await decodeJSON(request);
  } catch (err) {
    return writeError(400, 'invalid_json', err instanceof DecodeError ? err.message : (err as Error).message);
  }
  const plan = parsePlanFromBody(body.plan);
  const dest = optionalString(body.dest);
  const overwrite = body.overwrite === true;

  try {
    s.acquire(proj.path, '拆分成多集导出');
  } catch (err) {
    return writeError(409, 'project_busy', err instanceof BusyError ? err.message : (err as Error).message);
  }

  const task = addTask(s, 'split.export', '正在准备极速无损多集导出');
  runTask(s, task, async (signal) => {
    try {
      const result = await split.exportSplitEpisodes(proj.path, {
        plan,
        dest,
        overwrite,
        env: envMap(),
        signal,
        progress: (msg, ratio) => updateTask(s, task.task_id, 'running', msg, Math.min(0.95, 0.1 + ratio * 0.85), null),
      });
      task.result = result;
      updateTask(s, task.task_id, 'succeeded', `已导出 ${result.episodes.length} 集到 ${result.output_dir}`, 1, null);
    } finally {
      s.release(proj.path);
    }
  });
  return writeJSON(202, taskJSON(task));
}

async function handleToSeries(s: Server, request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const proj = currentProjectOrErr(s);
  if (proj instanceof Response) return proj;

  let body: Record<string, unknown> = {};
  try {
    body = await decodeJSON(request);
  } catch (err) {
    return writeError(400, 'invalid_json', err instanceof DecodeError ? err.message : (err as Error).message);
  }
  const plan = parsePlanFromBody(body.plan);
  const seriesId = optionalString(body.series_id);
  const seriesName = optionalString(body.series_name);
  const parentDir = optionalString(body.parent_dir);
  const overwrite = body.overwrite === true;

  try {
    s.acquire(proj.path, '升格为专栏多集');
  } catch (err) {
    return writeError(409, 'project_busy', err instanceof BusyError ? err.message : (err as Error).message);
  }

  const task = addTask(s, 'split.to_series', '正在升格为原生专栏多集');
  runTask(s, task, async (signal) => {
    try {
      const env = envMap();
      const result = await split.promoteSplitToSeries(proj.path, {
        plan,
        seriesId,
        seriesName,
        parentDir,
        seriesRoot: series.defaultDir(env),
        overwrite,
        env,
        signal,
        progress: (msg, ratio) => updateTask(s, task.task_id, 'running', msg, Math.min(0.95, 0.1 + ratio * 0.85), null),
      });
      // 把新派生的 EP01..EP0N 自动登记到项目注册表，原长视频保持独立留档不被修改。
      for (const ep of result.episodes) {
        s.openProject(ep.project_dir);
      }
      task.result = result;
      updateTask(
        s,
        task.task_id,
        'succeeded',
        `已升格为专栏「${result.series_name}」（共 ${result.episodes.length} 集）`,
        1,
        null,
      );
    } finally {
      s.release(proj.path);
    }
  });
  return writeJSON(202, taskJSON(task));
}

export async function splitAPI(s: Server, request: Request, rest: string): Promise<Response> {
  const action = rest.replace(/^\/+/, '').split('/')[0] ?? '';
  if (action === 'analyze') return handleAnalyze(s, request);
  if (action === 'suggest') return handleSuggest(s, request);
  if (action === 'plan') return handleSavePlan(s, request);
  if (action === 'preview') return handlePreview(s, request);
  if (action === 'export') return handleExport(s, request);
  if (action === 'to-series') return handleToSeries(s, request);
  return writeError(404, 'not_found', '拆集接口路径不存在');
}
