/**
 * 独立发布收件箱条目的状态评估与序列化（供 /api/publish-inbox 与 CLI 共用）。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as flow from '../flow';
import { isValidInboxId, type PublishInboxMeta, resolveInboxItemDir } from './publish_inbox_store';

export interface InboxStationStatus {
  station_id: string;
  station_name: string;
  status: 'todo' | 'doing' | 'done' | 'invalid';
  detail: string;
  waiting?: 'user' | 'ai';
}

/** 供 /station-ui 与 /station-media 解析 ?inbox=<id> 查询参数，无参数或非法时返回 null。 */
export function resolveInboxFromQuery(request: Request): string | null {
  const id = new URL(request.url).searchParams.get('inbox')?.trim() ?? '';
  if (!id || !isValidInboxId(id)) return null;
  try {
    return resolveInboxItemDir(id);
  } catch {
    return null;
  }
}

/** 判断一个第三方插件是否是发布/上传类插件（声明了 publish 槽位、接在 publish 后或含 publish 站点）。 */
export function isPublishStation(station: flow.LoadedStation): boolean {
  if (station.builtin) return false;
  const m = station.manifest;
  return (
    m.slots.some((sl) => sl.at === 'publish') || m.after === 'publish' || m.nodes.some((n) => n.step === 'publish')
  );
}

/** 评估已安装发布类插件在指定收件箱目录下的上传状态（读声明式 nodes[].state 或 outputs）。 */
export function evaluateInboxStationStatuses(
  inboxRoot: string,
  env: Record<string, string | undefined> = process.env,
): InboxStationStatus[] {
  const { stations } = flow.loadStations(env);
  const uploaders = stations.filter(isPublishStation);
  return uploaders.map((station) => {
    for (const node of station.manifest.nodes) {
      if (node.outputs.length > 0 && node.outputs.every((o) => fs.existsSync(path.join(inboxRoot, o)))) {
        return {
          station_id: station.manifest.id,
          station_name: station.manifest.name,
          status: 'done',
          detail: '已上传',
        };
      }
      if (node.state) {
        const reading = flow.readDeclaredState(inboxRoot, node.state);
        return {
          station_id: station.manifest.id,
          station_name: station.manifest.name,
          status: reading.branch === 'invalid' ? 'invalid' : reading.outcome.status,
          detail: reading.outcome.detail ?? '',
          ...(reading.outcome.waiting ? { waiting: reading.outcome.waiting } : {}),
        };
      }
    }
    return { station_id: station.manifest.id, station_name: station.manifest.name, status: 'todo', detail: '' };
  });
}

/** 序列化单个收件箱条目，附带媒体预览 URL 与各上传插件状态。 */
export function serializeInboxItem(
  meta: PublishInboxMeta,
  env: Record<string, string | undefined> = process.env,
): Record<string, unknown> {
  const dir = resolveInboxItemDir(meta.id, env);
  const v = encodeURIComponent(meta.updated_at);
  const hasCover = Boolean(meta.draft.cover_path && fs.existsSync(path.join(dir, meta.draft.cover_path)));
  const videoRel = meta.draft.video.path;
  let videoBytes = 0;
  if (videoRel) {
    try {
      videoBytes = fs.statSync(path.join(dir, videoRel)).size;
    } catch {
      videoBytes = 0;
    }
  }
  return {
    id: meta.id,
    label: meta.label,
    source_kind: meta.source_kind,
    source_path: meta.source_path ?? '',
    created_at: meta.created_at,
    updated_at: meta.updated_at,
    draft: meta.draft,
    video_bytes: videoBytes,
    video_url: `/api/publish-inbox/${encodeURIComponent(meta.id)}/media?role=video&v=${v}`,
    cover_url: hasCover ? `/api/publish-inbox/${encodeURIComponent(meta.id)}/media?role=cover&v=${v}` : '',
    stations: evaluateInboxStationStatuses(dir, env),
  };
}
