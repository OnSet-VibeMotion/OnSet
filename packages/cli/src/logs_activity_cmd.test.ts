import fs from 'node:fs';
import path from 'node:path';
import * as activity from '@onset/engine/activity';
import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { Buffer, tempDir } from './testutil';
import { describeTools } from './toolsmcp';

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await execute(args, stdout, stderr);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

describe('onset logs activity CLI', () => {
  it('supports list, diff, rollback, conflict refusal, --force, and --json without expanding MCP surface', async () => {
    const projectDir = tempDir();
    const file = path.join(projectDir, 'scenes', 'scene-001', 'prompt.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'line 1\nline 2\n');

    activity.recordActivity(projectDir, {
      actor: 'orchestrator',
      action: 'init_prompt',
      summary: '创建初始提示词',
      files: ['scenes/scene-001/prompt.md'],
    });

    fs.writeFileSync(file, 'line 1\nline 2 revised\nline 3\n');
    const second = activity.recordActivity(projectDir, {
      actor: 'renderer',
      action: 'edit_prompt',
      summary: '优化镜头描述',
      files: ['scenes/scene-001/prompt.md'],
    });

    // list --json
    const listRes = await runCli(['logs', 'activity', 'list', projectDir, '--json']);
    expect(listRes.code, listRes.stderr).toBe(0);
    const listJson = JSON.parse(listRes.stdout) as {
      ok: boolean;
      data: { activities: activity.ActivityListItem[] };
    };
    expect(listJson.ok).toBe(true);
    expect(listJson.data.activities).toHaveLength(2);
    expect(listJson.data.activities[0].id).toBe(second.id);

    // diff --json
    const diffRes = await runCli(['logs', 'activity', 'diff', projectDir, '--id', second.id, '--json']);
    expect(diffRes.code, diffRes.stderr).toBe(0);
    const diffJson = JSON.parse(diffRes.stdout) as {
      ok: boolean;
      data: { entryId: string; files: activity.UnifiedDiffResult[] };
    };
    expect(diffJson.ok).toBe(true);
    expect(diffJson.data.entryId).toBe(second.id);
    expect(diffJson.data.files[0].unified).toContain('-line 2');
    expect(diffJson.data.files[0].unified).toContain('+line 2 revised');

    // 制造外部修改冲突：默认撤回拒绝并返回退出码 1
    fs.writeFileSync(file, 'manual override\n');
    const conflictRes = await runCli(['logs', 'activity', 'rollback', projectDir, '--id', second.id, '--json']);
    expect(conflictRes.code).toBe(1);
    const conflictJson = JSON.parse(conflictRes.stdout) as { ok: boolean; error: string };
    expect(conflictJson.ok).toBe(false);
    expect(conflictJson.error).toContain('scenes/scene-001/prompt.md');
    expect(conflictJson.error).toContain('--force');

    // 加 --force 强制撤回成功
    const forceRes = await runCli(['logs', 'activity', 'rollback', projectDir, '--id', second.id, '--force', '--json']);
    expect(forceRes.code, forceRes.stderr).toBe(0);
    const forceJson = JSON.parse(forceRes.stdout) as {
      ok: boolean;
      data: { ok: boolean; rollbackEntry: activity.ActivityEntry };
    };
    expect(forceJson.ok).toBe(true);
    expect(forceJson.data.ok).toBe(true);
    expect(forceJson.data.rollbackEntry.revertedEntryId).toBe(second.id);
    expect(fs.readFileSync(file, 'utf8')).toBe('line 1\nline 2\n');

    // 确认三条 CLI-only 操作均未进入编排器或渲染器 MCP 工具表（+0 B compact MCP）
    const orchNames = describeTools('orchestrator', undefined, { compact: true }).map((t) => t.name);
    const rendNames = describeTools('renderer').map((t) => t.name);
    for (const name of ['logs_activity_list', 'logs_activity_diff', 'logs_activity_rollback']) {
      expect(orchNames).not.toContain(name);
      expect(rendNames).not.toContain(name);
    }
  });
});
