/**
 * 独立上传中心（Publish Inbox）的 Studio HTTP API：/api/publish-inbox/*
 *
 * 允许在未打开任何项目的情况下：
 * - 导入便携发布包（.onset-publish.zip）或添加任意本地视频
 * - 编辑标题、简介、话题、按平台标题与封面，实时原子重生成 publish.md
 * - 预览视频与封面（支持 Range 拖动）
 * - 以 inbox 目录作为工作上下文运行已安装的发布类插件（零破坏兼容全部现有插件）
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as flow from '../flow';
import { isEnvFile } from './api_ui';
import { DecodeError, decodeJSON, goMap, methodNotAllowed, notFound, serveFile, writeError, writeJSON } from './http';
import { evaluateInboxStationStatuses, isPublishStation, serializeInboxItem } from './publish_inbox_status';
import {
  deleteInboxItem,
  listInboxMetas,
  publishInboxDir,
  readInboxMeta,
  resolveInboxItemDir,
  type UpdateInboxItemInput,
  updateInboxItem,
} from './publish_inbox_store';
import {
  asStringRecord,
  asTagsRecord,
  handleCoverUpdate,
  handleFromLocal,
  handleImportBundle,
} from './publish_inbox_upload';
import { containedPath } from './sessions';
import { runStationTask, runUserStationTask } from './stations_run';
import { readForPage } from './stations_ui';
import { stationJSON } from './stations_view';
import type { Project, Server } from './studio';
import { addTask, runTask } from './tasks';

async function readOpParams(request: Request): Promise<Record<string, unknown>> {
  const body = await decodeJSON(request);
  const raw = body.params ?? {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('params 要是对象');
  return raw as Record<string, unknown>;
}

export async function publishInboxAPI(s: Server, request: Request, rest: string): Promise<Response> {
  const parts = rest
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean);

  if (parts.length === 0) {
    if (request.method !== 'GET') return methodNotAllowed('GET');
    const items = listInboxMetas().map((m) => serializeInboxItem(m));
    const loaded = flow.loadStations();
    const uploadStations = loaded.stations
      .filter(isPublishStation)
      .map((st) => ({ id: st.manifest.id, name: st.manifest.name, version: st.manifest.version }));
    return writeJSON(200, goMap({ inbox_dir: publishInboxDir(), items, upload_stations: uploadStations }));
  }

  if (parts.length === 1 && parts[0] === 'import-bundle') return handleImportBundle(request);
  if (parts.length === 1 && parts[0] === 'from-local') return handleFromLocal(request);

  const id = decodeURIComponent(parts[0]);
  let inboxRoot: string;
  try {
    inboxRoot = resolveInboxItemDir(id);
  } catch (err) {
    return writeError(404, 'not_found', (err as Error).message);
  }

  const withHostWrite = <T>(fn: () => T): T => {
    const token = `inbox-edit-${crypto.randomBytes(4).toString('hex')}`;
    s.beginShared(token, inboxRoot, '更新发布信息');
    try {
      return fn();
    } finally {
      s.endShared(token);
    }
  };

  if (parts.length === 1) {
    if (request.method === 'GET') {
      return writeJSON(200, goMap({ item: serializeInboxItem(readInboxMeta(id)) }));
    }
    if (request.method === 'PATCH') {
      let body: Record<string, unknown>;
      try {
        body = await decodeJSON(request);
      } catch (err) {
        return writeError(400, 'invalid_json', err instanceof DecodeError ? err.message : (err as Error).message);
      }
      const patch: UpdateInboxItemInput = {};
      if (typeof body.label === 'string') patch.label = body.label;
      if (typeof body.primary_title === 'string') patch.primary_title = body.primary_title;
      else if (typeof body.title === 'string') patch.primary_title = body.title;
      if (typeof body.introduction === 'string') patch.introduction = body.introduction;
      else if (typeof body.content === 'string') patch.introduction = body.content;
      if (body.hashtags !== undefined || body.tags !== undefined) {
        const rawTags = body.hashtags ?? body.tags;
        patch.hashtags = Array.isArray(rawTags) ? rawTags.map(String) : String(rawTags ?? '');
      }
      if (typeof body.platform === 'string') patch.platform = body.platform;
      if (body.platform_titles !== undefined) patch.platform_titles = asStringRecord(body.platform_titles) ?? {};
      if (body.platform_hashtags !== undefined) patch.platform_hashtags = asTagsRecord(body.platform_hashtags) ?? {};
      if (typeof body.cover_path === 'string') patch.cover_path = body.cover_path;
      try {
        const updated = withHostWrite(() => updateInboxItem(id, patch));
        return writeJSON(200, goMap({ item: serializeInboxItem(updated) }));
      } catch (err) {
        return writeError(400, 'update_failed', (err as Error).message);
      }
    }
    if (request.method === 'DELETE') {
      if (s.busyHolder(inboxRoot) !== '' || s.hasSharedWriter(inboxRoot)) {
        return writeError(409, 'busy', '该条目正在执行上传任务，完成后再删除');
      }
      deleteInboxItem(id);
      return writeJSON(200, goMap({ deleted: id }));
    }
    return methodNotAllowed('GET, PATCH, DELETE');
  }

  if (parts.length === 2 && parts[1] === 'cover') return handleCoverUpdate(id, request, withHostWrite);

  if (parts.length === 2 && parts[1] === 'media') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET');
    const role = new URL(request.url).searchParams.get('role') || 'video';
    const meta = readInboxMeta(id);
    const rel = role === 'cover' ? (meta.draft.cover_path ?? '') : meta.draft.video.path;
    if (!rel) return notFound();
    let full: string;
    try {
      full = containedPath(inboxRoot, rel);
    } catch {
      return notFound();
    }
    if (isEnvFile(full) || !fs.existsSync(full)) return notFound();
    return serveFile(request, full, { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
  }

  if (parts.length >= 4 && parts[1] === 'station-media') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET');
    const stationId = decodeURIComponent(parts[2]);
    const rel = parts.slice(3).map(decodeURIComponent).join('/');
    const station = flow.loadStations().stations.find((x) => x.manifest.id === stationId);
    if (!station || !flow.pageMayRead(station.manifest, rel) || !fs.existsSync(path.join(inboxRoot, rel))) {
      return notFound();
    }
    let full: string;
    try {
      full = containedPath(inboxRoot, rel);
    } catch {
      return notFound();
    }
    if (isEnvFile(full)) return notFound();
    return serveFile(request, full, { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
  }

  if (parts[1] === 'stations') {
    if (parts.length === 2) {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      const { stations, problems } = flow.loadStations();
      const statusMap = new Map(evaluateInboxStationStatuses(inboxRoot).map((st) => [st.station_id, st]));
      const publishStations = stations.filter(isPublishStation).map((st) => ({
        ...stationJSON(inboxRoot, st),
        inbox_status: statusMap.get(st.manifest.id) ?? null,
      }));
      return writeJSON(
        200,
        goMap({
          inbox_id: id,
          stations: publishStations,
          problems: problems.map((p) => ({
            id: p.id,
            message: p.message,
            linked: p.entry ? flow.parseSource(p.entry.source).kind === 'link' : false,
          })),
        }),
      );
    }

    const stationId = decodeURIComponent(parts[2]);
    const station = flow.loadStations().stations.find((x) => x.manifest.id === stationId);
    if (!station) return writeError(404, 'not_found', `没有装插件 ${stationId}`);

    if (parts.length === 4 && parts[3] === 'read') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      return readForPage(inboxRoot, station, new URL(request.url).searchParams.get('path') ?? '');
    }

    if (parts.length === 5 && parts[3] === 'ops') {
      if (request.method !== 'POST') return methodNotAllowed('POST');
      const opName = decodeURIComponent(parts[4]);
      const op = station.manifest.ops.find((o) => o.name === opName);
      if (!op) return writeError(404, 'not_found', `第三方站 ${stationId} 没有操作 ${opName}`);
      let params: Record<string, unknown>;
      try {
        params = flow.checkParams(op, await readOpParams(request));
      } catch (err) {
        return writeError(400, 'invalid_request', err instanceof DecodeError ? err.message : (err as Error).message);
      }
      const label = `${station.manifest.name}：${op.summary}`;
      if (op.list === true) {
        const t = addTask(s, 'station.run', label);
        runTask(s, t, (signal) => runUserStationTask(s, signal, t, station, op.name, params));
        return writeJSON(202, goMap({ task_id: t.task_id }));
      }
      const meta = readInboxMeta(id);
      const inboxProject: Project = { id: `inbox:${id}`, path: inboxRoot, name: meta.label };
      const t = addTask(s, 'station.run', label);
      s.beginShared(t.task_id, inboxRoot, label);
      runTask(s, t, async (signal) => {
        try {
          await runStationTask(s, signal, inboxProject, t, stationId, opName, params, undefined, true);
        } finally {
          s.endShared(t.task_id);
        }
      });
      return writeJSON(202, goMap({ task_id: t.task_id }));
    }
  }

  return writeError(404, 'not_found', 'Publish Inbox API 路径不存在');
}
