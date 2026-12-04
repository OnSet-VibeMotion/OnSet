/**
 * tool_search 的会话内去重：同一份工具目录下、有效参数完全相同的重复检索直接指回第一次的结果，
 * 不再把完整说明与 schema 重复注入上下文（2026-12 实测：一轮里同一查询重复 20 次、约 197 KB，
 * 每次都原样进上下文、之后每轮都要重读）。
 *
 * 去重器由调用方（MCP 服务循环 serveToolsMCP、内置制作人的 onsetTools）各建一份，
 * 生命周期就是这一个会话进程，天然不跨会话泄漏；目录指纹参与去重键，工具表一旦变化
 * （第三方站装拆、流程切换后重建目录）旧条目自动失效，不会拿过期的检索结果糊弄 agent。
 */
import { createHash } from 'node:crypto';
import type { ParamValues } from './ops/op';
import { normalizeSearchArgs, searchTools } from './toolsmcp_compact';
import { ToolSearchName } from './toolsmcp_policy';
import type { ToolCatalog } from './toolsmcp_schema';

/** 第一次见到某个查询时的记录。 */
interface SeenSearch {
  /** 本会话里第几次检索调用（从 1 计），指针里告诉 agent 完整结果在哪次返回里。 */
  call: number;
  /** 完整结果的字数，指针里写明这次省掉了多少。 */
  chars: number;
}

/**
 * 目录指纹：searchTools 的输出只取决于这些字段（名称、说明、帮助、参数 schema、第三方站标记、
 * 是否操作、tool_call 路由表），任一变化都视为新目录。每次检索现算（约百来个工具，亚毫秒级），
 * 不做对象级缓存——目录对象被原地改过时照样能识别。
 */
function catalogFingerprint(catalog: ToolCatalog): string {
  const hash = createHash('sha256');
  for (const tool of catalog.all) {
    hash.update(tool.name);
    hash.update('\0');
    hash.update(tool.description);
    hash.update('\0');
    hash.update(tool.help ?? '');
    hash.update('\0');
    hash.update(JSON.stringify(tool.inputSchema));
    hash.update('\0');
    hash.update(tool.external ? tool.external.station + '/' + tool.external.op : '');
    hash.update('\0');
    hash.update(tool.op ? '1' : '0');
    hash.update('\0');
  }
  for (const name of [...catalog.routedNames].sort()) {
    hash.update(name);
    hash.update('\0');
  }
  return hash.digest('hex');
}

export class ToolSearchDedup {
  private readonly seen = new Map<string, SeenSearch>();
  private calls = 0;

  /**
   * 与 searchTools 同语义：第一次查询照常返回完整结果；相同有效参数的重复查询返回一行指针，
   * 不再重复注入完整内容。input.fresh 为 true 时绕过指针、重新返回完整结果——早前的结果
   * 被上下文压缩吃掉时 agent 靠它自救。
   */
  search(
    catalog: ToolCatalog,
    input: ParamValues,
    options: { legacyHelp?: boolean } = {},
  ): { text: string; isError: boolean } {
    const key = this.key(catalog, input, options);
    this.calls++;
    const hit = this.seen.get(key);
    if (hit && input.fresh !== true) {
      return {
        text:
          `与本次会话第 ${hit.call} 次 ${ToolSearchName} 调用的参数完全相同，完整结果见那次返回` +
          `（约 ${hit.chars.toLocaleString('en-US')} 字），这里不再重复粘贴。` +
          `若那次结果已不在上下文里（例如被压缩），用 ${ToolSearchName}({"query": "<原查询>", "fresh": true}) 重新获取完整内容。`,
        isError: false,
      };
    }
    const result = searchTools(catalog, input, options);
    if (!hit) this.seen.set(key, { call: this.calls, chars: result.text.length });
    return result;
  }

  /** 去重键：legacy 别名标记 + 目录指纹 + 归一化后的有效参数（query/tool 合一、limit 夹取后）。 */
  private key(catalog: ToolCatalog, input: ParamValues, options: { legacyHelp?: boolean }): string {
    const { query, category, detail, limit } = normalizeSearchArgs(input);
    return JSON.stringify([options.legacyHelp === true, catalogFingerprint(catalog), query, category, detail, limit]);
  }
}
