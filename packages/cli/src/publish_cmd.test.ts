import fs from 'node:fs';
import path from 'node:path';
import * as flow from '@onset/engine/flow';
import { describe, expect, it } from 'vitest';
import { Buffer as OutBuffer, run, setenv, tempDir } from './testutil';
import { describeTools } from './toolsmcp';

async function runJSON(args: string[]): Promise<{ code: number; json: Record<string, any> }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  const parsed = JSON.parse(out.text.trim()) as Record<string, any>;
  return { code, json: parsed };
}

describe('publish & upload CLI commands', () => {
  it('packs, inspects, unpacks, and manages publish inbox via CLI --json', async () => {
    const root = tempDir();
    setenv('ONSET_PUBLISH_INBOX_DIR', path.join(root, 'inbox'));
    const video = path.join(root, 'clip.mp4');
    const cover = path.join(root, 'cover.png');
    fs.writeFileSync(video, Buffer.from('CLI-VIDEO-BYTES'));
    fs.writeFileSync(cover, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const bundle = path.join(root, 'clip.onset-publish.zip');

    // 1. pack
    const packed = await runJSON([
      'publish',
      'pack',
      '--video',
      video,
      '--cover',
      cover,
      '--title',
      'CLI 打包测试',
      '--content',
      '正文内容',
      '--tags',
      '片场,CLI',
      '--xhs-title',
      '小红书短标题',
      '--out',
      bundle,
    ]);
    expect(packed.code).toBe(0);
    expect(packed.json.ok).toBe(true);
    expect(packed.json.data.bundle_path).toBe(bundle);
    expect(fs.existsSync(bundle)).toBe(true);

    // 2. inspect
    const inspected = await runJSON(['publish', 'inspect', bundle]);
    expect(inspected.code).toBe(0);
    expect(inspected.json.data.draft.primary_title).toBe('CLI 打包测试');
    expect(inspected.json.data.draft.platform_titles).toEqual({ xiaohongshu: '小红书短标题' });
    expect(inspected.json.data.draft.hashtags).toEqual(['片场', 'CLI']);

    // 3. unpack
    const unpackedDir = path.join(root, 'unpacked');
    const unpacked = await runJSON(['publish', 'unpack', bundle, '--out', unpackedDir]);
    expect(unpacked.code).toBe(0);
    expect(fs.existsSync(path.join(unpackedDir, 'publish.md'))).toBe(true);
    expect(fs.readFileSync(path.join(unpackedDir, 'media', 'video.mp4'), 'utf8')).toBe('CLI-VIDEO-BYTES');

    // 4. inbox add / list / remove (不传覆盖参数时保留原 title / introduction / hashtags!)
    const added = await runJSON(['publish', 'inbox', 'add', bundle]);
    expect(added.code).toBe(0);
    const id = added.json.data.item.id as string;
    expect(id).toMatch(/^pub-/);
    expect(added.json.data.item.draft.primary_title).toBe('CLI 打包测试');
    expect(added.json.data.item.draft.introduction).toBe('正文内容');
    expect(added.json.data.item.draft.hashtags).toEqual(['片场', 'CLI']);

    // 4b. 目录导入同时支持显式覆盖参数
    const folderAdded = await runJSON([
      'publish',
      'inbox',
      'add',
      unpackedDir,
      '--title',
      '目录覆盖标题',
      '--tags',
      '新标签',
    ]);
    expect(folderAdded.code).toBe(0);
    expect(folderAdded.json.data.item.draft.primary_title).toBe('目录覆盖标题');
    expect(folderAdded.json.data.item.draft.introduction).toBe('正文内容');
    expect(folderAdded.json.data.item.draft.hashtags).toEqual(['新标签']);
    await runJSON(['publish', 'inbox', 'remove', folderAdded.json.data.item.id as string]);

    // 4c. 项目打包不传 --content/--tags 时保留原 publish.md 的简介与标签
    const projBundle = path.join(root, 'from-proj.onset-publish.zip');
    const projPacked = await runJSON(['publish', 'pack', '--project', unpackedDir, '--out', projBundle]);
    expect(projPacked.code).toBe(0);
    const projInspected = await runJSON(['publish', 'inspect', projBundle]);
    expect(projInspected.json.data.draft.primary_title).toBe('CLI 打包测试');
    expect(projInspected.json.data.draft.introduction).toBe('正文内容');
    expect(projInspected.json.data.draft.hashtags).toEqual(['片场', 'CLI']);

    const listed = await runJSON(['publish', 'inbox', 'list']);
    expect(listed.code).toBe(0);
    expect(listed.json.data.items).toHaveLength(1);
    expect(listed.json.data.items[0].id).toBe(id);

    const removed = await runJSON(['publish', 'inbox', 'remove', id]);
    expect(removed.code).toBe(0);
    expect(removed.json.data.deleted).toBe(id);

    const empty = await runJSON(['publish', 'inbox', 'list']);
    expect(empty.json.data.items).toEqual([]);
  });

  it('runs installed upload plugins via `onset upload` for both v1 publish.md and v2 projectless plugins', async () => {
    const root = tempDir();
    const stationsDir = path.join(root, 'stations');
    setenv('ONSET_STATIONS_DIR', stationsDir);
    setenv('ONSET_PUBLISH_INBOX_DIR', path.join(root, 'inbox'));

    // 安装模拟 v1 上传插件（读 publish.md + 接受 account / again）
    const v1Dir = path.join(root, 'mock-xhs');
    fs.mkdirSync(path.join(v1Dir, 'bin'), { recursive: true });
    fs.writeFileSync(
      path.join(v1Dir, 'onset-station.json'),
      JSON.stringify({
        id: 'mock-xhs-upload',
        version: '0.1.0',
        name: '模拟小红书上传',
        after: 'publish',
        ops: [
          {
            name: 'prepare',
            summary: '上传到小红书',
            trigger: 'user',
            command: ['{node}', 'bin/prepare.cjs'],
            params: {
              account: { type: 'string', description: '账号' },
              again: { type: 'boolean', description: '重复上传' },
            },
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(v1Dir, 'bin', 'prepare.cjs'),
      `const fs = require('node:fs');
const path = require('node:path');
let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  const input = JSON.parse(raw);
  const md = fs.readFileSync(path.join(input.project_root, 'publish.md'), 'utf8');
  console.log('onset-result ' + JSON.stringify({ account: input.params.account, again: Boolean(input.params.again), hasTitle: md.includes('CLI 上传测试') }));
});
`,
    );
    flow.installStation(`link:${v1Dir}`, process.env);

    // 安装模拟 v2 无项目直传插件
    const v2Dir = path.join(root, 'mock-v2');
    fs.mkdirSync(path.join(v2Dir, 'bin'), { recursive: true });
    fs.writeFileSync(
      path.join(v2Dir, 'onset-station.json'),
      JSON.stringify({
        id: 'mock-v2-upload',
        version: '0.2.0',
        name: '模拟无项目直传',
        after: 'publish',
        ops: [
          {
            name: 'upload',
            summary: '直传本地视频',
            trigger: 'user',
            project: false,
            command: ['{node}', 'bin/upload.cjs'],
            params: {
              account: { type: 'string', description: '账号' },
              video: { type: 'string', description: '视频', required: true },
              title: { type: 'string', description: '标题' },
              tags: { type: 'strings', description: '标签' },
            },
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(v2Dir, 'bin', 'upload.cjs'),
      `let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  const input = JSON.parse(raw);
  console.log('onset-result ' + JSON.stringify({ project_root: input.project_root, params: input.params }));
});
`,
    );
    flow.installStation(`link:${v2Dir}`, process.env);

    const video = path.join(root, 'demo.mp4');
    fs.writeFileSync(video, Buffer.from('UPLOAD-VIDEO'));
    const bundle = path.join(root, 'demo.onset-publish.zip');
    await runJSON(['publish', 'pack', '--video', video, '--title', 'CLI 上传测试', '--out', bundle]);

    // v1 插件通过 --bundle 执行
    const r1 = await runJSON(['upload', 'mock-xhs-upload', '--account', 'acc-1', '--bundle', bundle, '--again']);
    expect(r1.code).toBe(0);
    expect(r1.json.data).toMatchObject({
      station: 'mock-xhs-upload',
      op: 'prepare',
      mode: 'bundle',
      result: { account: 'acc-1', again: true, hasTitle: true },
    });

    // v2 无项目插件通过 --video 直传
    const r2 = await runJSON([
      'upload',
      'mock-v2-upload',
      '--account',
      'acc-2',
      '--video',
      video,
      '--title',
      '无项目直传标题',
      '--tags',
      'AI,片场',
    ]);
    expect(r2.code).toBe(0);
    expect(r2.json.data).toMatchObject({
      station: 'mock-v2-upload',
      op: 'upload',
      mode: 'projectless',
      result: {
        project_root: '',
        params: { account: 'acc-2', video, title: '无项目直传标题', tags: ['AI', '片场'] },
      },
    });
    // v2 无项目插件也支持 --bundle 来源（自动解包并解析绝对视频路径与元数据）
    const r3 = await runJSON(['upload', 'mock-v2-upload', '--account', 'acc-3', '--bundle', bundle]);
    expect(r3.code).toBe(0);
    expect(r3.json.data).toMatchObject({
      station: 'mock-v2-upload',
      op: 'upload',
      mode: 'projectless',
      result: {
        project_root: '',
        params: { account: 'acc-3', title: 'CLI 上传测试' },
      },
    });
    expect(String(r3.json.data.result.params.video)).toMatch(/media[\\/]video\.mp4$/);
  });

  it('keeps compact MCP eager schema delta at +0 B (CLI-only scopes)', () => {
    const eager = describeTools('orchestrator').map((t) => t.name);
    for (const opName of [
      'publish_pack',
      'publish_unpack',
      'publish_inspect',
      'publish_inbox_list',
      'publish_inbox_add',
      'publish_inbox_remove',
      'upload',
    ]) {
      expect(eager).not.toContain(opName);
    }
  });
});
