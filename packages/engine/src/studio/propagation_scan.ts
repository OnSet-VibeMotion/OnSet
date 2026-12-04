import fs from 'node:fs';
import path from 'node:path';
import * as audition from '../audition';
import * as config from '../config';
import { envMap } from '../envutil';
import * as memory from '../memory';
import * as scene from '../scene';
import { readBinding } from '../series';
import { ValidRenderers } from '../tools';
import { discoverFormalScenes, type SceneSummary } from './scenes';

export interface PropagationMatch {
  scene_id: string;
  text: string;
  renderer: string;
  model: string;
  qualified: boolean;
  recalled: boolean;
  applied: boolean;
  eligible: boolean;
  match: string;
  reason: string;
}

export function propagationContext(root: string, name: string) {
  const cfg = config.load(root, null);
  const store = memory.openReadOnly(cfg.memory.dir);
  const lesson = store.find(name);
  if (lesson?.kind !== memory.KindLesson) throw new Error('经验不存在');
  const digest = memory.ruleDigest(lesson);
  const snapshotMatches = (id: number) => {
    if (id <= 0) return false;
    const snap = store.resolveSnapshot(id);
    return (
      !!snap &&
      memory
        .snapshotMemories(snap)
        .some((m) => m.name === name && m.status === memory.StatusActive && memory.ruleDigest(m) === digest)
    );
  };
  const exams = store.exams();
  let episodes: Map<string, memory.Episode> | undefined;
  const promotions = store.timeline().filter((e) => e.type === memory.EventPromote);
  const exam =
    [...lesson.verified_by].reverse().find((id) => {
      const result = exams.find((e) => e.id === id);
      if (result) {
        const incomplete = result.cells?.some((cell) => {
          if (cell.incomplete) return true;
          if (!cell.checks?.some((check) => check.startsWith(scene.ReadsCheckPrefix))) return false;
          episodes ??= new Map(store.episodes().map((e) => [e.id, e]));
          return episodes.get(cell.episode)?.problems?.some(memory.missingReadEvidence) === true;
        });
        return (
          result.verdict.pass &&
          !result.verdict.invalid &&
          !result.verdict.needs_human &&
          !incomplete &&
          ['promoted', 'retest-passed'].includes(result.applied) &&
          !!result.trials?.includes(name) &&
          snapshotMatches(result.snapshot)
        );
      }
      return (
        id.startsWith('audition-') &&
        promotions.some(
          (e) =>
            e.detail?.exam === id &&
            Array.isArray(e.detail?.memories) &&
            e.detail.memories.includes(name) &&
            snapshotMatches(e.snapshot ?? 0),
        )
      );
    }) ?? '';
  const snapshot = store.resolveSnapshot(cfg.memory.snapshot);
  const blocked = !cfg.memory.enabled
    ? '当前项目关闭了记忆。'
    : lesson.status !== memory.StatusActive || !exam
      ? '只有当前规则版本已通过正式考试并生效的经验可以推广。'
      : !snapshotMatches(snapshot?.id ?? 0)
        ? '项目使用的记忆快照未包含这条已生效的经验版本。'
        : '';
  return { root, cfg, store, lesson, digest, exam, snapshot: snapshot?.id ?? 0, blocked };
}

export type PropagationContext = ReturnType<typeof propagationContext>;

export function excludedScenes(ctx: PropagationContext, episodes: memory.Episode[]): Map<string, string> {
  const dirs = new Map<string, string>();
  const add = (dir: string, reason: string) => {
    if (!dir) return;
    try {
      dirs.set(fs.realpathSync(dir), reason);
    } catch {
      /* 历史来源可能已移走。 */
    }
  };
  const exam = ctx.store.exams().find((e) => e.id === ctx.exam);
  const questions = exam?.questions ?? [];
  const byEpisode = new Map(episodes.map((e) => [e.id, e]));
  const auditionIDs = [ctx.exam, ...(ctx.lesson.from_auditions ?? [])].filter((id) => id.startsWith('audition-'));
  if (auditionIDs.length) {
    const formal = new Map(discoverFormalScenes(ctx.root).map((sc) => [sc.id, sc.directory]));
    for (const row of audition.readVerdicts(ctx.cfg.memory.dir)) {
      if (auditionIDs.includes(row.audition) && row.project_dir && path.relative(ctx.root, row.project_dir) === '') {
        add(formal.get(row.scene_id) ?? '', row.audition === ctx.exam ? '已参与来源考试' : '参与了经验整理');
      }
    }
  }
  for (const id of ctx.lesson.from_episodes) add(byEpisode.get(id)?.scene_dir ?? '', '参与了经验整理');
  for (const q of questions) {
    const input = q.holdout ? q.input : (byEpisode.get(q.episode)?.scene_dir ?? '');
    add(input, '已参与来源考试');
    if (q.holdout && scene.findProjectRoot(input) === ctx.root) {
      add(discoverFormalScenes(ctx.root).find((s) => s.id === q.scene_id)?.directory ?? '', '已参与来源考试');
    }
  }
  if (ctx.exam.startsWith('audition-')) {
    try {
      const local = audition.load(ctx.root, ctx.exam);
      if (local.exam?.applied === 'promoted' && local.exam.lessons.includes(ctx.lesson.name)) {
        add(path.join(ctx.root, local.scene_dir), '已参与来源考试');
      }
    } catch {
      /* 可能在另一个项目完成了人评考试。 */
    }
  }
  return dirs;
}

