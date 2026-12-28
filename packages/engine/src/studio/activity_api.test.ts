import './testsupport';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { send, startStudio, studioRequest, tempDir, writeTree } from './testsupport';

function createFixture() {
  const projectDir = tempDir();
  writeTree(projectDir, {
    'onset.conf': 'ORCHESTRATOR=claude\n',
    'frame.md': '---\ncanvas:\n  width_px: 1080\n  height_px: 1920\n  fps: 30\n---\n',
    'scenes/scene-001/prompt.md': 'v1 line 1\nv1 line 2\n',
  });
  const server = startStudio({
    projectPath: projectDir,
    configPath: path.join(tempDir(), 'projects.json'),
  });
  const project = server.currentProject();
  return { server, project };
}

describe('Studio HTTP Activity API', () => {
  it('supports record, list, diff, atomic rollback, 409 conflict, and force rollback', async () => {
    const { server, project } = createFixture();
    const base = `/api/projects/${project.id}/activity`;

    // 初始列表为空
    let res = await studioRequest(server, 'GET', base);
    expect(res.status).toBe(200);
    expect(res.body.projectId).toBe(project.id);
    expect(res.body.activities).toEqual([]);

    // 记录首次快照
    res = await studioRequest(
      server,
      'POST',
      `${base}/record`,
      JSON.stringify({
        actor: 'orchestrator',
        action: 'init_prompt',
        summary: '初始化镜头 1 提示词',
        files: ['scenes/scene-001/prompt.md'],
      }),
    );
    expect(res.status).toBe(201);
    const firstId = res.body.entry.id as string;
    expect(res.body.entry.files[0].status).toBe('added');

    // 修改文件并记录第二次快照
    const promptPath = path.join(project.path, 'scenes/scene-001/prompt.md');
    fs.writeFileSync(promptPath, 'v1 line 1\nv2 line 2 edited\nv2 line 3\n');
    res = await studioRequest(
      server,
      'POST',
      `${base}/record`,
      JSON.stringify({
        actor: 'renderer',
        action: 'refine_prompt',
        summary: '优化镜头 1 文案与节奏',
        files: ['scenes/scene-001/prompt.md'],
      }),
    );
    expect(res.status).toBe(201);
    const secondId = res.body.entry.id as string;
    expect(res.body.entry.files[0]).toMatchObject({
      path: 'scenes/scene-001/prompt.md',
      status: 'modified',
      linesAdded: 2,
      linesRemoved: 1,
    });

    // 按时间倒序列出 & limit 支持
    res = await studioRequest(server, 'GET', `${base}?limit=1`);
    expect(res.status).toBe(200);
    expect(res.body.activities).toHaveLength(1);
    expect(res.body.activities[0].id).toBe(secondId);
    expect(res.body.activities[0].canRollback).toBe(true);

    // 获取结构化 Unified Diff
    res = await studioRequest(server, 'GET', `${base}/${secondId}/diff`);
    expect(res.status).toBe(200);
    expect(res.body.entryId).toBe(secondId);
    expect(res.body.files).toHaveLength(1);
    expect(res.body.files[0].hunks.length).toBeGreaterThan(0);
    expect(res.body.files[0].unified).toContain('-v1 line 2');
    expect(res.body.files[0].unified).toContain('+v2 line 2 edited');

    // 模拟外部编辑触发 409 冲突
    fs.writeFileSync(promptPath, 'external manual edit\n');
    res = await studioRequest(server, 'POST', `${base}/${secondId}/rollback`, JSON.stringify({ force: false }));
    expect(res.status).toBe(409);
    expect(res.body.ok).toBe(false);
    expect(res.body.conflict).toBe(true);
    expect(res.body.conflictedFiles).toEqual(['scenes/scene-001/prompt.md']);
    expect(fs.readFileSync(promptPath, 'utf8')).toBe('external manual edit\n');

    // 传 force: true 强制撤回成功并追加 rollback 条目
    res = await studioRequest(server, 'POST', `${base}/${secondId}/rollback`, JSON.stringify({ force: true }));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.rollbackEntry.action).toBe('rollback');
    expect(res.body.rollbackEntry.revertedEntryId).toBe(secondId);
    expect(fs.readFileSync(promptPath, 'utf8')).toBe('v1 line 1\nv1 line 2\n');

    // 列表最新一条应为 rollback 条目，且 secondId 标记为已撤回
    res = await studioRequest(server, 'GET', base);
    expect(res.status).toBe(200);
    expect(res.body.activities).toHaveLength(3);
    expect(res.body.activities[0].action).toBe('rollback');
    expect(res.body.activities[1].id).toBe(secondId);
    expect(res.body.activities[1].canRollback).toBe(false);
    expect(res.body.activities[1].revertedBy).toBe(res.body.activities[0].id);
    expect(res.body.activities[2].id).toBe(firstId);
  });

  it('enforces method checks, project lookup, path containment, null Origin guard, and project write lock', async () => {
    const { server, project } = createFixture();
    const base = `/api/projects/${project.id}/activity`;

    // 未知项目 404
    expect((await studioRequest(server, 'GET', '/api/projects/does-not-exist/activity')).status).toBe(404);
    // 未知子路径保持 404，不影响既有 /api/projects 路由
    expect((await studioRequest(server, 'GET', '/api/projects/unknown/other')).status).toBe(404);
    expect((await studioRequest(server, 'GET', '/api/projects')).status).toBe(200);

    // HTTP 方法校验 405
    expect((await studioRequest(server, 'POST', base, '{}')).status).toBe(405);
    expect((await studioRequest(server, 'GET', `${base}/record`)).status).toBe(405);
    expect((await studioRequest(server, 'POST', `${base}/act-1/diff`, '{}')).status).toBe(405);
    expect((await studioRequest(server, 'GET', `${base}/act-1/rollback`)).status).toBe(405);

    // 沙箱 iframe Origin: null 拒收 403
    const nullOrigin = await send(server, 'GET', base, undefined, { Origin: 'null' });
    expect(nullOrigin.status).toBe(403);

    // 路径越界 403
    const escapeRes = await studioRequest(
      server,
      'POST',
      `${base}/record`,
      JSON.stringify({ actor: 'agent', action: 'edit', summary: 'bad', files: ['../outside.txt'] }),
    );
    expect(escapeRes.status).toBe(403);
    expect(escapeRes.body.code).toBe('path_outside_project');

    // 先记一条正常快照，再占项目写锁测试 rollback 返回 409 project_busy
    const rec = await studioRequest(
      server,
      'POST',
      `${base}/record`,
      JSON.stringify({ actor: 'agent', action: 'edit', summary: 'ok', files: ['scenes/scene-001/prompt.md'] }),
    );
    expect(rec.status).toBe(201);
    const entryId = rec.body.entry.id as string;

    server.acquire(project.path, '正在渲染镜头');
    try {
      const busyRes = await studioRequest(server, 'POST', `${base}/${entryId}/rollback`, '{}');
      expect(busyRes.status).toBe(409);
      expect(busyRes.body.code).toBe('project_busy');
    } finally {
      server.release(project.path);
    }
  });
});
