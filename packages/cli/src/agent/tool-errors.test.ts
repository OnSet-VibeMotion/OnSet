/**
 * 大文本工具结果的截短（agent/tool-errors.ts 的 compactToolResult）：
 * web_fetch 等网页/检索类输出与 bash 走同一条「落盘 + 首尾保留 + 截断标记」的路；
 * read/write/edit 与 onset 操作不受影响。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compactToolResult } from './tool-errors';

type Message = Parameters<typeof compactToolResult>[0];

function toolResult(toolName: string, text: string, isError = false): Message {
  return {
    role: 'toolResult',
    toolCallId: `call-${toolName}`,
    toolName,
    content: [{ type: 'text', text }],
    isError,
    timestamp: 1,
  } as unknown as Message;
}

function textOf(message: Message): string {
  return (message as { content: { type: string; text?: string }[] }).content
    .flatMap((b) => (b.type === 'text' ? [b.text ?? ''] : []))
    .join('\n');
}

describe('compactToolResult', () => {
  it('truncates a huge web_fetch page, keeping head, tail, marker and a local archive', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-tool-errors-'));
    try {
      // 照 2026-12 实测的一篇 71 KB 网页全文构造：开头是标题与导语，结尾是页脚。
      const page = '《标题与导语》' + '正文'.repeat(36_000) + '《页脚与引用列表》';
      const message = toolResult('web_fetch', page);
      const compacted = compactToolResult(message, dir, dir);
      const text = textOf(compacted);
      expect(text.length).toBeLessThanOrEqual(4096);
      expect(text).toContain('《标题与导语》');
      expect(text).toContain('《页脚与引用列表》');
      expect(text).toContain('输出过长');
      expect(text).toContain('已省略中间部分');
      const archive = /完整输出保存在：(\S+) …/.exec(text)?.[1] ?? '';
      expect(archive).not.toBe('');
      expect(fs.readFileSync(archive, 'utf8')).toContain('正文'.repeat(100));
      // 前后对比（可验证的瘦身样例）：约 72 KB 的网页全文 → 4,096 字符以内，头尾与截断标记都在。
      expect(page.length).toBeGreaterThan(70_000);
      expect(text.length).toBeLessThan(page.length / 17);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers fetch/search/listing tool names case-insensitively', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-tool-errors-'));
    try {
      const big = 'x'.repeat(9000);
      for (const name of ['webfetch', 'WebFetch', 'web_search', 'fetch_url', 'grep', 'find', 'ls', 'bash']) {
        const text = textOf(compactToolResult(toolResult(name, big), dir, dir));
        expect(text.length, name).toBeLessThanOrEqual(4096);
        expect(text, name).toContain('已省略中间部分');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves read/write/edit and onset op results untouched', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-tool-errors-'));
    try {
      const big = 'y'.repeat(9000);
      for (const name of ['read', 'write', 'edit', 'scene_run', 'config_get']) {
        const message = toolResult(name, big);
        expect(compactToolResult(message, dir, dir), name).toBe(message);
      }
      // 不大的网页结果原样通过。
      const small = toolResult('web_fetch', '短页面');
      expect(compactToolResult(small, dir, dir)).toBe(small);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still routes errors through compactToolError whatever the tool', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-tool-errors-'));
    try {
      const message = toolResult('web_fetch', 'e'.repeat(9000), true);
      const text = textOf(compactToolResult(message, dir, dir));
      expect(text.length).toBeLessThanOrEqual(4096);
      expect(text).toContain('错误已截短');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
