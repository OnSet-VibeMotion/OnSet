/**
 * tool_search 会话内去重（toolsmcp_dedup.ts）：相同查询不重复注入完整结果；
 * 目录变化（流程裁剪、第三方站装拆）后旧条目失效；去重器各会话一份，不跨会话泄漏。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { onsetTools } from './agent/command';
import { describeToolCatalog, serveToolsMCP, type ToolCatalog, ToolSearchDedup } from './toolsmcp';

const fullCatalog = (): ToolCatalog => describeToolCatalog('orchestrator');

describe('tool_search dedup', () => {
  it('returns the full result first and a pointer for identical repeats', () => {
    const catalog = fullCatalog();
    const dedup = new ToolSearchDedup();
    const first = dedup.search(catalog, { query: 'memory_remember' });
    expect(first.isError).toBe(false);
    expect(first.text.length).toBeGreaterThan(200);

    const repeat = dedup.search(catalog, { query: 'memory_remember' });
    expect(repeat.isError).toBe(false);
    expect(repeat.text).toContain('第 1 次');
    expect(repeat.text).toContain('完全相同');
    expect(repeat.text).toContain('fresh');
    // 指针只有一行：不再重复注入完整说明。
    expect(repeat.text.length).toBeLessThan(first.text.length / 4);
    expect(repeat.text).not.toContain(first.text.slice(0, 80));

    // query 与旧别名 tool 归一化成同一个键；limit 的缺省与显式 8 等价。
    const alias = dedup.search(catalog, { tool: 'memory_remember', limit: 8 });
    expect(alias.text).toContain('完全相同');

    // fresh: true 绕过指针重新拿完整结果（早前结果可能被压缩出上下文）。
    const fresh = dedup.search(catalog, { query: 'memory_remember', fresh: true });
    expect(fresh.text).toBe(first.text);

    // 不同查询不受影响。
    const other = dedup.search(catalog, { query: 'beat_import' });
    expect(other.text).not.toContain('完全相同');
  });

  it('serves no stale pointer when the tool catalog changes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-dedup-flow-'));
    try {
      const before = fullCatalog();
      const dedup = new ToolSearchDedup();
      const first = dedup.search(before, { query: 'beat_cues' });
      expect(first.text).toContain('beat_cues');

      // 同一个会话里工具表重建且内容变了（这里是口播流程裁掉了卡点工具）：不能回旧指针。
      fs.writeFileSync(
        path.join(tmp, 'onset.flow.json'),
        JSON.stringify({ version: 1, production: { id: 'speech', canvas: 'vertical-3x4' } }),
      );
      const after = describeToolCatalog('orchestrator', tmp);
      expect(after.all.map((t) => t.name)).not.toContain('beat_cues');
      const repeat = dedup.search(after, { query: 'beat_cues' });
      expect(repeat.text).not.toContain('完全相同');
      // 拿到的是按新目录现算的完整结果（模糊命中别的工具或「未找到」都算），不是旧目录的指针或内容。
      expect(repeat.text).not.toContain(first.text.slice(0, 80));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('keeps dedup state per session: a new dedup starts blank', () => {
    const catalog = fullCatalog();
    const one = new ToolSearchDedup();
    one.search(catalog, { query: 'memory_remember' });
    const two = new ToolSearchDedup();
    const first = two.search(catalog, { query: 'memory_remember' });
    expect(first.text).not.toContain('完全相同');
    expect(first.text.length).toBeGreaterThan(200);
  });

  it('dedups repeated tool_search calls inside one MCP server session', async () => {
    const out = new Map<unknown, { result: { content: [{ text: string }]; isError: boolean } }>();
    async function* lines() {
      for (const [id, args] of [
        [1, { query: 'memory_remember' }],
        [2, { query: 'memory_remember' }],
      ] as const) {
        yield JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name: 'tool_search', arguments: args },
        });
      }
    }
    await serveToolsMCP(
      lines(),
      (line) => {
        const msg = JSON.parse(line);
        out.set(msg.id, msg);
      },
      'orchestrator',
      () => {
        throw new Error('tool_search 不该起执行进程');
      },
    );
    const first = out.get(1)!.result.content[0].text;
    const repeat = out.get(2)!.result.content[0].text;
    expect(first).toContain('memory_remember');
    expect(repeat).toContain('完全相同');
    expect(repeat.length).toBeLessThan(first.length / 4);
  });

  it('dedups repeated tool_search calls inside the built-in director', async () => {
    const { tools } = onsetTools(() => {
      throw new Error('tool_search 不该起执行进程');
    });
    const search = tools.find((t) => t.name === 'tool_search')!;
    const first = await search.execute({ query: 'memory_remember' }, undefined);
    const repeat = await search.execute({ query: 'memory_remember' }, undefined);
    expect(first.text).toContain('memory_remember');
    expect(repeat.text).toContain('完全相同');
    expect(repeat.text.length).toBeLessThan(first.text.length / 4);
  });
});