export function recallForPropagation(ctx: PropagationContext, sc: scene.Scene, actualModel?: string) {
  const env = envMap();
  const renderer = sc.renderer || ctx.cfg.renderer;
  const model = actualModel ?? ctx.store.currentModel(renderer, env, config.rendererModelFor(ctx.cfg, renderer));
  return ctx.store.recallScene(sc, {
    snapshot: ctx.snapshot || -1,
    budget: ctx.cfg.memory.recallBudget,
    renderer,
    model,
    series: readBinding(ctx.root)?.series_id ?? '',
  });
}

/** 常规渲染的指纹可记录未探索的召回摘要，同时核对当前尝试和真实召回证据。 */
function usedInProduction(
  ctx: PropagationContext,
  sc: scene.Scene,
  record: scene.RenderRecord,
  episodes: memory.Episode[],
): boolean {
  if (!episodes.length) return false;
  let attempt: scene.Attempt;
  try {
    attempt = scene.parseAttempt(fs.readFileSync(scene.attemptLog(sc)));
  } catch {
    return false;
  }
  if (attempt.outcome !== scene.OutcomeSucceeded || attempt.fingerprint !== record.fingerprint) return false;
  const ended = Date.parse(attempt.ended_at);
  return episodes.some((episode) => {
    const created = Date.parse(episode.created_at);
    if (
      episode.fingerprint !== record.fingerprint ||
      episode.renderer !== attempt.renderer ||
      episode.model !== attempt.model ||
      episode.seconds !== attempt.seconds ||
      Math.floor(created / 1000) !== Math.floor(ended / 1000)
    ) {
      return false;
    }
    const snapshot = episode.snapshot > 0 ? ctx.store.resolveSnapshot(episode.snapshot) : null;
    return (
      !!snapshot &&
      memory.snapshotMemories(snapshot).some((m) => m.name === ctx.lesson.name && memory.ruleDigest(m) === ctx.digest)
    );
  });
}

export function scanPropagationScene(
  ctx: PropagationContext,
  summary: SceneSummary,
  excluded: Map<string, string>,
  appliedSHA: Set<string>,
  priorRenders: memory.Episode[],
): PropagationMatch {
  const row: PropagationMatch = {
    scene_id: summary.id,
    text: '',
    renderer: '',
    model: '',
    qualified: false,
    recalled: false,
    applied: false,
    eligible: false,
    match: '',
    reason: '',
  };
  try {
    const sc = scene.load(summary.directory);
    const recall = recallForPropagation(ctx, sc);
    const item = recall.items.find((i) => i.name === ctx.lesson.name && i.digest === ctx.digest);
    const omitted = recall.omitted.find((i) => i.name === ctx.lesson.name && i.digest === ctx.digest);
    const record = scene.loadRecord(sc);
    Object.assign(row, {
      text: sc.text,
      renderer: recall.renderer,
      model: recall.model,
      qualified: record !== null,
      recalled: ctx.cfg.memory.enabled && !!item,
      applied: !!record && (appliedSHA.has(record.output_sha256) || usedInProduction(ctx, sc, record, priorRenders)),
      match: item || omitted ? memory.recallReason((item ?? omitted)!) : '',
    });
    row.reason =
      ctx.blocked ||
      excluded.get(fs.realpathSync(sc.directory)) ||
      (!ValidRenderers.has(recall.renderer)
        ? '未配置可用的渲染工具'
        : !memory.appliesInScope(ctx.lesson.applies_when, recall.renderer, recall.model)
          ? '当前渲染工具或模型超出经验范围'
          : omitted
            ? omitted.omit_reason === 'budget'
              ? '召回字数预算不足'
              : '召回经验条数已满'
            : !item
              ? '当前镜头不满足经验的适用条件'
              : row.applied
                ? '当前产物已有同版本经验的使用记录'
                : !summary.exists
                  ? '首次正常渲染时按项目设置召回'
                  : !record
                    ? '当前视频没有可核实的合格渲染记录'
                    : summary.rendering
                      ? '镜头正在渲染'
                      : '');
    row.eligible = row.reason === '';
  } catch (err) {
    row.reason = (err as Error).message;
  }
  return row;
}
