/**
 * 项目级 Agent 活动账本 HTTP API：
 * - GET  /api/projects/:id/activity
 * - GET  /api/projects/:id/activity/:entryId/diff
 * - POST /api/projects/:id/activity/record
 * - POST /api/projects/:id/activity/:entryId/rollback
 */
import fs from 'node:fs';
import {
  type ActivityFileStatus,
  ActivityNotFoundError,
  ActivityPathError,
  getActivityDiff,
  isValidEntryId,
  listActivities,
  type RecordActivityFileInput,
  recordActivity,
  rollbackActivity,
} from '../activity';
import {
  DecodeError,
  decodeJSON,
  decodeJSONStrict,
  fieldArray,
  fieldBool,
  fieldString,
  goMap,
  methodNotAllowed,
  writeError,
  writeJSON,
} from './http';
import { BusyError } from './sessions';
import type { Server } from './studio';
import type { Project } from './studio_inspect';

const VALID_STATUSES: ReadonlySet<string> = new Set(['added', 'modified', 'deleted']);

function resolveProject(s: Server, projectId: string): Project | Response {
  const registered = s.registeredProjects().find((item) => item.id === projectId);
  let project = registered;
  if (!project && projectId === 'current') {
    try {
      project = s.currentProject();
    } catch {
      project = undefined;
    }
  }
  if (!project) {
    return writeError(404, 'project_not_found', `找不到指定项目：${projectId}`);
  }
  let isDir = false;
  try {
    isDir = fs.statSync(project.path).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    return writeError(404, 'project_unavailable', '项目目录不存在或不可访问');
  }
  return project;
}

function parsePositiveIntQuery(request: Request, name: string): number | undefined | Response {
  const raw = new URL(request.url).searchParams.get(name);
  if (raw === null || raw.trim() === '') return undefined;
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    return writeError(400, 'invalid_query', `${name} 必须是正整数`);
  }
  return num;
}

function parseFileInputs(rawFiles: unknown[] | undefined): (string | RecordActivityFileInput)[] {
  if (!rawFiles || rawFiles.length === 0) {
    throw new DecodeError('files 必须是非空数组');
  }
  return rawFiles.map((item, idx) => {
    if (typeof item === 'string') return item;
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new DecodeError(`files[${idx}] 必须是相对路径字符串或文件描述对象`);
    }
    const obj = item as Record<string, unknown>;
    const filePath = typeof obj.path === 'string' ? obj.path : '';
    if (!filePath) {
      throw new DecodeError(`files[${idx}].path 必须是非空字符串`);
    }
    const statusRaw = obj.status;
    let status: ActivityFileStatus | undefined;
    if (statusRaw !== undefined && statusRaw !== null) {
      if (typeof statusRaw !== 'string' || !VALID_STATUSES.has(statusRaw)) {
        throw new DecodeError(`files[${idx}].status 必须是 added / modified / deleted`);
      }
      status = statusRaw as ActivityFileStatus;
    }
    const out: RecordActivityFileInput = { path: filePath };
    if (status) out.status = status;
    if (obj.beforeContent !== undefined) {
      if (obj.beforeContent !== null && typeof obj.beforeContent !== 'string') {
        throw new DecodeError(`files[${idx}].beforeContent 必须是字符串或 null`);
      }
      out.beforeContent = obj.beforeContent;
    }
    if (obj.afterContent !== undefined) {
      if (obj.afterContent !== null && typeof obj.afterContent !== 'string') {
        throw new DecodeError(`files[${idx}].afterContent 必须是字符串或 null`);
      }
      out.afterContent = obj.afterContent;
    }
    if (typeof obj.beforeSha === 'string' && obj.beforeSha) out.beforeSha = obj.beforeSha;
    if (typeof obj.afterSha === 'string' && obj.afterSha) out.afterSha = obj.afterSha;
    return out;
  });
}

function mapActivityError(err: unknown, fallbackCode: string): Response {
  if (err instanceof ActivityNotFoundError) {
    return writeError(404, 'activity_not_found', err.message);
  }
  if (err instanceof ActivityPathError) {
    return writeError(403, 'path_outside_project', err.message);
  }
  if (err instanceof DecodeError) {
    return writeError(400, 'invalid_request', err.message);
  }
  if (err instanceof BusyError) {
    return writeJSON(409, goMap({ code: 'project_busy', message: err.message, details: [], retryable: true }));
  }
  return writeError(400, fallbackCode, err instanceof Error ? err.message : String(err));
}

