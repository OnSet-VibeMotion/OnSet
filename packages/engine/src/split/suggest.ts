/**
 * AI 智能分集建议（split_suggest）：
 * 复用 promptopt.callOnce（零新增 API Key、空临时目录、零命令权限），
 * 对模型输出做强白名单校验（镜头连续无遗漏、禁止红灯切点），不合格带 retryNote 自动重试一次。
 */
import type { Config } from '../config';
import { goTrimSpace } from '../gofmt';
import { marshalIndent } from '../gojson';
import * as promptopt from '../promptopt';
import { buildSplitPlanFromCuts } from './analyze';
import type { SplitAnalysis, SplitPlan } from './types';

export interface SplitSuggestInput {
  analysis: SplitAnalysis;
  targetEpisodes?: number;
  targetMinutes?: number;
  instruction?: string;
}

export interface RunSplitSuggestOptions {
  cfg: Pick<Config, 'optimizer' | 'optimizerModel' | 'orchestrator' | 'orchestratorModel'> &
    Partial<Pick<Config, 'optimizerOptions' | 'orchestratorOptions'>>;
  env: Record<string, string>;
  unsafe: boolean;
  signal?: AbortSignal;
  /** 供单测注入的 mock 调用函数；缺省走 promptopt.callOnce。 */
  call?: (prompt: string) => Promise<string>;
}

export interface SplitSuggestResult {
  plan: SplitPlan;
  rationale: string;
  warnings: string[];
  tool: string;
  model?: string;
}

export class SplitSuggestRejected extends Error {
  constructor(
    message: string,
    readonly retryNote: string,
  ) {
    super(message);
    this.name = 'SplitSuggestRejected';
  }
}

export function buildSplitSuggestPrompt(input: SplitSuggestInput, retryNote = ''): string {
  const { analysis, targetEpisodes, targetMinutes, instruction } = input;
  const boundaryByAfter = new Map(analysis.boundaries.map((b) => [b.after_scene_id, b]));
  const evidence = {
    project_title: analysis.project_title,
    total_duration_seconds: analysis.duration_seconds,
    ...(targetEpisodes ? { target_episodes: targetEpisodes } : {}),
    ...(targetMinutes ? { target_minutes_per_episode: targetMinutes } : {}),
    ...(instruction && goTrimSpace(instruction) ? { user_instruction: goTrimSpace(instruction) } : {}),
    scenes: analysis.scenes.map((s) => {
      const rb = boundaryByAfter.get(s.id);
      return {
        id: s.id,
        chapter: s.chapter,
        duration_s: s.duration_seconds,
        summary: s.summary.slice(0, 72),
        ...(rb
          ? {
              right_boundary: {
                grade: rb.grade,
                cross_chapter: rb.cross_chapter,
                align_gap_ms: rb.align_gap_ms,
                handoff: rb.handoff_device,
              },
            }
          : {}),
      };
    }),
  };

  let prompt = `你是视频总编导，请把一条长视频拆分成多集。
规则：
1. 每集必须由连续镜头组成，全部镜头按原顺序完整覆盖、不得重叠或遗漏。
2. 严禁在 right_boundary.grade === "blocked" 的镜头后切分；优先选择 cross_chapter=true 或 grade="clean" 的切点。
3. 各集时长尽量均衡，并为每集起一个简洁吸引人的中文标题（不超过 28 字）与一句分集理由。
4. 只输出一个合法 JSON 对象，不要包含 Markdown 代码块或额外解释，结构如下：
{"rationale":"整体拆分思路","episodes":[{"title":"标题","start_scene_id":"scene-001","end_scene_id":"scene-007","rationale":"本集定位"}]}

项目数据：
${marshalIndent(evidence)}
`;
  if (retryNote) prompt += `\n上一次输出的问题：${retryNote}\n请修正后重新输出纯 JSON。\n`;
  return prompt;
}

