import { parseGrokModels } from './grok';
import { CodexFastTier } from './options';
import { qoderBinary } from './tools';

/**
 * 各家工具能选哪些模型：客户端的模型下拉框用。列表来自工具自己（登录账号、配置的服务商决定能用什么），
 * onset 不维护一份会过期的模型表；claude 没有列模型的命令，给它帮助里写的别名。
 *
 * 2026-11 实测：
 * - codex：`codex debug models` 打印 JSON 目录，visibility 为 list 的是选择器里列出的。
 * - qoder / qoder-intl：`qoderclicn --list-models`（国际版 `qodercli`）打印一列表格，首行是表头 MODEL。
 * - codebuddy：没有列模型的命令，`--help` 里 --model 的说明写着「Currently supported: (a, b, …)」。
 * - opencode：`opencode models` 每行一个「服务商/模型」。
 * - claude：`--model` 的说明只给别名（fable、opus、sonnet）或完整模型名。
 * - mcode（MiniMax Code）：没有列模型的命令，模型表在 ACP 会话的选项里，由 tools/mcodemodels.ts 握手取（不花额度）。
 * - director（制作人）：不跑命令，由客户端后端直接问在用的模型服务（director.listServiceModels，studio/agents.ts）。
 */

export interface ModelOption {
  id: string;
  /** 显示名；与 id 相同时界面只显示一份。 */
  label: string;
  description?: string;
  /** 这个模型能选的推理强度（codex 目录的 supported_reasoning_levels、qoder 的模型表）；不给时界面按 tools.agentOptionSpecs 列，空数组是这个模型不推理。 */
  efforts?: string[];
  /** 这个模型有没有快速档位（codex 目录的 service_tiers 里有 Fast）；不给时不确定。 */
  fast?: boolean;
  /** 工具内部的模型键（qoder 的 smodel 之类），与 id 不同时才给。 */
  key?: string;
  /** 额度倍率（qoder 的 priceFactor，例如 8 表示 8.00x）。 */
  credit?: number;
  /** 打折前的倍率：比 credit 高时界面划掉它。 */
  creditBefore?: number;
  /** 免费（含限时免费）。 */
  free?: boolean;
  /** 正在进行的活动（「错峰2折」）。 */
  promotion?: string;
  /** 这家工具不指定模型时用的就是它。 */
  isDefault?: boolean;
  /** 不选推理强度时这个模型用哪一档。 */
  defaultEffort?: string;
  /** 这个模型能选的上下文长度（token），从小到大。 */
  contextWindows?: number[];
  /** 不选上下文长度时用多大。 */
  defaultContextWindow?: number;
}

/** 列模型要跑的命令；null 表示不用跑（claude 用内置别名，制作人直接问模型服务）。 */
export function modelListCommand(tool: string): string[] | null {
  switch (tool) {
    case 'codex':
      return ['codex', 'debug', 'models'];
    case 'qoder':
    case 'qoder-intl':
      return [qoderBinary(tool), '--list-models'];
    case 'codebuddy':
      return ['codebuddy', '--help'];
    case 'opencode':
      return ['opencode', 'models'];
    case 'mcode':
      // 不直接解析输出：studio/agents.ts 按 fetchMcodeModels 走 ACP 握手。
      return ['mcode', 'acp'];
    case 'agy':
      return ['agy', 'models'];
    case 'grok':
      // 没有 --format。`grok models` 打纯文本。
      return ['grok', 'models'];
    case 'claude':
    case 'director':
      return null;
    default:
      throw new Error(`未知工具：${tool}`);
  }
}

/** claude 的别名：总指向这一档最新的模型。 */
export const ClaudeAliases: readonly ModelOption[] = [
  { id: 'fable', label: 'Fable', description: '最新的 Fable' },
  { id: 'opus', label: 'Opus', description: '最新的 Opus' },
  { id: 'sonnet', label: 'Sonnet', description: '最新的 Sonnet' },
  { id: 'haiku', label: 'Haiku', description: '最新的 Haiku' },
];

