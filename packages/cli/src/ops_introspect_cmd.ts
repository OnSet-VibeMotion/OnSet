/**
 * 机器可读自省命令：
 * - onset ops list [--domain <d>] [--query <q>] [--json]
 * - onset ops schema <cmd-or-op> [--json]
 *
 * 直接复用 ops/op.ts 注册表、toolsmcp_policy.ts 领域分类与 CLI 示例渲染器，
 * 让外部 AI Agent 1 次调用即可按需发现命令与精确 JSON Schema。
 */
import { defineGroup, flagName, renderCliExample } from './ops/cli';
import { supportsFileRef } from './ops/cli_format';
import { str, strs } from './ops/common';
import { allOps, defineOp, findOp, type Op, opScopes, ParamError, type ParamSpec } from './ops/op';
import { ToolCategories, toolCategory } from './toolsmcp_policy';
import type { JSONSchema } from './toolsmcp_schema';

defineGroup({
  path: ['ops'],
  summary: '机器可读命令目录与精确 JSON Schema 自省',
  description: `直接从 onset 操作注册表导出全部命令与参数 Schema（含 CLI 路径、MCP 操作名、位置参数、--flag、必填项、枚举值与真实 CLI 示例），
让外部 AI Agent 无需递归遍历几十次 --help 即可 1 次发现目标命令与精确参数格式。`,
});

function domainFor(op: Op): { id: string; label: string } {
  if (
    op.name.startsWith('ops_') ||
    op.name === 'project_status' ||
    op.name.startsWith('gate_') ||
    op.name.startsWith('logs_')
  ) {
    return { id: 'cli', label: 'CLI 自省与项目状态' };
  }
  const cat = toolCategory(op.name);
  return { id: cat.id, label: cat.label };
}

