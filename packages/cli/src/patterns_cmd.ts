/**
 * 确定性镜头模式目录命令（`onset patterns search` / `show` / `list`）。
 *
 * 面向独立 CLI 与 MCP（通过 `tool_search` 按需检索、`tool_call` 执行，不在 `CompactCoreOps` 中，
 * 保持 compact MCP eager schema 预算精确为 +0 B），支持中英文意图检索、画幅过滤与完整离线 HTML/SVG/Canvas 骨架输出。
 */
import * as shotpatterns from '@onset/engine/shotpatterns';
import { defineGroup } from './ops/cli';
import { bool, num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

const ratioChoices = ['16:9', '9:16', '1:1', '3:4', 'landscape-16x9', 'vertical-9x16', 'vertical-3x4', 'square-1x1'];

defineGroup({
  path: ['patterns'],
  summary: '确定性镜头模式库：按中英文意图检索 67 种离线 HTML/SVG/Canvas 镜头骨架与 Disney 12 法则参数',
  description: `片场内置 67 种离线确定性镜头模式（覆盖 AI 智能体、UI 交互、数据金融、算法架构、科学数学、叙事排版与对比转场 7 大类），
全部基于 window.ONSET_SCENE / SceneKit / motion-kit，零 Math.random()、零远程字体。
编排或写新镜头前，先检索意图匹配模式，再查看完整参数与离线骨架按本镜头文案和配色改写。`,
});

function validateOptionalRatio(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const norm = shotpatterns.normalizeRatio(trimmed);
  if (!norm) {
    throw new ParamError(`不支持的画幅比例 "${trimmed}"（可选：16:9 | 9:16 | 1:1 | 3:4）`);
  }
  return norm;
}

defineOp({
  name: 'patterns_search',
  cli: ['patterns', 'search'],
  summary: '按中英文意图关键词检索确定性镜头模式（支持分类与画幅筛选）',
  description: `按中英文意图关键词（如 "tool call"、"柱状图"、"前后对比"、"状态机"、"formula"、"转场"）检索内置 67 种确定性镜头模式。
支持按 category、ratio、limit 组合筛选，返回按相关性排序的候选列表及 motionTokens、disneyPrinciples 与摘要。全部本地离线执行。`,
  examples: [
    'patterns_search({"query": "tool call"})',
    'patterns_search({"query": "前后对比", "ratio": "16:9", "limit": 5})',
    'patterns_search({"query": "kpi", "category": "data-finance"})',
  ],
  params: {
    query: {
      type: 'string',
      description: '中英文意图关键词（留空时按筛选条件列出前 limit 条模式）',
      positional: 0,
    },
    category: {
      type: 'string',
      description: '按分类筛选（分类 ID 或中英文名子串，如 ai-agents、data-finance、算法）',
    },
    ratio: {
      type: 'string',
      description: '按画幅比例筛选（16:9 | 9:16 | 1:1 | 3:4，或画幅预设名如 landscape-16x9）',
      enum: ratioChoices,
    },
    limit: {
      type: 'integer',
      description: '最多返回条数（1–100）',
      default: 8,
    },
  },
  run: (p, { out }) => {
    const query = str(p.query).trim();
    const category = str(p.category).trim();
    const ratio = validateOptionalRatio(str(p.ratio));
    const limit = num(p.limit);
    if (limit < 1 || limit > 100) {
      throw new ParamError('limit 必须在 1 到 100 之间');
    }

    const hits = shotpatterns.searchShotPatterns(query, {
      category: category || undefined,
      ratio: ratio || undefined,
      limit,
    });

    const items = hits.map(({ pattern, score, matchedTerms }) => ({
      id: pattern.id,
      title: pattern.title,
      category: pattern.category,
      summary: pattern.summary,
      supported_ratios: pattern.supportedRatios,
      recommended_duration_sec: pattern.recommendedDurationSec,
      disney_principles: pattern.disneyPrinciples,
      motion_tokens: pattern.motionTokens,
      render_tech: pattern.renderTech,
      score,
      matched_terms: matchedTerms,
    }));

    if (items.length === 0) {
      out.write('没有匹配的镜头模式。可尝试更宽泛的关键词，或用 patterns_list({"categories": true}) 查看全部分类。\n');
    } else {
      const header = query ? `意图 "${query}" 命中 ${items.length} 条镜头模式` : `列出 ${items.length} 条镜头模式`;
      out.write(`${header}（用 patterns_show({"id": "<id>"}) 查看完整参数与离线骨架）：\n`);
      for (const item of items) {
        const dur = `${item.recommended_duration_sec[0]}–${item.recommended_duration_sec[1]}s`;
        out.write(
          `- ${item.id} | ${item.title.zh} / ${item.title.en} [${item.category}] (${item.supported_ratios.join(', ')}, ${dur}) — ${item.summary.zh}\n`,
        );
      }
    }

    return {
      data: {
        query,
        category: category || null,
        ratio: ratio || null,
        count: items.length,
        total_catalog: shotpatterns.SHOT_PATTERNS.length,
        patterns: items,
      },
    };
  },
});

defineOp({
  name: 'patterns_show',
  cli: ['patterns', 'show'],
  summary: '查看指定镜头模式的完整参数、Disney 12 法则与离线确定性骨架代码',
  description: `按模式 ID 查看单条确定性镜头模式的完整定义：中英文标题与摘要、适用画幅、推荐时长、
Disney 12 动效原则定量映射、motionTokens（缓动/交错/预备/落定/停留）、安全区与文案密度规范，以及可直接改造的离线 HTML/SVG/Canvas 骨架代码。`,
  examples: ['patterns_show({"id": "ai-tool-call-loop"})', 'patterns_show({"id": "data-kpi-counter-hero"})'],
  params: {
    id: {
      type: 'string',
      description: '镜头模式 ID（如 ai-tool-call-loop）',
      required: true,
      positional: 0,
    },
  },
  run: (p, { out }) => {
    const id = str(p.id).trim();
    const pattern = shotpatterns.getShotPattern(id);
    if (!pattern) {
      const suggestions = shotpatterns
        .searchShotPatterns(id, { limit: 3 })
        .map((h) => h.pattern.id)
        .join('、');
      const hint = suggestions ? `相近模式：${suggestions}` : '用 patterns_list({"categories": true}) 查看全部目录';
      throw new ParamError(`找不到镜头模式 "${id}"。${hint}`);
    }

    const principles = pattern.disneyPrinciples
      .map((pid) => shotpatterns.getDisneyPrinciple(pid))
      .filter((item): item is shotpatterns.DisneyPrincipleRule => Boolean(item));

    out.write(`${pattern.title.zh} / ${pattern.title.en} (${pattern.id})\n`);
    out.write(`分类：${pattern.category} | 渲染层：${pattern.renderTech}\n`);
    out.write(
      `画幅：${pattern.supportedRatios.join(', ')} | 推荐时长：${pattern.recommendedDurationSec[0]}–${pattern.recommendedDurationSec[1]}s\n`,
    );
    out.write(`简介：${pattern.summary.zh} (${pattern.summary.en})\n`);
    out.write(`意图标签：${pattern.intents.join(', ')}\n`);
    out.write(
      `动效参数：easing=${pattern.motionTokens.easing}, stagger=${pattern.motionTokens.staggerMs}ms, anticipation=${pattern.motionTokens.anticipationMs}ms, settle=${pattern.motionTokens.settleMs}ms${pattern.motionTokens.holdMs ? `, hold>=${pattern.motionTokens.holdMs}ms` : ''}\n`,
    );
    out.write(
      `版式规范：safeZones=[${pattern.layoutSpec.safeZones.join(', ')}], focal=${pattern.layoutSpec.focalAnchor}, density="${pattern.layoutSpec.maxTextDensity}"\n`,
    );
    out.write(`Disney 原则（${principles.length} 项定量映射）：\n`);
    for (const d of principles) {
      out.write(`  - #${d.number} ${d.title.zh} / ${d.title.en} (${d.id})\n`);
      for (const rule of d.quantitativeRules) {
        out.write(`    · 规则：${rule}\n`);
      }
      out.write(`    · 实现：${d.onsetImplementation}\n`);
    }
    out.write('离线确定性骨架：\n');
    out.write(pattern.scaffoldSnippet + '\n');

    return {
      data: {
        ...pattern,
        disney_principle_details: principles,
      },
    };
  },
});

defineOp({
  name: 'patterns_list',
  cli: ['patterns', 'list'],
  summary: '列出全部镜头模式分类或按分类/画幅浏览模式清单',
  description: `传 categories=true 列出全部 7 个镜头模式分类及其数量与适用场景；
否则列出所有匹配可选 category 与 ratio 过滤条件的镜头模式摘要。`,
  examples: [
    'patterns_list({"categories": true})',
    'patterns_list({"category": "ai-agents"})',
    'patterns_list({"ratio": "9:16"})',
  ],
  params: {
    categories: {
      type: 'boolean',
      description: '仅列出全部 7 个分类及各分类模式数量',
      default: false,
    },
    category: {
      type: 'string',
      description: '按分类 ID 或中英文名子串筛选模式',
    },
    ratio: {
      type: 'string',
      description: '按画幅比例筛选（16:9 | 9:16 | 1:1 | 3:4）',
      enum: ratioChoices,
    },
  },
  run: (p, { out }) => {
    const showCategories = bool(p.categories);
    const categories = shotpatterns.listShotPatternCategories();

    if (showCategories) {
      out.write(`片场确定性镜头模式库共 ${shotpatterns.SHOT_PATTERNS.length} 条，分 ${categories.length} 大类：\n`);
      for (const cat of categories) {
        out.write(`- ${cat.id} (${cat.count}) | ${cat.title.zh} / ${cat.title.en} — ${cat.description.zh}\n`);
      }
      return {
        data: {
          total_patterns: shotpatterns.SHOT_PATTERNS.length,
          categories,
        },
      };
    }

    const category = str(p.category).trim();
    const ratio = validateOptionalRatio(str(p.ratio));
    const patterns = shotpatterns.listShotPatterns({
      category: category || undefined,
      ratio: ratio || undefined,
    });

    out.write(`共 ${patterns.length} 条镜头模式：\n`);
    for (const item of patterns) {
      out.write(
        `- ${item.id} [${item.category}] ${item.title.zh} / ${item.title.en} (${item.supportedRatios.join(', ')})\n`,
      );
    }

    return {
      data: {
        category: category || null,
        ratio: ratio || null,
        count: patterns.length,
        patterns: patterns.map((item) => ({
          id: item.id,
          title: item.title,
          category: item.category,
          supported_ratios: item.supportedRatios,
          recommended_duration_sec: item.recommendedDurationSec,
          render_tech: item.renderTech,
        })),
      },
    };
  },
});
