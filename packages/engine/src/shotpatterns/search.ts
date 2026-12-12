/**
 * Deterministic bilingual (Chinese + English) intent search & lookup engine for
 * OnSet's Shot Pattern Catalog.
 *
 * Pure zero-dependency scoring with exact ID/title matching, CJK phrase & bigram extraction,
 * English stem normalization, curated bilingual intent synonyms, and deterministic tie-breaking.
 */
import { goTrimSpace } from '../gofmt';
import { compareBytes } from '../gojson';
import { SHOT_PATTERNS } from './catalog';
import {
  SHOT_PATTERN_CATEGORIES,
  type ShotAspectRatio,
  type ShotPattern,
  type ShotPatternCategoryId,
  type ShotPatternCategorySummary,
  type ShotPatternSearchHit,
  type ShotPatternSearchOptions,
} from './types';

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 100;

/** Curated bilingual synonym groups so Chinese & English intents cross-match reliably. */
const SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['ai', 'agent', 'llm', '智能体', '大模型', '人工智能'],
  ['tool', 'mcp', 'function', '工具', '调用', '插件'],
  ['rag', 'retrieval', 'vector', 'knowledge', '检索', '向量', '知识库'],
  ['memory', 'context', 'token', '记忆', '上下文', '缓存'],
  ['ui', 'product', 'interface', 'app', '界面', '交互', '产品'],
  ['cursor', 'click', 'button', 'pointer', '光标', '点击', '按钮'],
  ['code', 'diff', 'patch', 'editor', '代码', '源码', '补丁', '差异'],
  ['data', 'chart', 'metric', 'kpi', 'analytics', '数据', '图表', '指标', '统计'],
  ['finance', 'revenue', 'profit', 'stock', 'market', '金融', '财务', '营收', '股市', 'k线'],
  ['bar', 'column', 'rank', 'benchmark', '柱状图', '排名', '跑分', '竞速'],
  ['line', 'trend', 'curve', 'growth', '折线图', '趋势', '曲线', '增长'],
  ['funnel', 'conversion', 'retention', '漏斗', '转化', '留存'],
  ['donut', 'pie', 'gauge', 'ring', 'progress', '环形', '仪表', '占比', '进度'],
  ['algorithm', 'system', 'architecture', 'backend', '算法', '系统', '架构', '后端'],
  ['pipeline', 'workflow', 'conveyor', 'stage', '流水线', '工作流', '流程'],
  ['tree', 'dag', 'graph', 'node', '树', '图', '节点', '遍历'],
  ['queue', 'stack', 'buffer', 'memory', '队列', '栈', '缓冲', '内存'],
  ['cache', 'latency', 'speed', 'cdn', '缓存', '延迟', '加速'],
  ['science', 'math', 'physics', 'formula', 'equation', '科学', '数学', '物理', '公式', '方程'],
  ['vector', 'force', 'wave', 'optics', 'particle', '矢量', '波', '光学', '粒子', '流体'],
  ['compare', 'comparison', 'versus', 'vs', 'ab', 'before', 'after', '对比', '比较', '优劣', '前后'],
  ['transition', 'wipe', 'cut', 'reveal', 'morph', '转场', '切换', '揭示', '衔接', '变形'],
  ['timeline', 'history', 'roadmap', 'milestone', '时间轴', '历程', '路线图', '里程碑'],
  ['quote', 'headline', 'thesis', 'title', 'typography', '金句', '引用', '标题', '观点', '排版'],
  ['summary', 'recap', 'takeaway', 'checklist', 'conclusion', '总结', '复盘', '清单', '结论', '要点'],
  ['step', 'steps', 'recipe', 'guide', 'tutorial', '步骤', '教程', '指南', '方法'],
  ['quadrant', 'matrix', 'grid', 'heatmap', '象限', '矩阵', '网格', '热力图'],
  ['pause', 'hold', 'silence', 'breathing', '停顿', '留白', '呼吸'],
];

const SYNONYM_MAP = new Map<string, readonly string[]>();
for (const group of SYNONYM_GROUPS) {
  for (const term of group) {
    const existing = SYNONYM_MAP.get(term);
    const merged = existing ? [...new Set([...existing, ...group])] : group;
    SYNONYM_MAP.set(term, merged);
  }
}

