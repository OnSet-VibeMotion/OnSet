/**
 * 内置可扩展的中英文动态图形（MG）声学分类词表与检索词映射器：
 * 将导演/分镜常用的中文或英文动作提示词（如「卡片飞入」「纸张翻页」「镜头推近」「键盘敲击」「开关点击」）
 * 自动规整为干净的英文声学检索词与推荐时长区间，同时允许运行时扩展注册新词条。
 */
import type { AcousticTaxonomyMatch, ResolvedAcousticQuery } from './types';

export interface AcousticCueEntry {
  cue: string;
  aliases: readonly string[];
  search_query: string;
  category: string;
  recommended_min_duration?: number;
  recommended_max_duration?: number;
}

export const DefaultAcousticTaxonomy: readonly AcousticCueEntry[] = [
  {
    cue: '卡片飞入',
    aliases: ['卡片飞入', '卡片滑入', '卡片出现', 'card fly in', 'card slide', 'card swipe'],
    search_query: 'whoosh soft card slide',
    category: 'ui',
    recommended_min_duration: 0.15,
    recommended_max_duration: 1.5,
  },
  {
    cue: '纸张翻页',
    aliases: ['纸张翻页', '翻页', '翻书', '纸张摩擦', 'paper flip', 'page turn', 'paper rustle'],
    search_query: 'paper page turn rustle',
    category: 'paper',
    recommended_min_duration: 0.2,
    recommended_max_duration: 2.0,
  },
  {
    cue: '纸张揉搓',
    aliases: ['纸张揉搓', '揉纸', '折纸', 'paper crumple', 'paper fold'],
    search_query: 'paper crumple fold',
    category: 'paper',
    recommended_min_duration: 0.2,
    recommended_max_duration: 2.5,
  },
  {
    cue: '镜头推近',
    aliases: ['镜头推近', '镜头推进', '拉近镜头', 'camera zoom', 'push in', 'camera whoosh'],
    search_query: 'cinematic whoosh riser subtle',
    category: 'camera',
    recommended_min_duration: 0.3,
    recommended_max_duration: 2.5,
  },
  {
    cue: '转场呼啸',
    aliases: ['转场呼啸', '快速转场', '甩镜', 'whip pan', 'cinematic whoosh', 'transition whoosh'],
    search_query: 'whoosh transition fast air',
    category: 'whoosh',
    recommended_min_duration: 0.2,
    recommended_max_duration: 2.0,
  },
  {
    cue: '键盘敲击',
    aliases: ['键盘敲击', '敲键盘', '打字', '机械键盘', 'keyboard typing', 'key press'],
    search_query: 'mechanical keyboard key press click',
    category: 'typing',
    recommended_min_duration: 0.1,
    recommended_max_duration: 3.0,
  },
  {
    cue: '开关点击',
    aliases: ['开关点击', '按钮点击', '点击开关', '轻点按钮', 'switch click', 'toggle click', 'ui click'],
    search_query: 'switch toggle button click',
    category: 'ui',
    recommended_min_duration: 0.05,
    recommended_max_duration: 1.0,
  },
  {
    cue: '弹窗提示',
    aliases: ['弹窗提示', '弹窗出现', '气泡弹出', '通知音', 'pop notification', 'ui pop'],
    search_query: 'soft pop bubble notification ui',
    category: 'ui',
    recommended_min_duration: 0.05,
    recommended_max_duration: 1.2,
  },
  {
    cue: '数字跳动',
    aliases: ['数字跳动', '计数器', '数据滚动', 'counter tick', 'number roll'],
    search_query: 'soft mechanical tick click',
    category: 'ui',
    recommended_min_duration: 0.05,
    recommended_max_duration: 1.5,
  },
  {
    cue: '玻璃碰撞',
    aliases: ['玻璃碰撞', '玻璃轻碰', '碰杯', 'glass clink', 'glass tap'],
    search_query: 'glass clink tap chime',
    category: 'glass_metal',
    recommended_min_duration: 0.1,
    recommended_max_duration: 2.0,
  },
  {
    cue: '金属撞击',
    aliases: ['金属撞击', '金属碰撞', '金属敲击', 'metal impact', 'metal hit', 'metallic clank'],
    search_query: 'metal impact hit clank',
    category: 'glass_metal',
    recommended_min_duration: 0.1,
    recommended_max_duration: 2.5,
  },
  {
    cue: '重低音落点',
    aliases: ['重低音落点', '低音重击', '标题砸落', 'cinematic hit', 'sub impact', 'boom hit'],
    search_query: 'cinematic sub bass impact hit',
    category: 'impact',
    recommended_min_duration: 0.3,
    recommended_max_duration: 3.0,
  },
  {
    cue: '印章盖章',
    aliases: ['印章盖章', '盖章', '敲章', '木块落下', 'stamp thud', 'wood thud'],
    search_query: 'rubber stamp thud wood hit',
    category: 'impact',
    recommended_min_duration: 0.08,
    recommended_max_duration: 1.2,
  },
  {
    cue: '快门拍照',
    aliases: ['快门拍照', '相机快门', '定格拍照', 'camera shutter', 'shutter click'],
    search_query: 'camera shutter mechanical click',
    category: 'camera',
    recommended_min_duration: 0.08,
    recommended_max_duration: 1.2,
  },
  {
    cue: '铅笔书写',
    aliases: ['铅笔书写', '写字', '画线', '粉笔书写', 'pencil write', 'pen scratch'],
    search_query: 'pencil writing on paper scratch',
    category: 'paper',
    recommended_min_duration: 0.25,
    recommended_max_duration: 3.0,
  },
  {
    cue: '时钟滴答',
    aliases: ['时钟滴答', '秒表滴答', '倒计时', 'clock tick', 'stopwatch tick'],
    search_query: 'clock tick mechanical steady',
    category: 'foley',
    recommended_min_duration: 0.2,
    recommended_max_duration: 4.0,
  },
  {
    cue: '水滴声',
    aliases: ['水滴声', '水滴', 'water drop', 'droplet'],
    search_query: 'water drop single plop',
    category: 'nature',
    recommended_min_duration: 0.1,
    recommended_max_duration: 1.5,
  },
  {
    cue: '雨声氛围',
    aliases: ['雨声氛围', '细雨', '窗外下雨', 'rain ambience', 'soft rain'],
    search_query: 'gentle rain ambience loop',
    category: 'ambience',
    recommended_min_duration: 2.0,
    recommended_max_duration: 30.0,
  },
  {
    cue: '室内环境音',
    aliases: ['室内环境音', '房间底噪', '房间氛围', 'room ambience', 'room tone'],
    search_query: 'quiet indoor room tone ambience',
    category: 'ambience',
    recommended_min_duration: 2.0,
    recommended_max_duration: 30.0,
  },
  {
    cue: '咖啡馆氛围',
    aliases: ['咖啡馆氛围', '人群环境', '背景交谈', 'cafe ambience', 'crowd murmur'],
    search_query: 'cafe background ambience chatter',
    category: 'ambience',
    recommended_min_duration: 2.0,
    recommended_max_duration: 30.0,
  },
  {
    cue: '微风环境',
    aliases: ['微风环境', '风声', 'wind ambience', 'soft breeze'],
    search_query: 'soft wind breeze ambience',
    category: 'ambience',
    recommended_min_duration: 2.0,
    recommended_max_duration: 25.0,
  },
  {
    cue: '木门开合',
    aliases: ['木门开合', '推门', '关门', 'door open', 'door close'],
    search_query: 'wooden door open latch foley',
    category: 'foley',
    recommended_min_duration: 0.3,
    recommended_max_duration: 3.0,
  },
  {
    cue: '脚步声',
    aliases: ['脚步声', '走路', 'footsteps', 'footstep'],
    search_query: 'footsteps wood floor foley',
    category: 'foley',
    recommended_min_duration: 0.2,
    recommended_max_duration: 4.0,
  },
  {
    cue: '风铃清脆',
    aliases: ['风铃清脆', '风铃', '提示铃声', 'wind chime', 'soft bell'],
    search_query: 'soft bell chime clear resonant',
    category: 'glass_metal',
    recommended_min_duration: 0.3,
    recommended_max_duration: 3.5,
  },
];