/** 把列模型命令的输出解析成选项；认不出时返回空数组（界面仍可手填）。 */
export function parseModelList(tool: string, stdout: string): ModelOption[] {
  switch (tool) {
    case 'claude':
      return [...ClaudeAliases];
    case 'codex': {
      let catalog: unknown;
      try {
        catalog = JSON.parse(stdout);
      } catch {
        return [];
      }
      const models = catalog && typeof catalog === 'object' ? (catalog as Record<string, unknown>).models : undefined;
      if (!Array.isArray(models)) return [];
      const out: ModelOption[] = [];
      for (const m of models) {
        if (!m || typeof m !== 'object') continue;
        const r = m as Record<string, unknown>;
        if (typeof r.slug !== 'string' || r.slug === '') continue;
        if (r.visibility !== undefined && r.visibility !== 'list') continue;
        const levels = Array.isArray(r.supported_reasoning_levels)
          ? r.supported_reasoning_levels
              .map((l) => (l && typeof l === 'object' ? (l as Record<string, unknown>).effort : undefined))
              .filter((e): e is string => typeof e === 'string' && /^[a-z]+$/.test(e))
          : [];
        const tiers = Array.isArray(r.service_tiers)
          ? r.service_tiers.map((t) => (t && typeof t === 'object' ? (t as Record<string, unknown>).id : undefined))
          : undefined;
        out.push({
          id: r.slug,
          label: typeof r.display_name === 'string' && r.display_name !== '' ? r.display_name : r.slug,
          ...(typeof r.description === 'string' && r.description !== '' ? { description: r.description } : {}),
          ...(Array.isArray(r.supported_reasoning_levels) ? { efforts: levels } : {}),
          ...(tiers ? { fast: tiers.includes(CodexFastTier) } : {}),
        });
      }
      return out;
    }
    case 'qoder':
    case 'qoder-intl': {
      const out: ModelOption[] = [];
      for (const raw of stdout.split('\n')) {
        const id = raw.trim().split(/\s{2,}|\t/)[0] ?? '';
        if (id === '' || /^model$/i.test(id) || /^[-=─\s]+$/.test(id)) continue;
        out.push({ id, label: id });
      }
      return dedupe(out);
    }
    case 'codebuddy': {
      const match = /Currently supported:\s*\(([^)]*)\)/.exec(stdout.replace(/\s+/g, ' '));
      if (!match) return [];
      return dedupe(
        match[1]!
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s !== '')
          .map((id) => ({ id, label: id })),
      );
    }
    case 'director':
    case 'mcode':
      return [];
    case 'opencode':
      return dedupe(
        stdout
          .split('\n')
          .map((s) => s.trim())
          .filter((s) => /^[^\s/]+\/\S+$/.test(s))
          .map((id) => ({ id, label: id })),
      );
    case 'agy':
      return parseAgyModels(stdout);
    case 'grok':
      return parseGrokModels(stdout);
    default:
      throw new Error(`未知工具：${tool}`);
  }
}

const agyEffortOrder = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const agyEffortSuffix = /-(low|medium|high|xhigh|max)$/;
const agyLabelEffort = /\s+\((Low|Medium|High|XHigh|Max)\)$/;

/**
 * 解析 `agy models` 输出：每行 `<slug>  <Display Name>`（前面可能有 `\r` 进度行）。
 * 同一基础模型有多个推理档位变体（例如 gemini-4-neon-high / xhigh / medium / low）时合并成一条基础模型
 * （与 `agy acp` 的 configOptions 一致），`efforts` 按 low→max 排序、`defaultEffort` 取最先列出的档位；
 * 只有一个变体或无档位后缀的模型原样保留并设 `efforts: []`。
 */
function parseAgyModels(stdout: string): ModelOption[] {
  const rows: Array<{ id: string; label: string; base: string; baseLabel: string; effort: string }> = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split('\n')) {
    // 先去掉 CRLF 的行尾 \r，再去掉行内 spinner 的 \r 前缀，避免 CRLF 输入被截成空串。
    const line = (rawLine.replace(/\r+$/, '').split('\r').at(-1) ?? '').trim();
    const m = /^([A-Za-z0-9._-]+)\s{2,}(.+)$/.exec(line);
    if (!m) continue;
    const id = m[1]!;
    const label = m[2]!.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const suffix = agyEffortSuffix.exec(id);
    const labelSuffix = agyLabelEffort.exec(label);
    if (suffix && labelSuffix) {
      rows.push({
        id,
        label,
        base: id.slice(0, -suffix[0].length),
        baseLabel: label.slice(0, -labelSuffix[0].length),
        effort: suffix[1]!,
      });
    } else {
      rows.push({ id, label, base: '', baseLabel: '', effort: '' });
    }
  }
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!r.base) continue;
    const list = groups.get(r.base) ?? [];
    list.push(r);
    groups.set(r.base, list);
  }
  const out: ModelOption[] = [];
  const emittedBase = new Set<string>();
  for (const r of rows) {
    const group = r.base ? groups.get(r.base) : undefined;
    if (group && group.length >= 2) {
      if (emittedBase.has(r.base)) continue;
      emittedBase.add(r.base);
      const present = new Set(group.map((g) => g.effort));
      const efforts = agyEffortOrder.filter((e) => present.has(e));
      out.push({ id: r.base, label: r.baseLabel, efforts, defaultEffort: group[0]!.effort });
    } else {
      out.push({ id: r.id, label: r.label, efforts: [] });
    }
  }
  return out;
}

function dedupe(options: ModelOption[]): ModelOption[] {
  const seen = new Set<string>();
  return options.filter((o) => (seen.has(o.id) ? false : (seen.add(o.id), true)));
}
