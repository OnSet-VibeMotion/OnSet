import { describe, expect, it } from 'vitest';
import './cli';
import { findOp } from './ops/op';
import { describeToolCatalog } from './toolsmcp';
import { searchTools } from './toolsmcp_compact';
import { CompactCoreOps, toolCategory } from './toolsmcp_policy';

describe('split_* CLI ops & compact MCP policy', () => {
  const splitOps = ['split_analyze', 'split_suggest', 'split_export', 'split_to_series'] as const;

  it('registers all 4 split_* ops with 0-byte impact on CompactCoreOps', () => {
    for (const name of splitOps) {
      expect(findOp(name)).toBeDefined();
      expect(CompactCoreOps.has(name)).toBe(false);
      expect(toolCategory(name).id).toBe('delivery');
    }
  });

  it('exposes split_* ops via tool_search and routes them through tool_call in compact mode', () => {
    const catalog = describeToolCatalog('orchestrator', undefined, { compact: true });
    for (const name of splitOps) {
      expect(catalog.routedNames.has(name)).toBe(true);
    }
    const foundZh = searchTools(catalog, { query: '分集' });
    expect(foundZh.isError).toBe(false);
    expect(foundZh.text).toContain('split_export');
    expect(foundZh.text).toContain('split_to_series');
    expect(foundZh.text).toContain('[经 tool_call]');

    const foundEn = searchTools(catalog, { query: 'split' });
    expect(foundEn.isError).toBe(false);
    expect(foundEn.text).toContain('split_analyze');
    expect(foundEn.text).toContain('split_suggest');
  });
});