const RATIO_ALIASES = new Map<string, ShotAspectRatio>([
  ['16:9', '16:9'],
  ['16x9', '16:9'],
  ['landscape-16x9', '16:9'],
  ['landscape', '16:9'],
  ['9:16', '9:16'],
  ['9x16', '9:16'],
  ['vertical-9x16', '9:16'],
  ['vertical', '9:16'],
  ['1:1', '1:1'],
  ['1x1', '1:1'],
  ['square-1x1', '1:1'],
  ['square', '1:1'],
  ['3:4', '3:4'],
  ['3x4', '3:4'],
  ['vertical-3x4', '3:4'],
]);

const PATTERN_BY_ID = new Map<string, ShotPattern>(SHOT_PATTERNS.map((p) => [p.id.toLowerCase(), p]));

/** Normalize a ratio string or OnSet canvas preset ID (e.g. `landscape-16x9` -> `16:9`). */
export function normalizeRatio(raw: string): ShotAspectRatio | null {
  const key = goTrimSpace(raw).toLowerCase();
  if (!key) return null;
  return RATIO_ALIASES.get(key) ?? null;
}

/** Resolve a category filter (exact ID or Chinese/English substring) to matching category IDs. */
export function resolveCategoryFilter(raw: string): ShotPatternCategoryId[] {
  const q = goTrimSpace(raw).toLowerCase();
  if (!q) return [];
  const exact = SHOT_PATTERN_CATEGORIES.find((c) => c.id === q);
  if (exact) return [exact.id];
  return SHOT_PATTERN_CATEGORIES.filter(
    (c) => c.id.includes(q) || c.title.zh.toLowerCase().includes(q) || c.title.en.toLowerCase().includes(q),
  ).map((c) => c.id);
}

