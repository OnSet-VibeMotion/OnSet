/**
 * 独立 CLI 上传命令：`onset upload <station-id> ...`
 *
 * 在无需打开完整 OnSet 项目的情况下，把便携发布包（--bundle）、收件箱条目（--inbox）
 * 或任意本地视频（--video）直接交给已安装的上传插件执行。
 *
 * 兼容两代插件协议：
 * - 现有插件（v1）：以 inbox 目录或临时迷你工作区（含 canonical publish.md + media/）作为 project_root 执行；
 * - 未来无项目插件（v2，ops[].project === false 且声明 video 参数）：可直接无项目传参执行。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as flow from '@onset/engine/flow';
import { removeTree } from '@onset/engine/fsutil';
import * as publishbundle from '@onset/engine/publishbundle';
import * as studio from '@onset/engine/studio';
import { bool, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';
import { resolveCliBrowserMode, runStationOpWithCliBrowser } from './station_browser_cli';

function pickUploadOp(station: flow.LoadedStation, explicit: string): flow.ManifestOp {
  if (explicit) {
    const found = station.manifest.ops.find((o) => o.name === explicit);
    if (!found) throw new ParamError(`插件 ${station.manifest.id} 没有操作 ${explicit}`);
    return found;
  }
  const preferred = ['prepare', 'upload', 'publish', 'send'];
  for (const name of preferred) {
    const hit = station.manifest.ops.find((o) => o.name === name);
    if (hit) return hit;
  }
  const fallback = station.manifest.ops.find((o) => o.trigger === 'user' && !o.list);
  if (!fallback) throw new ParamError(`插件 ${station.manifest.id} 没有可执行的上传操作，请用 --op 显式指定`);
  return fallback;
}

function buildDirectParams(
  op: flow.ManifestOp,
  input: {
    account: string;
    again: boolean;
    video?: string;
    cover?: string;
    title?: string;
    content?: string;
    tags?: string[];
  },
): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  if (input.account) {
    if ('account' in op.params) params.account = input.account;
    else if ('account_id' in op.params) params.account_id = input.account;
    else params.account = input.account;
  }
  if (input.again) {
    if ('again' in op.params) params.again = true;
    else if ('force' in op.params) params.force = true;
  }
  if (input.video && 'video' in op.params) params.video = input.video;
  if (input.cover && 'cover' in op.params) params.cover = input.cover;
  if (input.title && 'title' in op.params) params.title = input.title;
  if (input.content !== undefined && input.content !== '' && 'content' in op.params) params.content = input.content;
  if (input.tags && input.tags.length > 0 && 'tags' in op.params) {
    params.tags = op.params.tags.type === 'strings' ? input.tags : input.tags.join(',');
  }
  return params;
}

defineOp({
  name: 'upload',
  cli: ['upload'],
  summary: '不打开 OnSet 项目，直接用已安装的上传插件上传发布包、收件箱条目或本地视频',
  description: `三选一指定待上传内容：--bundle <.onset-publish.zip>、--inbox <收件箱ID> 或 --video <本地视频>；
执行登录或账号管理等无素材操作时可直接用 --op login / --op accounts / --op remove_account。
默认自动挑选插件的主上传操作（prepare / upload / publish / send），也可用 --op 指定；
插件声明了 browser 能力时会自动在纯 CLI 模式下启动独立隔离浏览器宿主（默认 --headless，可选 --headed）。`,
  examples: [
    'upload({"station": "xiaohongshu-upload", "op": "login"})',
    'upload({"station": "xiaohongshu-upload", "account": "main", "bundle": "demo.onset-publish.zip"})',
    'upload({"station": "douyin-upload", "inbox": "pub-20261218010203-ab12cd"})',
    'upload({"station": "bilibili-upload", "video": "clip.mp4", "title": "独立视频", "tags": "AI,效率", "headed": true})',
  ],
  scopes: ['cli'],
  params: {
    station: {
      type: 'string',
      description: '已安装的上传插件 ID（如 xiaohongshu-upload）',
      required: true,
      positional: 0,
    },
    op: { type: 'string', description: '指定插件操作名（默认自动选 prepare / upload / send）' },
    account: { type: 'string', description: '上传账号 ID（当插件操作接受 account / account_id 参数时透传）' },
    bundle: { type: 'string', description: '便携发布包（.onset-publish.zip）路径' },
    inbox: { type: 'string', description: '发布收件箱条目 ID' },
    video: { type: 'string', description: '独立本地视频文件路径（.mp4 等）' },
    cover: { type: 'string', description: '可选封面图片路径（配合 --video）' },
    title: { type: 'string', description: '视频主标题（配合 --video）' },
    content: { type: 'string', description: '视频简介 / 正文（配合 --video）' },
    tags: { type: 'string', description: '话题标签（逗号分隔，配合 --video）' },
    xhs_title: { type: 'string', description: '小红书专用短标题' },
    douyin_title: { type: 'string', description: '抖音专用标题' },
    bilibili_title: { type: 'string', description: 'B 站专用标题' },
    again: { type: 'boolean', description: '忽略重复上传检测再次执行（当插件支持 again 参数时透传）', default: false },
    headed: { type: 'boolean', description: '以有界面窗口打开独立浏览器（需本机图形显示环境）', default: false },
    headless: { type: 'boolean', description: '以无头模式运行独立浏览器（默认，适合远程/无显示环境）', default: false },
  },
  run: async (p, { out, err, signal }) => {
    const headed = bool(p.headed);
    const headless = bool(p.headless);
    resolveCliBrowserMode(headed, headless);

    const stationId = str(p.station).trim();
    const explicitOp = str(p.op).trim();
    const bundlePath = str(p.bundle).trim();
    const inboxId = str(p.inbox).trim();
    const videoPath = str(p.video).trim();
    const chosen = [bundlePath, inboxId, videoPath].filter(Boolean).length;
    if (chosen > 1) throw new ParamError('--bundle、--inbox 与 --video 只能三选一');

    const { stations, problems } = flow.loadStations(process.env);
    const station = stations.find((x) => x.manifest.id === stationId);
    if (!station) {
      const why = problems.find((x) => x.id === stationId);
      throw new Error(why?.message ?? `没有装插件 ${stationId}`);
    }
    const op = pickUploadOp(station, explicitOp);
    const account = str(p.account).trim();
    const again = bool(p.again);

    // 显式指定了无需视频素材的无项目操作（如 --op login / accounts / open_account / remove_account）：直接执行。
    const isMediaFreeOp = Boolean(explicitOp) && op.project === false && !('video' in op.params);
    if (chosen === 0) {
      if (!isMediaFreeOp) {
        throw new ParamError('请指定 --bundle <zip>、--inbox <id> 或 --video <mp4> 之一');
      }
      const opParams = buildDirectParams(op, { account, again });
      const res = await runStationOpWithCliBrowser({
        root: '',
        stationID: stationId,
        opName: op.name,
        params: opParams,
        out,
        err,
        signal,
        env: process.env,
        headed,
        headless,
      });
      if (!res.ok) throw new Error(res.error ?? '插件操作失败');
      return { data: { station: stationId, op: op.name, mode: 'projectless', result: res.data ?? null } };
    }

    const tagsList = publishbundle.normalizeTags(str(p.tags));

    // 兼容两代插件协议：
    // - v2 无项目直传插件（op.project === false 且声明 video 参数）：无论来源是 --video、--bundle 还是 --inbox，均解析视频绝对路径与文案后以空 project_root 执行；
    // - v1 工作区插件：以 inbox 目录或临时迷你工作区作为 project_root 执行。
    const isV2Direct = op.project === false && 'video' in op.params;
    if (videoPath && isV2Direct) {
      const absVideo = path.resolve(videoPath);
      if (!fs.existsSync(absVideo) || !fs.statSync(absVideo).isFile()) {
        throw new ParamError(`视频文件不存在：${absVideo}`);
      }
      const absCover = str(p.cover).trim() ? path.resolve(str(p.cover).trim()) : undefined;
      if (absCover && (!fs.existsSync(absCover) || !fs.statSync(absCover).isFile())) {
        throw new ParamError(`封面文件不存在：${absCover}`);
      }
      const opParams = buildDirectParams(op, {
        account,
        again,
        video: absVideo,
        cover: absCover,
        title: str(p.title).trim() || path.basename(absVideo, path.extname(absVideo)),
        content: str(p.content),
        tags: tagsList,
      });
      const res = await runStationOpWithCliBrowser({
        root: '',
        stationID: stationId,
        opName: op.name,
        params: opParams,
        out,
        err,
        signal,
        env: process.env,
        headed,
        headless,
        allowedFiles: [absVideo, ...(absCover ? [absCover] : [])],
      });
      if (!res.ok) throw new Error(res.error ?? '上传操作失败');
      return { data: { station: stationId, op: op.name, mode: 'projectless', result: res.data ?? null } };
    }

    let workspaceDir = '';
    let cleanupDir = '';
    try {
      if (inboxId) {
        workspaceDir = studio.resolveInboxItemDir(inboxId);
      } else if (bundlePath) {
        cleanupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-upload-bundle-'));
        workspaceDir = path.join(cleanupDir, 'work');
        publishbundle.unpackPublishBundle(bundlePath, workspaceDir);
      } else {
        cleanupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-upload-video-'));
        workspaceDir = path.join(cleanupDir, 'work');
        const platformTitles: Record<string, string> = {};
        if (str(p.xhs_title).trim()) platformTitles.xiaohongshu = str(p.xhs_title).trim();
        if (str(p.douyin_title).trim()) platformTitles.douyin = str(p.douyin_title).trim();
        if (str(p.bilibili_title).trim()) platformTitles.bilibili = str(p.bilibili_title).trim();
        publishbundle.packPublishBundle({
          videoPath,
          coverPath: str(p.cover).trim() || undefined,
          title: str(p.title).trim() || undefined,
          content: str(p.content),
          tags: tagsList,
          platformTitles: Object.keys(platformTitles).length > 0 ? platformTitles : undefined,
          outPath: workspaceDir,
          dirMode: true,
        });
      }

      if (isV2Direct) {
        const draft = publishbundle.parsePublishDraft(
          fs.readFileSync(path.join(workspaceDir, 'publish.md'), 'utf8'),
          path.join(workspaceDir, 'publish.md'),
        );
        const absVideo = path.resolve(workspaceDir, draft.video.path);
        const absCover = draft.cover_path ? path.resolve(workspaceDir, draft.cover_path) : undefined;
        const opParams = buildDirectParams(op, {
          account,
          again,
          video: absVideo,
          cover: absCover,
          title: str(p.title).trim() || draft.primary_title,
          content: str(p.content) || draft.introduction,
          tags: tagsList.length > 0 ? tagsList : draft.hashtags,
        });
        const res = await runStationOpWithCliBrowser({
          root: '',
          stationID: stationId,
          opName: op.name,
          params: opParams,
          out,
          err,
          signal,
          env: process.env,
          headed,
          headless,
          allowedFiles: [absVideo, ...(absCover ? [absCover] : [])],
        });
        if (!res.ok) throw new Error(res.error ?? '上传操作失败');
        return {
          data: {
            station: stationId,
            op: op.name,
            mode: 'projectless',
            ...(inboxId ? { inbox: inboxId } : {}),
            result: res.data ?? null,
          },
        };
      }

      const opParams = buildDirectParams(op, { account, again });
      const res = await runStationOpWithCliBrowser({
        root: workspaceDir,
        stationID: stationId,
        opName: op.name,
        params: opParams,
        out,
        err,
        signal,
        env: process.env,
        headed,
        headless,
      });
      if (!res.ok) throw new Error(res.error ?? '上传操作失败');
      return {
        data: {
          station: stationId,
          op: op.name,
          mode: inboxId ? 'inbox' : bundlePath ? 'bundle' : 'local-video',
          ...(inboxId ? { inbox: inboxId } : {}),
          result: res.data ?? null,
        },
      };
    } finally {
      if (cleanupDir) removeTree(cleanupDir);
    }
  },
});
