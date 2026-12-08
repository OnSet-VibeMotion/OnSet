import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readZip } from '@onset/engine/projectzip';
import { afterEach, describe, expect, it } from 'vitest';
import { execute } from './cli';
import { TextSink } from './ops/op';
import { describeToolCatalog, describeTools } from './toolsmcp';

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-cli-logs-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('onset logs export CLI', () => {
  it('exports a redacted diagnostics ZIP with --json and respects --project and --no-project', async () => {
    const root = tempDir();
    const project = path.join(root, 'demo-project');
    const desktopLogs = path.join(root, 'desktop-logs');
    fs.mkdirSync(path.join(project, 'production', 'studio'), { recursive: true });
    fs.mkdirSync(desktopLogs, { recursive: true });

    fs.writeFileSync(path.join(project, 'onset.conf'), 'ORCHESTRATOR=claude\nSECRET_KEY=cli-conf-secret\n');
    fs.writeFileSync(path.join(project, '.env'), 'OPENAI_API_KEY=sk-cli-env-secret-12345\n');
    fs.writeFileSync(
      path.join(desktopLogs, 'desktop.log'),
      '2026-12-08T00:00:00Z [ERROR] [main] Authorization: Bearer cli-bearer-secret\n',
    );

    const outZip = path.join(root, 'exported.zip');
    const stdout = new TextSink();
    const stderr = new TextSink();
    const code = await execute(
      ['logs', 'export', '--output', outZip, '--project', project, '--desktop-logs-dir', desktopLogs, '--json'],
      stdout,
      stderr,
    );
    expect(code).toBe(0);
    const payload = JSON.parse(stdout.text);
    expect(payload.ok).toBe(true);
    expect(payload.op).toBe('logs_export');
    expect(payload.data.path).toBe(outZip);
    expect(payload.data.included_project).toBe(true);
    expect(payload.data.file_count).toBeGreaterThanOrEqual(4);
    expect(payload.data.bytes).toBeGreaterThan(0);

    const unpacked = readZip(fs.readFileSync(outZip));
    expect(unpacked.has('manifest.json')).toBe(true);
    expect(unpacked.has('system-info.json')).toBe(true);
    expect(unpacked.has('desktop-logs/desktop.log')).toBe(true);
    expect(unpacked.has('project-diagnostics/onset.conf')).toBe(true);
    expect([...unpacked.keys()].some((k) => k.includes('.env'))).toBe(false);

    const allText = [...unpacked.values()].map((b) => b.toString('utf8')).join('\n');
    expect(allText).not.toContain('cli-conf-secret');
    expect(allText).not.toContain('sk-cli-env-secret-12345');
    expect(allText).not.toContain('cli-bearer-secret');

    // --no-project 跳过项目日志
    const outNoProj = path.join(root, 'no-project.zip');
    const stdout2 = new TextSink();
    const code2 = await execute(
      ['logs', 'export', '--output', outNoProj, '--no-project', '--desktop-logs-dir', desktopLogs, '--json'],
      stdout2,
      new TextSink(),
    );
    expect(code2).toBe(0);
    const payload2 = JSON.parse(stdout2.text);
    expect(payload2.ok).toBe(true);
    expect(payload2.data.included_project).toBe(false);
    const unpacked2 = readZip(fs.readFileSync(outNoProj));
    expect([...unpacked2.keys()].some((k) => k.startsWith('project-diagnostics/'))).toBe(false);
  });

  it('is discoverable via ops list/schema and adds +0 B to eager compact MCP declarations', async () => {
    const stdoutList = new TextSink();
    const codeList = await execute(['ops', 'list', '--query', 'logs', '--json'], stdoutList, new TextSink());
    expect(codeList).toBe(0);
    const listData = JSON.parse(stdoutList.text);
    expect(listData.data.ops.some((op: { op: string }) => op.op === 'logs_export')).toBe(true);

    const stdoutSchema = new TextSink();
    const codeSchema = await execute(['ops', 'schema', 'logs', 'export', '--json'], stdoutSchema, new TextSink());
    expect(codeSchema).toBe(0);
    const schemaData = JSON.parse(stdoutSchema.text);
    expect(schemaData.data.op).toBe('logs_export');
    expect(schemaData.data.scopes).toEqual(['cli']);

    // 确保对编排档位与渲染档位 MCP 工具声明 +0 B 零膨胀
    const compactNames = describeTools('orchestrator', '', { compact: true }).map((t) => t.name);
    const allOrchNames = describeToolCatalog('orchestrator').all.map((t) => t.name);
    const rendererNames = describeTools('renderer').map((t) => t.name);
    expect(compactNames).not.toContain('logs_export');
    expect(allOrchNames).not.toContain('logs_export');
    expect(rendererNames).not.toContain('logs_export');
  });
});