const customEntries: AcousticCueEntry[] = [];

/** 扩展注册自定义声学词条（不修改内置默认只读表）。 */
export function registerAcousticCue(entry: AcousticCueEntry): void {
  const idx = customEntries.findIndex((item) => item.cue === entry.cue);
  if (idx >= 0) customEntries[idx] = entry;
  else customEntries.push(entry);
}

/** 列出当前生效的全部声学分类词条（内置 + 扩展）。 */
export function listAcousticTaxonomy(extra: readonly AcousticCueEntry[] = []): AcousticCueEntry[] {
  return [...DefaultAcousticTaxonomy, ...customEntries, ...extra];
}

function normalizeLookup(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
}

function toMatch(entry: AcousticCueEntry): AcousticTaxonomyMatch {
  return {
    cue: entry.cue,
    search_query: entry.search_query,
    category: entry.category,
    ...(entry.recommended_min_duration !== undefined
      ? { recommended_min_duration: entry.recommended_min_duration }
      : {}),
    ...(entry.recommended_max_duration !== undefined
      ? { recommended_max_duration: entry.recommended_max_duration }
      : {}),
  };
}

/**
 * 将中文/英文动作提示词解析为声学英文检索词与推荐时长区间；
 * 未命中词表时原样透传用户的检索词。
 */
export function resolveAcousticQuery(rawQuery: string, extra: readonly AcousticCueEntry[] = []): ResolvedAcousticQuery {
  const original = rawQuery.trim();
  const norm = normalizeLookup(original);
  const all = listAcousticTaxonomy(extra);

  // 1. 优先精确命中 cue 或任一 alias
  for (const entry of all) {
    if (normalizeLookup(entry.cue) === norm || entry.aliases.some((a) => normalizeLookup(a) === norm)) {
      return {
        original_query: original,
        search_query: entry.search_query,
        matched: toMatch(entry),
      };
    }
  }

  // 2. 其次按最长 alias 子串匹配（照顾「轻柔的纸张翻页」等带修饰语的中文描述）
  let best: { entry: AcousticCueEntry; len: number } | null = null;
  for (const entry of all) {
    for (const alias of entry.aliases) {
      const aliasNorm = normalizeLookup(alias);
      if (aliasNorm.length < 2) continue;
      if (norm.includes(aliasNorm) && (!best || aliasNorm.length > best.len)) {
        best = { entry, len: aliasNorm.length };
      }
    }
  }
  if (best) {
    return {
      original_query: original,
      search_query: best.entry.search_query,
      matched: toMatch(best.entry),
    };
  }

  return {
    original_query: original,
    search_query: original,
  };
}
