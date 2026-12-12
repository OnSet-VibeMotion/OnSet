import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { Buffer } from './testutil';
import { describeToolCatalog, searchTools } from './toolsmcp';

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await execute(args, stdout, stderr);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

describe('onset patterns CLI & MCP budget compliance', () => {
  it('lists all 7 categories with counts in human and --json formats', async () => {
    const human = await runCli(['patterns', 'list', '--categories']);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain('ai-agents');
    expect(human.stdout).toContain('storytelling-transitions');

    const jsonRes = await runCli(['patterns', 'list', '--categories', '--json']);
    expect(jsonRes.code, jsonRes.stderr).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout) as {
      ok: boolean;
      command: string;
      op: string;
      data: { total_patterns: number; categories: Array<{ id: string; count: number }> };
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe('patterns list');
    expect(parsed.op).toBe('patterns_list');
    expect(parsed.data.total_patterns).toBeGreaterThanOrEqual(64);
    expect(parsed.data.categories).toHaveLength(7);
  });

  it('searches shot patterns in English and Chinese with --category, --ratio, --limit, and --json', async () => {
    const en = await runCli(['patterns', 'search', 'tool call', '--ratio', '16:9', '--limit', '4', '--json']);
    expect(en.code, en.stderr).toBe(0);
    const enData = JSON.parse(en.stdout) as {
      ok: boolean;
      data: { count: number; patterns: Array<{ id: string; supported_ratios: string[] }> };
    };
    expect(enData.ok).toBe(true);
    expect(enData.data.count).toBeGreaterThan(0);
    expect(enData.data.count).toBeLessThanOrEqual(4);
    expect(enData.data.patterns[0].id).toBe('ai-tool-call-loop');
    for (const p of enData.data.patterns) {
      expect(p.supported_ratios).toContain('16:9');
    }

    const zh = await runCli(['patterns', 'search', '前后对比', '--ratio', '9:16']);
    expect(zh.code, zh.stderr).toBe(0);
    expect(zh.stdout).toContain('ui-before-after-slider');
    expect(zh.stdout).toContain('patterns_show');
  });

  it('shows full pattern details including Disney 12 rules and offline scaffold snippet', async () => {
    const human = await runCli(['patterns', 'show', 'data-kpi-counter-hero']);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain('data-kpi-counter-hero');
    expect(human.stdout).toContain('Disney 原则');
    expect(human.stdout).toContain('· 规则：');
    expect(human.stdout).toContain('· 实现：');
    expect(human.stdout).toContain('onset-scene.js');

    const jsonRes = await runCli(['patterns', 'show', 'data-kpi-counter-hero', '--json']);
    expect(jsonRes.code, jsonRes.stderr).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout) as {
      ok: boolean;
      data: {
        id: string;
        scaffoldSnippet: string;
        disney_principle_details: Array<{ number: number; id: string }>;
        motionTokens: { easing: string; settleMs: number };
      };
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.data.id).toBe('data-kpi-counter-hero');
    expect(parsed.data.scaffoldSnippet).toContain('scene-kit.js');
    expect(parsed.data.scaffoldSnippet).not.toMatch(/Math\.random\s*\(/);
    expect(parsed.data.disney_principle_details.length).toBeGreaterThanOrEqual(2);
    expect(parsed.data.motionTokens.settleMs).toBeGreaterThan(0);
  });

  it('returns clear errors on unknown pattern IDs or invalid ratio values', async () => {
    const missing = await runCli(['patterns', 'show', 'no-such-pattern-xyz']);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('找不到镜头模式');

    const badRatio = await runCli(['patterns', 'search', 'kpi', '--ratio', '21:9']);
    expect(badRatio.code).toBe(1);
    expect(badRatio.stderr).toContain('不支持');

    const zeroLimit = await runCli(['patterns', 'search', 'kpi', '--limit', '0']);
    expect(zeroLimit.code).toBe(1);
    expect(zeroLimit.stderr).toContain('limit');
  });

  it('keeps compact MCP eager schema budget at +0 B while remaining discoverable via tool_search', () => {
    const catalog = describeToolCatalog('orchestrator');
    const exposedNames = catalog.exposed.map((t) => t.name);
    expect(exposedNames).not.toContain('patterns_search');
    expect(exposedNames).not.toContain('patterns_show');
    expect(exposedNames).not.toContain('patterns_list');

    const allNames = catalog.all.map((t) => t.name);
    expect(allNames).toContain('patterns_search');
    expect(allNames).toContain('patterns_show');
    expect(allNames).toContain('patterns_list');

    const searchResult = searchTools(catalog, { query: '镜头模式' });
    expect(searchResult.text).toContain('patterns_search');
  });
});
