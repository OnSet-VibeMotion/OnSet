import './testsupport';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { installStation, writeStationForTest } from '../flow';
import { packPublishBundle, parsePublishDraft } from '../publishbundle';
import { writeShellFixture } from '../testsupport/windowsfixtures';
import { resolveInboxItemDir } from './publish_inbox_store';
import { send, setEnv, startStudio, studioRequest, tempDir, waitStudioTask, writeStudioPNG } from './testsupport';

const fake = path.join(__dirname, '..', 'flow', 'testdata', 'fake-publisher');

describe('publish inbox API (projectless standalone upload center)', () => {
  it('supports bundle import, local video add, draft edit -> publish.md sync, media streaming, and delete without any open project', async () => {
    setEnv('ONSET_PUBLISH_INBOX_DIR', tempDir());
    const configPath = path.join(tempDir(), 'projects.json');
    const s = startStudio({ configPath });

    // 1. 打包一个独立发布包并通过路径导入
    const src = tempDir();
    const video = path.join(src, 'demo.mp4');
    const cover = path.join(src, 'cover.png');
    fs.writeFileSync(video, Buffer.from('FAKE-VIDEO-DATA-1234'));
    writeStudioPNG(cover, 1080, 1440);
    const bundleZip = path.join(src, 'demo.onset-publish.zip');
    packPublishBundle({
      videoPath: video,
      coverPath: cover,
      title: '发布包原始标题',
      content: '发布包正文',
      tags: ['片场', '教程'],
      platformTitles: { xiaohongshu: '小红书短标题' },
      outPath: bundleZip,
    });

    const imported = await studioRequest(
      s,
      'POST',
      '/api/publish-inbox/import-bundle',
      JSON.stringify({ path: bundleZip }),
    );
    expect(imported.status).toBe(201);
    const item = imported.body.item;
    expect(item.source_kind).toBe('bundle');
    expect(item.draft.primary_title).toBe('发布包原始标题');
    expect(item.video_url).toContain(`/api/publish-inbox/${item.id}/media?role=video`);
    expect(item.cover_url).toContain(`/api/publish-inbox/${item.id}/media?role=cover`);

    // 2. 从本地视频直接添加第二条
    const localVideo = path.join(src, 'clip2.mp4');
    fs.writeFileSync(localVideo, Buffer.from('LOCAL-VIDEO-CLIP2'));
    const added = await studioRequest(
      s,
      'POST',
      '/api/publish-inbox/from-local',
      JSON.stringify({
        video_path: localVideo,
        title: '独立本地视频',
        content: '直接拖进来的 MP4',
        tags: 'AI, 效率',
      }),
    );
    expect(added.status).toBe(201);
    const item2 = added.body.item;
    expect(item2.source_kind).toBe('local-video');
    expect(item2.draft.hashtags).toEqual(['AI', '效率']);

    // 确认 projects.json 保持干净（独立上传条目绝不污染项目列表）
    const projects = await studioRequest(s, 'GET', '/api/projects');
    expect(projects.body.projects).toEqual([]);

    // 3. 列表按更新时间倒序返回 2 条
    const list = await studioRequest(s, 'GET', '/api/publish-inbox');
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(2);

    // 4. PATCH 更新文案并确认 publish.md 已原子重生成
    const patched = await studioRequest(
      s,
      'PATCH',
      `/api/publish-inbox/${item.id}`,
      JSON.stringify({
        primary_title: '更新后的主标题',
        introduction: '更新后的简介',
        hashtags: ['片场', '新标签'],
        platform_titles: { xiaohongshu: '小红书新短题', douyin: '抖音新标题' },
      }),
    );
    expect(patched.status).toBe(200);
    expect(patched.body.item.draft.primary_title).toBe('更新后的主标题');
    const inboxRoot = resolveInboxItemDir(item.id);
    const parsedOnDisk = parsePublishDraft(fs.readFileSync(path.join(inboxRoot, 'publish.md'), 'utf8'));
    expect(parsedOnDisk.primary_title).toBe('更新后的主标题');
    expect(parsedOnDisk.introduction).toBe('更新后的简介');
    expect(parsedOnDisk.hashtags).toEqual(['片场', '新标签']);
    expect(parsedOnDisk.platform_titles).toEqual({ douyin: '抖音新标题', xiaohongshu: '小红书新短题' });

    // 5. 媒体流预览（video 与 cover）
    const videoRes = await send(s, 'GET', `/api/publish-inbox/${item.id}/media?role=video`);
    expect(videoRes.status).toBe(200);
    expect(await videoRes.text()).toBe('FAKE-VIDEO-DATA-1234');
    const coverRes = await send(s, 'GET', `/api/publish-inbox/${item.id}/media?role=cover`);
    expect(coverRes.status).toBe(200);
    expect(coverRes.headers.get('Content-Type')).toContain('image/png');

    // 6. multipart 导入发布包
    const form = new FormData();
    form.append('file', new Blob([fs.readFileSync(bundleZip)]), 'demo.onset-publish.zip');
    form.append('label', '拖入的发布包');
    const mpRes = await send(s, 'POST', '/api/publish-inbox/import-bundle', form);
    expect(mpRes.status).toBe(201);
    const mpJson = (await mpRes.json()) as { item: { id: string; label: string } };
    expect(mpJson.item.label).toBe('拖入的发布包');

    // 7. POST /cover 空对象返回 400（不误删已有封面），非法 path 类型返回 400（非 500）
    expect((await studioRequest(s, 'POST', `/api/publish-inbox/${item.id}/cover`, '{}')).status).toBe(400);
    expect((await studioRequest(s, 'POST', '/api/publish-inbox/import-bundle', '{"path":123}')).status).toBe(400);
    // 修改原始本地视频不应篡改收件箱里的独立快照
    fs.writeFileSync(localVideo, Buffer.from('MUTATED-SOURCE-VIDEO'));
    const snapRes = await send(s, 'GET', `/api/publish-inbox/${item2.id}/media?role=video`);
    expect(await snapRes.text()).toBe('LOCAL-VIDEO-CLIP2');

    // 8. 删除条目
    const delRes = await studioRequest(s, 'DELETE', `/api/publish-inbox/${item2.id}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.deleted).toBe(item2.id);
    expect((await studioRequest(s, 'GET', `/api/publish-inbox/${item2.id}`)).status).toBe(404);
    s.shutdown();
  });

  it('executes existing upload station ops, reads files, and serves station UI/media scoped to inbox with ZERO open project', async () => {
    setEnv('ONSET_PUBLISH_INBOX_DIR', tempDir());
    setEnv('ONSET_STATIONS_DIR', tempDir());
    const stationDir = path.join(tempDir(), 'fake-publisher');
    fs.cpSync(fake, stationDir, { recursive: true });
    fs.writeFileSync(path.join(stationDir, 'ui', 'app.js'), 'window.uploadCenterReady = true;\n');
    fs.writeFileSync(path.join(stationDir, 'ui', 'style.css'), '.accounts { display: flex; }\n');
    installStation(`link:${stationDir}`);

    const s = startStudio({ configPath: path.join(tempDir(), 'projects.json') });
    const bin = tempDir();
    const log = path.join(bin, 'op.log');
    s.config.executable = writeShellFixture(
      path.join(bin, 'onset'),
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\nmkdir -p production/publish\nprintf '{"ok":true}' > production/publish/receipts.json\ncase "$*" in *'"op":"accounts"'*) printf '\\000am-result {"ok":true,"exit_code":0,"data":{"accounts":[{"id":"creator-1","name":"小号"}]}}\\n' ;; *) printf '上传完成\\n\\000am-result {"ok":true,"exit_code":0,"data":{"message":"已上传到抖音"}}\\n' ;; esac\n`,
    );

    const src = tempDir();
    const video = path.join(src, 'standalone.mp4');
    fs.writeFileSync(video, Buffer.from('VIDEO-PAYLOAD'));
    const created = await studioRequest(
      s,
      'POST',
      '/api/publish-inbox/from-local',
      JSON.stringify({ video_path: video, title: '无项目直接上传测试' }),
    );
    const inboxId = created.body.item.id as string;
    const inboxRoot = resolveInboxItemDir(inboxId);

    // 1. 无项目打开时也能列出 publish 槽位上传插件
    const stRes = await studioRequest(s, 'GET', `/api/publish-inbox/${inboxId}/stations`);
    expect(stRes.status).toBe(200);
    const fp = stRes.body.stations.find((x: { id: string }) => x.id === 'fake-publisher');
    expect(fp).toBeDefined();
    expect(fp.slots.some((sl: { at: string }) => sl.at === 'publish')).toBe(true);

    // 2. HTML 入口仍要项目或有效 inbox；它引用的静态资源不带 ?inbox=，也只从插件页面目录读取。
    const uiRes = await send(s, 'GET', `/station-ui/fake-publisher/ui/slot.html?inbox=${inboxId}`);
    expect(uiRes.status).toBe(200);
    for (const html of ['slot.html', 'index.html']) {
      expect((await send(s, 'GET', `/station-ui/fake-publisher/ui/${html}`)).status).toBe(404);
    }
    for (const [file, type, body] of [
      ['app.js', 'text/javascript; charset=utf-8', 'window.uploadCenterReady = true;\n'],
      ['style.css', 'text/css; charset=utf-8', '.accounts { display: flex; }\n'],
    ]) {
      const asset = await send(s, 'GET', `/station-ui/fake-publisher/ui/${file}`);
      expect(asset.status, file).toBe(200);
      expect(asset.headers.get('Content-Type')).toBe(type);
      expect(asset.headers.get('Content-Security-Policy')).toBe(uiRes.headers.get('Content-Security-Policy'));
      expect(asset.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(await asset.text()).toBe(body);
    }
    for (const bad of [
      '/station-ui/fake-publisher/ui/../bin/publish.cjs',
      '/station-ui/fake-publisher/ui/%2E%2E%2Fbin%2Fpublish.cjs',
      '/station-ui/fake-publisher/onset-station.json',
      '/station-ui/fake-publisher/bin/publish.cjs',
      '/station-ui/fake-publisher/ui/.secret.js',
      '/station-ui/nope/ui/app.js',
    ]) {
      expect((await send(s, 'GET', bad)).status, bad).toBe(404);
    }

    // 3. 插件页面按声明范围读取收件箱内的 publish.md
    const readRes = await studioRequest(
      s,
      'GET',
      `/api/publish-inbox/${inboxId}/stations/fake-publisher/read?path=publish.md`,
    );
    expect(readRes.status).toBe(200);
    expect(readRes.body.text).toContain('无项目直接上传测试');
    expect((await studioRequest(s, 'GET', '/api/stations/fake-publisher/read?path=publish.md')).status).toBe(404);
    // 拒绝越权路径
    expect(
      (await studioRequest(s, 'GET', `/api/publish-inbox/${inboxId}/stations/fake-publisher/read?path=../etc/passwd`))
        .status,
    ).toBe(403);

    // 4. station-media 经 ?inbox=<id> 放行声明过的媒体文件
    fs.mkdirSync(path.join(inboxRoot, 'production', 'publish'), { recursive: true });
    fs.writeFileSync(path.join(inboxRoot, 'production', 'publish', 'thumb.png'), 'PNG-BYTES');
    const mediaRes = await send(
      s,
      'GET',
      `/station-media/fake-publisher/production/publish/thumb.png?inbox=${inboxId}`,
    );
    expect(mediaRes.status).toBe(200);
    expect(await mediaRes.text()).toBe('PNG-BYTES');
    expect((await send(s, 'GET', '/station-media/fake-publisher/production/publish/thumb.png')).status).toBe(404);

    // 5. 在无项目打开时执行现有上传插件操作（project_root 为 inboxRoot）
    const started = await studioRequest(
      s,
      'POST',
      `/api/publish-inbox/${inboxId}/stations/fake-publisher/ops/send`,
      JSON.stringify({ params: { platform: 'douyin' } }),
    );
    expect(started.status).toBe(202);
    const task = await waitStudioTask(s, started.body.task_id);
    expect(task.status).toBe('succeeded');
    const argsText = fs.readFileSync(log, 'utf8');
    expect(argsText).toContain('station_run');
    expect(argsText).toContain(inboxRoot);
    expect(argsText).toContain('"op":"send"');

    // 6. 执行后 inbox 的 stations 接口记录了 last_run
    const after = await studioRequest(s, 'GET', `/api/publish-inbox/${inboxId}/stations`);
    const sendOp = after.body.stations
      .find((x: { id: string }) => x.id === 'fake-publisher')
      .ops.find((o: { name: string }) => o.name === 'send');
    expect(sendOp.last_run).toMatchObject({ ok: true });

    // 7. onset.list('accounts') 走的 inbox 列表操作也把用户级 last_run 回读给无项目页面。
    const accountsStarted = await studioRequest(
      s,
      'POST',
      `/api/publish-inbox/${inboxId}/stations/fake-publisher/ops/accounts`,
      '{"params":{}}',
    );
    expect(accountsStarted.status).toBe(202);
    const accountsTask = await waitStudioTask(s, accountsStarted.body.task_id);
    expect(accountsTask).toMatchObject({ status: 'succeeded' });
    expect(accountsTask.result).toBeUndefined();
    const withAccounts = await studioRequest(s, 'GET', `/api/publish-inbox/${inboxId}/stations`);
    const accountsOp = withAccounts.body.stations
      .find((x: { id: string }) => x.id === 'fake-publisher')
      .ops.find((o: { name: string }) => o.name === 'accounts');
    expect(accountsOp.last_run).toMatchObject({
      ok: true,
      data: { accounts: [{ id: 'creator-1', name: '小号' }] },
    });
    s.shutdown();
  });

  it('supports forward-compatible projectless upload ops (project: false with direct video/title/content/tags params)', async () => {
    setEnv('ONSET_STATIONS_DIR', tempDir());
    const v2Station = writeStationForTest({
      'onset-station.json': JSON.stringify({
        id: 'v2-direct-uploader',
        version: '0.2.0',
        name: '直传助手 V2',
        after: 'publish',
        ops: [
          {
            name: 'upload_direct',
            summary: '直接上传本地视频（无需项目）',
            trigger: 'user',
            project: false,
            command: ['{node}', 'bin/upload.cjs'],
            params: {
              video: { type: 'string', description: '视频路径', required: true },
              cover: { type: 'string', description: '封面路径' },
              title: { type: 'string', description: '标题' },
              content: { type: 'string', description: '简介' },
              tags: { type: 'strings', description: '话题列表' },
            },
          },
        ],
      }),
      'bin/upload.cjs': 'console.log("ok");',
    });
    installStation(`link:${v2Station}`);

    const s = startStudio({ configPath: path.join(tempDir(), 'projects.json') });
    const bin = tempDir();
    const log = path.join(bin, 'v2.log');
    s.config.executable = writeShellFixture(
      path.join(bin, 'onset'),
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\nprintf '直传成功\\n\\000am-result {"ok":true,"exit_code":0,"data":{"message":"直传成功"}}\\n'\n`,
    );

    const started = await studioRequest(
      s,
      'POST',
      '/api/stations/v2-direct-uploader/ops/upload_direct',
      JSON.stringify({
        params: {
          video: '/tmp/clip.mp4',
          cover: '/tmp/cover.png',
          title: '直传标题',
          content: '直传正文',
          tags: ['片场', '直传'],
        },
      }),
    );
    expect(started.status).toBe(202);
    const task = await waitStudioTask(s, started.body.task_id);
    expect(task.status).toBe('succeeded');
    expect(task.result).toEqual({ message: '直传成功' });
    const argsText = fs.readFileSync(log, 'utf8');
    expect(argsText).toContain('"project_root":""');
    expect(argsText).toContain('/tmp/clip.mp4');
    expect(argsText).toContain('直传标题');

    // last_run 正确记录在无项目状态下
    const listed = await studioRequest(s, 'GET', '/api/stations');
    const op = listed.body.stations
      .find((x: { id: string }) => x.id === 'v2-direct-uploader')
      .ops.find((o: { name: string }) => o.name === 'upload_direct');
    expect(op.last_run).toMatchObject({ ok: true });
    s.shutdown();
  });

  it('refuses deleting an inbox item while a station task is actively running on it', async () => {
    setEnv('ONSET_PUBLISH_INBOX_DIR', tempDir());
    const s = startStudio({ configPath: path.join(tempDir(), 'projects.json') });
    const src = tempDir();
    const video = path.join(src, 'busy.mp4');
    fs.writeFileSync(video, Buffer.from('BUSY-VIDEO'));
    const created = await studioRequest(
      s,
      'POST',
      '/api/publish-inbox/from-local',
      JSON.stringify({ video_path: video, title: '上传中的条目' }),
    );
    const inboxId = created.body.item.id as string;
    const inboxRoot = resolveInboxItemDir(inboxId);

    s.beginShared('active-upload-task', inboxRoot, '正在上传');
    try {
      const del = await studioRequest(s, 'DELETE', `/api/publish-inbox/${inboxId}`);
      expect(del.status).toBe(409);
      expect(del.body.code).toBe('busy');
    } finally {
      s.endShared('active-upload-task');
    }
    expect((await studioRequest(s, 'DELETE', `/api/publish-inbox/${inboxId}`)).status).toBe(200);
    s.shutdown();
  });
});