function handleList(project: Project, request: Request): Response {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const limit = parsePositiveIntQuery(request, 'limit');
  if (limit instanceof Response) return limit;
  const activities = listActivities(project.path, limit ? { limit } : {});
  return writeJSON(200, goMap({ projectId: project.id, activities }));
}

function handleDiff(project: Project, entryId: string, request: Request): Response {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  if (!isValidEntryId(entryId)) {
    return writeError(400, 'invalid_entry_id', `无效的活动记录 ID：${entryId}`);
  }
  const maxLines = parsePositiveIntQuery(request, 'max_lines');
  if (maxLines instanceof Response) return maxLines;
  try {
    const diff = getActivityDiff(project.path, entryId, maxLines ? { maxLines } : {});
    return writeJSON(200, goMap({ entryId: diff.entryId, files: diff.files }));
  } catch (err) {
    return mapActivityError(err, 'diff_failed');
  }
}

async function handleRecord(project: Project, request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const body = await decodeJSONStrict(request);
    const actor = fieldString(body, 'actor') || 'agent';
    const action = fieldString(body, 'action');
    if (!action.trim()) {
      return writeError(400, 'invalid_request', '缺少 action 字段');
    }
    const summary = fieldString(body, 'summary') || action;
    const files = parseFileInputs(fieldArray(body, 'files'));
    const entry = recordActivity(project.path, { actor, action, summary, files });
    return writeJSON(201, goMap({ projectId: project.id, entry }));
  } catch (err) {
    return mapActivityError(err, 'record_failed');
  }
}

async function handleRollback(s: Server, project: Project, entryId: string, request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  if (!isValidEntryId(entryId)) {
    return writeError(400, 'invalid_entry_id', `无效的活动记录 ID：${entryId}`);
  }
  let force = false;
  let actor: string | undefined;
  try {
    const body = await decodeJSON(request);
    force = fieldBool(body, 'force');
    const rawActor = fieldString(body, 'actor').trim();
    if (rawActor) actor = rawActor;
  } catch (err) {
    return mapActivityError(err, 'invalid_request');
  }

  let acquired = false;
  try {
    s.acquire(project.path, '撤回活动快照');
    acquired = true;
    const result = rollbackActivity(project.path, entryId, { force, actor });
    if (!result.ok && result.conflict) {
      return writeJSON(
        409,
        goMap({
          code: 'rollback_conflict',
          message: `以下文件在记录后已被外部修改，无法直接撤回：${result.conflictedFiles.join('、')}`,
          ok: false,
          conflict: true,
          entryId: result.entryId,
          conflictedFiles: result.conflictedFiles,
          details: result.conflictedFiles,
          retryable: false,
        }),
      );
    }
    return writeJSON(
      200,
      goMap({
        ok: true,
        conflict: false,
        entryId: result.entryId,
        rollbackEntry: result.rollbackEntry,
        restoredFiles: result.restoredFiles ?? [],
        skippedFiles: result.skippedFiles ?? [],
      }),
    );
  } catch (err) {
    return mapActivityError(err, 'rollback_failed');
  } finally {
    if (acquired) s.release(project.path);
  }
}

/** 路由分发：处理 /api/projects/:id/activity* 路径，其余未知子路径返回 404。 */
export async function projectActivityAPI(s: Server, request: Request, rest: string): Promise<Response> {
  const parts = rest.split('/').filter(Boolean);
  if (parts.length < 2 || parts[1] !== 'activity') {
    return writeError(404, 'not_found', 'Studio API 路径不存在');
  }
  const project = resolveProject(s, parts[0]);
  if (project instanceof Response) return project;

  if (parts.length === 2) {
    return handleList(project, request);
  }
  if (parts.length === 3 && parts[2] === 'record') {
    return handleRecord(project, request);
  }
  if (parts.length === 4 && parts[3] === 'diff') {
    return handleDiff(project, parts[2], request);
  }
  if (parts.length === 4 && parts[3] === 'rollback') {
    return handleRollback(s, project, parts[2], request);
  }
  return writeError(404, 'not_found', 'Studio API 路径不存在');
}