function buildInputSchema(op: Op): JSONSchema {
  const properties: Record<string, JSONSchema> = {};
  const required: string[] = [];
  for (const [key, spec] of Object.entries(op.params)) {
    const hasEnum = Boolean(spec.enum && spec.enum.length > 0);
    const scalarEnum = hasEnum
      ? !spec.required && !spec.enum!.includes('')
        ? [...spec.enum!, '']
        : [...spec.enum!]
      : undefined;
    let prop: JSONSchema;
    switch (spec.type) {
      case 'boolean':
        prop = { type: 'boolean', description: spec.description };
        break;
      case 'integer':
        prop = { type: 'integer', description: spec.description };
        break;
      case 'number':
        prop = { type: 'number', description: spec.description };
        break;
      case 'strings':
        prop = {
          type: 'array',
          items: { type: 'string', ...(hasEnum ? { enum: spec.enum } : {}) },
          description: spec.description,
        };
        break;
      default:
        prop = { type: 'string', ...(scalarEnum ? { enum: scalarEnum } : {}), description: spec.description };
        break;
    }
    properties[key] = prop;
    if (spec.required) required.push(key);
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

function paramMetadata(key: string, spec: ParamSpec): Record<string, unknown> {
  return {
    name: key,
    type: spec.type,
    required: Boolean(spec.required),
    ...(spec.positional !== undefined
      ? { positional: spec.positional }
      : { flag: `--${flagName(key, spec)}`, ...(spec.shorthand ? { shorthand: `-${spec.shorthand}` } : {}) }),
    ...(spec.default !== undefined ? { default: spec.default } : {}),
    ...(spec.enum && spec.enum.length > 0 ? { enum: [...spec.enum] } : {}),
    ...(supportsFileRef(key, spec) ? { file_ref: true } : {}),
    ...(spec.cliOnly ? { cli_only: true } : {}),
    description: spec.description,
  };
}

function resolveOpByTarget(tokens: string[]): Op | undefined {
  const joined = tokens.join(' ').trim();
  if (joined === '') return undefined;
  const cleaned = joined.replace(/^onset\s+/, '').trim();
  // 1. 精确 MCP 名
  const exact = findOp(cleaned) ?? findOp(cleaned.replace(/[\s/-]+/g, '_'));
  if (exact) return exact;
  // 2. 精确 CLI 路径（如 "scene run-all" 或 "scene/run-all"）
  const normalizedCli = cleaned.replace(/\//g, ' ').replace(/\s+/g, ' ').toLowerCase();
  return allOps().find((op) => op.cli.join(' ').toLowerCase() === normalizedCli);
}

function opSummaryRow(op: Op): Record<string, unknown> {
  const domain = domainFor(op);
  const requiredFlags = Object.entries(op.params)
    .filter(([, s]) => s.required)
    .map(([k, s]) => (s.positional !== undefined ? k.toUpperCase() : `--${flagName(k, s)}`));
  return {
    op: op.name,
    cli: `onset ${op.cli.join(' ')}`,
    domain: domain.id,
    domain_label: domain.label,
    scopes: opScopes(op),
    summary: op.summary,
    required: requiredFlags,
    has_local_json: Object.hasOwn(op.params, 'json'),
  };
}

function matchesDomain(op: Op, wanted: string): boolean {
  const lower = wanted.toLowerCase();
  const domain = domainFor(op);
  if (domain.id.toLowerCase() === lower || domain.label.toLowerCase().includes(lower)) return true;
  if (op.cli[0]?.toLowerCase() === lower) return true;
  const spec = ToolCategories.find((c) => c.id === domain.id);
  return Boolean(spec?.keywords.some((kw) => kw.toLowerCase().includes(lower)));
}

function matchesQuery(op: Op, query: string): boolean {
  const lower = query.toLowerCase();
  const domain = domainFor(op);
  const hay = [
    op.name,
    `onset ${op.cli.join(' ')}`,
    op.cli.join(' '),
    domain.id,
    domain.label,
    op.summary,
    op.description ?? '',
    ...Object.keys(op.params),
  ]
    .join(' ')
    .toLowerCase();
  return lower.split(/\s+/).every((part) => hay.includes(part));
}

defineOp({
  name: 'ops_list',
  cli: ['ops', 'list'],
  summary: '按领域或关键词列出全部可用操作（CLI 路径与 MCP 名称对照）',
  description: `列出操作注册表中的全部命令（含 CLI 路径、MCP 操作名、所属领域与必填参数），支持 --domain 与 --query 过滤，
配合全局 --json 一次即可完成冷启动命令发现。`,
  examples: ['ops_list({})', 'ops_list({"domain": "scene"})', 'ops_list({"query": "字幕"})'],
  scopes: ['cli'],
  params: {
    domain: { type: 'string', description: '按领域 ID 或顶层命令组筛选（如 scene、voice、series、delivery、cli）' },
    query: { type: 'string', description: '按关键词检索（匹配命令路径、操作名、说明与参数名）' },
    scope: {
      type: 'string',
      description: '按可见范围筛选（all / orchestrator / renderer / cli）',
      default: 'all',
      enum: ['all', 'orchestrator', 'renderer', 'cli'],
    },
  },
  run: (p, { out }) => {
    const domain = str(p.domain).trim();
    const query = str(p.query).trim();
    const scope = str(p.scope).trim() || 'all';
    let ops = allOps()
      .filter((op) => op.cli.length > 0)
      .sort((a, b) => a.cli.join(' ').localeCompare(b.cli.join(' ')));
    if (scope !== 'all') ops = ops.filter((op) => opScopes(op).includes(scope as 'orchestrator' | 'renderer' | 'cli'));
    if (domain !== '') ops = ops.filter((op) => matchesDomain(op, domain));
    if (query !== '') ops = ops.filter((op) => matchesQuery(op, query));

    const rows = ops.map(opSummaryRow);
    const domainCounts = new Map<string, { id: string; label: string; count: number }>();
    for (const op of ops) {
      const d = domainFor(op);
      const prev = domainCounts.get(d.id);
      if (prev) prev.count++;
      else domainCounts.set(d.id, { ...d, count: 1 });
    }
    const domains = [...domainCounts.values()].sort((a, b) => a.id.localeCompare(b.id));

    out.write(`共 ${rows.length} 条操作（${domains.length} 个领域）：\n`);
    for (const row of rows) {
      const req = (row.required as string[]).length > 0 ? ` [必填: ${(row.required as string[]).join(', ')}]` : '';
      out.write(`  ${String(row.cli).padEnd(32)} (${row.op})  ${row.summary}${req}\n`);
    }
    return { data: { total: rows.length, domains, ops: rows } };
  },
});

defineOp({
  name: 'ops_schema',
  cli: ['ops', 'schema'],
  summary: '输出单条操作的完整参数 Schema、位置参数、flag、枚举与真实 CLI 示例',
  description: `按 CLI 路径（如 "scene run-all" 或 scene run-all）或 MCP 操作名（如 scene_run_all、flow_guide）查询单条操作的机器可读 Schema，
同时返回 JSON Schema、CLI flag/位置参数元数据、枚举合法值、@file 支持与真实可执行的 CLI 示例。`,
  examples: [
    'ops_schema({"target": ["scene_run_all"]})',
    'ops_schema({"target": ["scene", "run-all"]})',
    'ops_schema({"target": ["review-comments", "add"]})',
  ],
  scopes: ['cli'],
  params: {
    target: {
      type: 'strings',
      description: 'MCP 操作名（如 scene_run_all）或 CLI 路径（如 scene run-all）',
      required: true,
      positional: 'rest',
    },
  },
  run: (p, { out }) => {
    const tokens = strs(p.target);
    const op = resolveOpByTarget(tokens);
    if (!op) {
      const wanted = tokens.join(' ');
      throw new ParamError(`找不到操作：${wanted}（运行 \`onset ops list --query ${wanted}\` 检索可用命令）`);
    }
    const domain = domainFor(op);
    const params = Object.entries(op.params).map(([k, s]) => paramMetadata(k, s));
    const cliExamples = (op.examples ?? [])
      .filter((e) => e.trim() !== '' && !e.trim().startsWith('#'))
      .map((e) => renderCliExample(op, e));
    const data = {
      op: op.name,
      cli: `onset ${op.cli.join(' ')}`,
      domain: domain.id,
      domain_label: domain.label,
      scopes: opScopes(op),
      passthrough: Boolean(op.passthrough),
      has_local_json: Object.hasOwn(op.params, 'json'),
      summary: op.summary,
      description: op.description ?? '',
      input_schema: buildInputSchema(op),
      params,
      cli_examples: cliExamples,
      mcp_examples: op.examples ?? [],
    };
    out.write(`${data.cli}（MCP: ${data.op}，领域: ${data.domain_label}）\n`);
    out.write(`${data.summary}\n`);
    if (params.length > 0) {
      out.write('\n参数：\n');
      for (const item of params) {
        const label = item.positional !== undefined ? String(item.name).toUpperCase() : String(item.flag);
        const req = item.required ? ' (required)' : '';
        const enumText = Array.isArray(item.enum) ? ` [${(item.enum as string[]).join(' | ')}]` : '';
        out.write(`  ${label.padEnd(26)} ${item.type}${req}${enumText}  ${item.description}\n`);
      }
    }
    if (cliExamples.length > 0) {
      out.write('\nCLI 示例：\n');
      for (const ex of cliExamples) out.write(`  ${ex}\n`);
    }
    return { data };
  },
});
