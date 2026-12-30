/**
 * 便携发布包（.onset-publish.zip）与独立发布收件箱（Publish Inbox）CLI 命令：
 *   onset publish pack / unpack / inspect
 *   onset publish inbox list / add / remove
 *
 * 全部仅挂在 cli 档位（scopes: ['cli']），对编排工具 MCP 紧凑 Schema 保持 +0 B 增量。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as mediaprobe from '@onset/engine/mediaprobe';
import * as publishbundle from '@onset/engine/publishbundle';
import * as studio from '@onset/engine/studio';
import { currentEnvironment } from './cli';
import { defineGroup } from './ops/cli';
import { bool, str } from './ops/common';
import { defineOp, isParamProvided, ParamError } from './ops/op';
import { maybeExportReviewPreview, ReviewPreviewCliParams } from './review_preview_cli';

defineGroup({
  path: ['publish'],
  summary: '便携发布包（.onset-publish.zip）打包、检视、解包与独立发布收件箱',
  description:
    '把成片、封面与 publish.md 打成轻量便携发布包，或直接管理本机独立上传中心的发布收件箱，无需搬运整个制作工程。',
});

defineGroup({
  path: ['publish', 'inbox'],
  summary: '管理本机独立上传中心的发布收件箱（不依赖项目）',
  description: '列出、导入或移除本机发布收件箱中的待上传视频；添加后立即出现在桌面客户端「上传中心」。',
});

function collectPlatformTitles(p: Record<string, unknown>): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  const xhs = str(p.xhs_title).trim();
  const dy = str(p.douyin_title).trim();
  const bili = str(p.bilibili_title).trim();
  if (xhs) out.xiaohongshu = xhs;
  if (dy) out.douyin = dy;
  if (bili) out.bilibili = bili;
  return Object.keys(out).length > 0 ? out : undefined;
}

defineOp({
  name: 'publish_pack',
  cli: ['publish', 'pack'],
  summary: '把项目成片或任意本地视频打成轻量便携发布包（.onset-publish.zip）',
  description: `支持两种来源：
1) --project <目录>（省略 --video 时默认当前目录）：读取 publish.md、成片与封面，只打包 publish.md 与媒体文件，自动剥离 scenes/、voice/、缓存与 .env 密钥；
2) --video <文件.mp4>：对任意独立本地视频生成规范 publish.md 并打包。
加 --dir 导出为未压缩便携目录。`,
  examples: [
    'publish_pack({"project": ".", "out": "demo.onset-publish.zip"})',
    'publish_pack({"video": "clip.mp4", "title": "我的视频", "tags": "AI,效率", "out": "clip.onset-publish.zip"})',
  ],
  scopes: ['cli'],
  params: {
    project: { type: 'string', description: '源 OnSet 项目目录（不传 --video 时默认当前目录）' },
    video: { type: 'string', description: '独立本地视频路径（.mp4 / .mov / .mkv / .webm）' },
    cover: { type: 'string', description: '可选封面图片路径（.png / .jpg / .webp）' },
    title: { type: 'string', description: '主标题（项目模式可选覆盖；本地视频模式缺省取文件名）' },
    content: { type: 'string', description: '视频简介 / 正文' },
    tags: { type: 'string', description: '话题标签（逗号分隔，如 "AI,片场"）' },
    platform: { type: 'string', description: '主发布平台（如 xiaohongshu / douyin / bilibili）' },
    xhs_title: { type: 'string', description: '小红书专用短标题（建议 ≤20 字）' },
    douyin_title: { type: 'string', description: '抖音专用标题（建议 ≤30 字）' },
    bilibili_title: { type: 'string', description: 'B 站专用标题' },
    out: { type: 'string', description: '输出路径（默认当前目录下 <名称>.onset-publish.zip）' },
    dir: { type: 'boolean', description: '导出为未压缩便携目录而非 ZIP', default: false },
    ...ReviewPreviewCliParams,
  },
  run: async (p, { out, signal }) => {
    const projectDir = str(p.project).trim();
    const videoPath = str(p.video).trim();
    if (projectDir && videoPath) throw new ParamError('--project 与 --video 不能同时指定');
    const resolvedProject = !videoPath ? projectDir || '.' : '';
    const dirMode = bool(p.dir);
    const outPath = str(p.out).trim() || publishbundle.defaultPublishBundlePath(videoPath || resolvedProject, dirMode);

    const res = publishbundle.packPublishBundle({
      projectDir: resolvedProject || undefined,
      videoPath: videoPath || undefined,
      coverPath: isParamProvided(p, 'cover') ? str(p.cover).trim() || undefined : undefined,
      title: isParamProvided(p, 'title') ? str(p.title) : undefined,
      content: isParamProvided(p, 'content') ? str(p.content) : undefined,
      tags: isParamProvided(p, 'tags') ? str(p.tags) : undefined,
      platform: isParamProvided(p, 'platform') ? str(p.platform).trim() || undefined : undefined,
      platformTitles: collectPlatformTitles(p),
      outPath,
      dirMode,
    });
    out.write(
      `已打包便携发布包（${res.mode}，${res.file_count} 个文件，${res.bytes} 字节）：${res.bundle_path}\n` +
        `  标题：${res.title}\n` +
        `  视频：${res.video_path}（sha256: ${res.video_sha256.slice(0, 12)}…）\n`,
    );
    let preview: mediaprobe.ReviewPreviewResult | null = null;
    if (bool(p.preview)) {
      let srcVideo = videoPath;
      if (!srcVideo && res.mode === 'dir') {
        srcVideo = path.join(res.bundle_path, res.video_path);
      } else if (!srcVideo && resolvedProject) {
        const candidates: string[] = [];
        const publishMd = path.join(resolvedProject, 'publish.md');
        if (fs.existsSync(publishMd)) {
          try {
            const parsed = publishbundle.parsePublishDraft(fs.readFileSync(publishMd, 'utf8'), publishMd);
            if (parsed.video.path) candidates.push(parsed.video.path);
          } catch {
            // 回退至标准成片候选路径
          }
        }
        candidates.push('final.mp4', 'production/audio/candidate.mp4');
        const hit = candidates.find((rel) => fs.existsSync(path.join(resolvedProject, rel)));
        if (hit) srcVideo = path.join(resolvedProject, hit);
      }
      if (!srcVideo || !fs.existsSync(srcVideo)) {
        throw new Error('导出复查预览失败：无法定位打包所用的源视频文件');
      }
      preview = await maybeExportReviewPreview(mediaprobe.newToolchain(currentEnvironment()), srcVideo, p, out, {
        defaultOutDir: path.dirname(res.bundle_path),
        signal,
      });
    }
    return { data: preview ? { ...res, preview } : res };
  },
});

defineOp({
  name: 'publish_inspect',
  cli: ['publish', 'inspect'],
  summary: '检视便携发布包（.onset-publish.zip）的清单与 publish.md 元数据（不解包）',
  description:
    '只读取归档内的 onset-publish-bundle.json 清单与 publish.md，校验每个文件的字节数与 SHA-256，不向磁盘写入任何文件。加 --json 输出完整清单、文件列表与解析后的发布草稿。',
  examples: ['publish_inspect({"bundle": "demo.onset-publish.zip"})'],
  scopes: ['cli'],
  params: {
    bundle: { type: 'string', description: '便携发布包路径', required: true, positional: 0 },
  },
  run: (p, { out }) => {
    const res = publishbundle.inspectPublishBundle(str(p.bundle));
    out.write(
      `发布包：${res.bundle_path}\n` +
        `  标题：${res.draft.primary_title || '（空）'}\n` +
        `  视频：${res.manifest.videoPath}（sha256: ${res.manifest.videoSha256.slice(0, 12)}…）\n` +
        `  封面：${res.manifest.coverPath || '（无）'}\n` +
        `  标签：${res.draft.hashtags.join(', ') || '（无）'}\n` +
        `  文件数：${res.files.length}\n`,
    );
    return { data: res };
  },
});

defineOp({
  name: 'publish_unpack',
  cli: ['publish', 'unpack'],
  summary: '校验 SHA-256 并安全解包便携发布包到指定目录',
  description:
    '严格校验 ZIP 结构、路径穿越（zip-slip）、文件数与体积上限及每个文件的 SHA-256，校验全部通过后原子落盘到目标目录。默认拒绝覆盖非空目录，传 --overwrite 可强制替换。',
  examples: ['publish_unpack({"bundle": "demo.onset-publish.zip", "out": "./unpacked"})'],
  scopes: ['cli'],
  params: {
    bundle: { type: 'string', description: '便携发布包路径', required: true, positional: 0 },
    out: { type: 'string', description: '目标解包目录', required: true },
    overwrite: { type: 'boolean', description: '目标目录非空时允许覆盖', default: false },
  },
  run: (p, { out }) => {
    const res = publishbundle.unpackPublishBundle(str(p.bundle), str(p.out), { overwrite: bool(p.overwrite) });
    out.write(`已安全解包发布包（${res.file_count} 个文件，${res.bytes} 字节）→ ${res.destination}\n`);
    return { data: res };
  },
});

defineOp({
  name: 'publish_inbox_list',
  cli: ['publish', 'inbox', 'list'],
  summary: '列出本机独立发布收件箱中的所有待上传条目',
  description:
    '读取本机用户级发布收件箱（<数据目录>/publish-inbox，可用 ONSET_PUBLISH_INBOX_DIR 覆盖），按更新时间倒序列出每条待上传视频的 ID、来源、标题与各上传插件状态，不依赖任何项目。',
  examples: ['publish_inbox_list({})'],
  scopes: ['cli'],
  params: {},
  run: (_p, { out }) => {
    const items = studio.listInboxMetas().map((m) => studio.serializeInboxItem(m));
    if (items.length === 0) {
      out.write('发布收件箱为空\n');
    } else {
      for (const item of items) {
        const draft = item.draft as publishbundle.PublishDraftData;
        out.write(`${String(item.id)}  [${String(item.source_kind)}]  ${draft.primary_title || String(item.label)}\n`);
      }
    }
    return { data: { inbox_dir: studio.publishInboxDir(), items } };
  },
});

defineOp({
  name: 'publish_inbox_add',
  cli: ['publish', 'inbox', 'add'],
  summary: '把便携发布包（.onset-publish.zip）或本地视频加入本机发布收件箱',
  description: `可直接传位置参数（自动识别 .zip 发布包、目录或本地视频），或显式指定 --bundle / --video。
加入后立即出现在桌面客户端「上传中心」，无需打开任何 OnSet 项目。`,
  examples: [
    'publish_inbox_add({"source": "demo.onset-publish.zip"})',
    'publish_inbox_add({"video": "clip.mp4", "title": "演示视频", "tags": "AI,片场"})',
  ],
  scopes: ['cli'],
  params: {
    source: { type: 'string', description: '发布包 .zip、便携目录或本地视频路径（可选）', positional: 0 },
    bundle: { type: 'string', description: '显式指定便携发布包 .zip 路径' },
    video: { type: 'string', description: '显式指定本地视频路径' },
    cover: { type: 'string', description: '可选封面图片路径' },
    title: { type: 'string', description: '主标题' },
    content: { type: 'string', description: '视频简介 / 正文' },
    tags: { type: 'string', description: '话题标签（逗号分隔）' },
    platform: { type: 'string', description: '主发布平台' },
    xhs_title: { type: 'string', description: '小红书专用短标题' },
    douyin_title: { type: 'string', description: '抖音专用标题' },
    bilibili_title: { type: 'string', description: 'B 站专用标题' },
    label: { type: 'string', description: '收件箱显示名称' },
  },
  run: (p, { out }) => {
    const source = str(p.source).trim();
    const bundleArg = str(p.bundle).trim();
    const videoArg = str(p.video).trim();
    if (!source && !bundleArg && !videoArg) {
      throw new ParamError('请提供发布包路径（--bundle）、本地视频路径（--video）或位置参数');
    }

    const applyExplicitOverrides = (base: studio.PublishInboxMeta): studio.PublishInboxMeta => {
      const platformTitles = collectPlatformTitles(p);
      const hasPatch =
        isParamProvided(p, 'title') ||
        isParamProvided(p, 'content') ||
        isParamProvided(p, 'tags') ||
        isParamProvided(p, 'cover') ||
        isParamProvided(p, 'platform') ||
        Boolean(platformTitles);
      if (!hasPatch) return base;
      return studio.updateInboxItem(base.id, {
        ...(isParamProvided(p, 'title') ? { primary_title: str(p.title) } : {}),
        ...(isParamProvided(p, 'content') ? { introduction: str(p.content) } : {}),
        ...(isParamProvided(p, 'tags') ? { hashtags: str(p.tags) } : {}),
        ...(isParamProvided(p, 'platform') ? { platform: str(p.platform) } : {}),
        ...(isParamProvided(p, 'cover') ? { cover_path: str(p.cover).trim() } : {}),
        ...(platformTitles ? { platform_titles: platformTitles } : {}),
      });
    };

    let meta: studio.PublishInboxMeta;
    const isZip = (f: string) => f.toLowerCase().endsWith('.zip');
    if (bundleArg || (source && isZip(source))) {
      meta = applyExplicitOverrides(
        studio.importBundleToInbox(bundleArg || source, { label: str(p.label).trim() || undefined }),
      );
    } else if (
      !videoArg &&
      source &&
      fs.existsSync(path.resolve(source)) &&
      fs.statSync(path.resolve(source)).isDirectory()
    ) {
      meta = applyExplicitOverrides(studio.importFolderToInbox(source, { label: str(p.label).trim() || undefined }));
    } else {
      meta = studio.addLocalVideoToInbox({
        videoPath: videoArg || source,
        coverPath: str(p.cover).trim() || undefined,
        title: isParamProvided(p, 'title') ? str(p.title).trim() || undefined : undefined,
        content: isParamProvided(p, 'content') ? str(p.content) : undefined,
        tags: isParamProvided(p, 'tags') ? str(p.tags) : undefined,
        platform: isParamProvided(p, 'platform') ? str(p.platform).trim() || undefined : undefined,
        platformTitles: collectPlatformTitles(p),
        label: str(p.label).trim() || undefined,
      });
    }

    const item = studio.serializeInboxItem(meta);
    out.write(`已加入发布收件箱：${meta.id}（${meta.draft.primary_title || meta.label}）\n`);
    return { data: { item } };
  },
});

defineOp({
  name: 'publish_inbox_remove',
  cli: ['publish', 'inbox', 'remove'],
  summary: '从本机发布收件箱移除指定条目',
  description:
    '根据条目 ID 删除本机发布收件箱中的对应目录（含其内部副本视频、封面与 publish.md）；不影响源项目或原始本地视频文件。',
  examples: ['publish_inbox_remove({"id": "pub-20261218010203-ab12cd"})'],
  scopes: ['cli'],
  params: {
    id: { type: 'string', description: '收件箱条目 ID', required: true, positional: 0 },
  },
  run: (p, { out }) => {
    const id = str(p.id).trim();
    studio.deleteInboxItem(id);
    out.write(`已从发布收件箱移除：${id}\n`);
    return { data: { deleted: id } };
  },
});