export function parseSplitSuggestion(
  raw: string,
  analysis: SplitAnalysis,
): { plan: SplitPlan; rationale: string; warnings: string[] } {
  const obj = promptopt.extractJSONObject(raw, 'episodes');
  if (!obj || !Array.isArray(obj.episodes) || obj.episodes.length < 2) {
    throw new SplitSuggestRejected(
      '模型回复里没有合法的 episodes 分集数组',
      '请只输出合法 JSON 对象，包含至少 2 集的 episodes 数组。',
    );
  }
  const indexById = new Map(analysis.scenes.map((s, idx) => [s.id, idx]));
  const boundaryByAfter = new Map(analysis.boundaries.map((b) => [b.after_index, b]));
  const warnings: string[] = [];
  const cuts: number[] = [];
  const titles: string[] = [];
  const rationales: string[] = [];

  let rawCursor = 0;
  let lastSnappedCut = -1;
  const rawEps = obj.episodes as Array<Record<string, unknown>>;
  for (let i = 0; i < rawEps.length; i++) {
    const item = rawEps[i];
    if (!item || typeof item !== 'object') {
      throw new SplitSuggestRejected('分集条目格式无效', 'episodes 中每一项必须是对象。');
    }
    const startIdx = typeof item.start_scene_id === 'string' ? indexById.get(item.start_scene_id) : undefined;
    const endIdx = typeof item.end_scene_id === 'string' ? indexById.get(item.end_scene_id) : undefined;
    if (startIdx === undefined || endIdx === undefined || endIdx < startIdx) {
      throw new SplitSuggestRejected(
        `第 ${i + 1} 集镜头范围无效`,
        '每集的 start_scene_id 与 end_scene_id 必须来自给定 scenes 且递增。',
      );
    }
    if (startIdx !== rawCursor) {
      throw new SplitSuggestRejected(
        `第 ${i + 1} 集起点与上一集不连续`,
        `第 ${i + 1} 集的 start_scene_id 必须是 ${analysis.scenes[rawCursor]?.id}，不能重叠或跳过镜头。`,
      );
    }
    if (i < rawEps.length - 1) {
      let cutIdx = endIdx;
      const b = boundaryByAfter.get(cutIdx);
      if (b?.grade === 'blocked') {
        const minAllowed = Math.max(0, lastSnappedCut + 1);
        const maxAllowed = analysis.scenes.length - 2;
        const alt = [cutIdx - 1, cutIdx + 1].find(
          (c) => c >= minAllowed && c <= maxAllowed && boundaryByAfter.get(c)?.grade !== 'blocked',
        );
        if (alt === undefined) {
          throw new SplitSuggestRejected(
            `切点 ${analysis.scenes[cutIdx].id} 是红灯阻塞边界`,
            `禁止在 ${analysis.scenes[cutIdx].id}（blocked）处切分，请改选其他安全边界。`,
          );
        }
        warnings.push(`AI 建议的切点 ${analysis.scenes[cutIdx].id} 为红灯，已自动吸附到 ${analysis.scenes[alt].id}`);
        cutIdx = alt;
      }
      if (cutIdx <= lastSnappedCut) {
        throw new SplitSuggestRejected('切点位置重叠', '请确保每集至少包含 1 个镜头。');
      }
      cuts.push(cutIdx);
      lastSnappedCut = cutIdx;
      rawCursor = endIdx + 1;
    } else {
      if (endIdx !== analysis.scenes.length - 1) {
        throw new SplitSuggestRejected(
          '最后一集没有覆盖到最后一个镜头',
          `最后一集的 end_scene_id 必须是 ${analysis.scenes[analysis.scenes.length - 1].id}。`,
        );
      }
      rawCursor = analysis.scenes.length;
    }
    titles.push(typeof item.title === 'string' ? goTrimSpace(item.title) : '');
    rationales.push(typeof item.rationale === 'string' ? goTrimSpace(item.rationale) : '');
  }

  const plan = buildSplitPlanFromCuts(analysis, cuts, {
    planId: `split-${cuts.length + 1}ep-ai`,
    titles,
    rationales,
  });
  return {
    plan,
    rationale: typeof obj.rationale === 'string' ? goTrimSpace(obj.rationale) : '',
    warnings,
  };
}

export async function suggestSplitPlan(
  input: SplitSuggestInput,
  opts: RunSplitSuggestOptions,
): Promise<SplitSuggestResult> {
  const { tool, model, options } = promptopt.optimizerOf(opts.cfg);
  if (!opts.call && !tool) {
    throw new Error('还没有配置可用的 AI 工具，请先在设置里配置编排工具或润色工具');
  }
  const runner =
    opts.call ??
    ((prompt: string) =>
      promptopt.callOnce({
        tool,
        model,
        options,
        prompt,
        env: opts.env,
        unsafe: opts.unsafe,
        signal: opts.signal,
        ledgerFile: '',
        source: 'split-suggest',
      }));

  let retryNote = '';
  for (let attempt = 0; ; attempt++) {
    const raw = await runner(buildSplitSuggestPrompt(input, retryNote));
    try {
      const parsed = parseSplitSuggestion(raw, input.analysis);
      return {
        ...parsed,
        tool: tool || 'mock',
        ...(model ? { model } : {}),
      };
    } catch (err) {
      if (!(err instanceof SplitSuggestRejected) || attempt >= 1) throw err;
      retryNote = err.retryNote;
    }
  }
}