/** Light English stemmer for plural/gerund query matching without external deps. */
function stemAscii(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) return word.slice(0, -3) + 'y';
  if (word.endsWith('ing') && word.length > 5) return word.slice(0, -3);
  if (word.endsWith('es') && word.length > 4 && /(ch|sh|s|x|z)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** Tokenize a mixed Chinese/English query into normalized search terms + CJK 2-grams. */
function tokenizeQuery(raw: string): { direct: string[]; bigrams: string[] } {
  const cleaned = goTrimSpace(raw).toLowerCase();
  if (!cleaned) return { direct: [], bigrams: [] };

  const direct = new Set<string>();
  const bigrams = new Set<string>();

  // Extract ASCII words/numbers
  for (const m of cleaned.matchAll(/[a-z0-9]+(?:[:./-][a-z0-9]+)*/g)) {
    const token = m[0];
    direct.add(token);
    if (token.includes('-') || token.includes('/')) {
      for (const part of token.split(/[-/]+/)) {
        if (part.length >= 2) {
          direct.add(part);
          direct.add(stemAscii(part));
        }
      }
    } else {
      const stemmed = stemAscii(token);
      if (stemmed !== token) direct.add(stemmed);
    }
  }

  // Extract contiguous CJK segments + sliding 2-grams for compound Chinese phrases
  for (const m of cleaned.matchAll(/[\u4e00-\u9fff]+/g)) {
    const seg = m[0];
    direct.add(seg);
    if (seg.length >= 2) {
      for (let i = 0; i <= seg.length - 2; i++) {
        bigrams.add(seg.slice(i, i + 2));
      }
    }
  }

  return { direct: [...direct], bigrams: [...bigrams] };
}

function expandSynonyms(terms: readonly string[]): string[] {
  const out = new Set<string>();
  for (const t of terms) {
    const grp = SYNONYM_MAP.get(t);
    if (!grp) continue;
    for (const syn of grp) {
      if (!terms.includes(syn)) out.add(syn);
    }
  }
  return [...out];
}

function scorePattern(
  pattern: ShotPattern,
  rawQuery: string,
  directTerms: readonly string[],
  bigrams: readonly string[],
  synonyms: readonly string[],
): { score: number; matchedTerms: string[] } {
  const q = goTrimSpace(rawQuery).toLowerCase();
  const idLower = pattern.id.toLowerCase();
  const titleZh = pattern.title.zh.toLowerCase();
  const titleEn = pattern.title.en.toLowerCase();
  const summaryZh = pattern.summary.zh.toLowerCase();
  const summaryEn = pattern.summary.en.toLowerCase();
  const intentsLower = pattern.intents.map((i) => i.toLowerCase());
  const categoryLower = pattern.category.toLowerCase();

  let score = 0;
  const matched = new Set<string>();

  if (idLower === q) {
    score += 120;
    matched.add(pattern.id);
  }
  if (titleZh === q || titleEn === q) {
    score += 85;
    matched.add(q);
  } else if (q.length >= 2 && (titleZh.includes(q) || titleEn.includes(q))) {
    score += 40;
    matched.add(q);
  }

  for (const term of directTerms) {
    let termScore = 0;
    if (idLower.includes(term)) termScore = Math.max(termScore, 36);
    if (intentsLower.some((intent) => intent === term)) termScore = Math.max(termScore, 45);
    if (titleZh.includes(term) || titleEn.includes(term)) termScore = Math.max(termScore, 34);
    if (intentsLower.some((intent) => intent.includes(term))) termScore = Math.max(termScore, 24);
    if (summaryZh.includes(term) || summaryEn.includes(term)) termScore = Math.max(termScore, 14);
    if (categoryLower.includes(term)) termScore = Math.max(termScore, 12);
    if (termScore > 0) {
      score += termScore;
      matched.add(term);
    }
  }

  for (const bg of bigrams) {
    if (matched.has(bg)) continue;
    let bgScore = 0;
    if (titleZh.includes(bg)) bgScore = Math.max(bgScore, 20);
    if (intentsLower.some((intent) => intent.includes(bg))) bgScore = Math.max(bgScore, 18);
    if (summaryZh.includes(bg)) bgScore = Math.max(bgScore, 10);
    if (bgScore > 0) {
      score += bgScore;
      matched.add(bg);
    }
  }

  let synTotal = 0;
  for (const syn of synonyms) {
    if (synTotal >= 24) break;
    const hit =
      titleZh.includes(syn) ||
      titleEn.includes(syn) ||
      intentsLower.some((intent) => intent === syn || intent.includes(syn)) ||
      summaryZh.includes(syn) ||
      summaryEn.includes(syn);
    if (hit) {
      synTotal += 10;
      matched.add(syn);
    }
  }
  score += Math.min(24, synTotal);

  return { score, matchedTerms: [...matched] };
}

/** Filter patterns by optional category and aspect ratio. */
export function listShotPatterns(opts: Pick<ShotPatternSearchOptions, 'category' | 'ratio'> = {}): ShotPattern[] {
  let pool: readonly ShotPattern[] = SHOT_PATTERNS;

  if (opts.category && goTrimSpace(opts.category) !== '') {
    const allowedCats = new Set(resolveCategoryFilter(opts.category));
    if (allowedCats.size === 0) return [];
    pool = pool.filter((p) => allowedCats.has(p.category));
  }

  if (opts.ratio && goTrimSpace(opts.ratio) !== '') {
    const normRatio = normalizeRatio(opts.ratio);
    if (!normRatio) return [];
    pool = pool.filter((p) => p.supportedRatios.includes(normRatio));
  }

  return [...pool];
}

/**
 * Search the deterministic Shot Pattern Catalog with bilingual Chinese/English intent matching.
 * When `query` is empty, returns filtered patterns in deterministic catalog order up to `limit`.
 */
export function searchShotPatterns(query: string, opts: ShotPatternSearchOptions = {}): ShotPatternSearchHit[] {
  const limit = Math.max(1, Math.min(MAX_LIMIT, opts.limit ?? DEFAULT_LIMIT));
  const pool = listShotPatterns({ category: opts.category, ratio: opts.ratio });
  const trimmed = goTrimSpace(query);

  if (!trimmed) {
    return pool.slice(0, limit).map((pattern) => ({
      pattern,
      score: 1,
      matchedTerms: [],
    }));
  }

  const { direct, bigrams } = tokenizeQuery(trimmed);
  const synonyms = expandSynonyms([...direct, ...bigrams]);

  const scored: ShotPatternSearchHit[] = [];
  for (const pattern of pool) {
    const { score, matchedTerms } = scorePattern(pattern, trimmed, direct, bigrams, synonyms);
    if (score > 0) scored.push({ pattern, score, matchedTerms });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return compareBytes(a.pattern.id, b.pattern.id);
  });

  return scored.slice(0, limit);
}

/** Exact case-insensitive lookup of a single shot pattern by ID. */
export function getShotPattern(id: string): ShotPattern | undefined {
  return PATTERN_BY_ID.get(goTrimSpace(id).toLowerCase());
}

/** Return all 7 shot pattern categories with exact pattern counts. */
export function listShotPatternCategories(): ShotPatternCategorySummary[] {
  const counts = new Map<ShotPatternCategoryId, number>();
  for (const p of SHOT_PATTERNS) {
    counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
  }
  return SHOT_PATTERN_CATEGORIES.map((cat) => ({
    ...cat,
    count: counts.get(cat.id) ?? 0,
  }));
}
