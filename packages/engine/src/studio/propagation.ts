import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as audition from '../audition';
import { envMap } from '../envutil';
import { marshal } from '../gojson';
import { isBlank, newToolchain } from '../mediaprobe';
import * as memory from '../memory';
import { verify as verifyResources } from '../renderassets';
import * as scene from '../scene';
import * as schedule from '../schedule';
import { examPreviewAudio } from './exammedia';
import { assertPilotGateUnlocked, assertStoryboardGateUnlocked } from './progress_gates';
import { propagationArtifactDigest } from './propagation_install';
import {
  excludedScenes,
  type PropagationContext,
  propagationContext,
  recallForPropagation,
  scanPropagationScene,
} from './propagation_scan';
import {
  acquirePropagationLease,
  type Candidate,
  candidateDir,
  latestCandidate,
  listPropagations,
  loadPropagation,
  type PropagationBatch,
  type PropagationTarget,
  propagationDir,
  propagationRunning,
  relative,
  savePropagation,
  settleInterrupted,
} from './propagation_store';
import { discoverFormalScenes, type SceneSummary } from './scenes';
import { containedPath } from './sessions_types';

export function scanPropagation(root: string, name: string) {
  const ctx = propagationContext(root, name);
  const summaries = discoverFormalScenes(root);
  const episodes = ctx.store.episodes();
  const excluded = excludedScenes(ctx, episodes);
  const priorRenders = new Map<string, memory.Episode[]>();
  for (const episode of episodes) {
    if (episode.source !== memory.SourceRender || !memory.passed(episode) || !episode.recalled?.includes(name))
      continue;
    const saved = priorRenders.get(episode.scene_dir) ?? [];
    saved.push(episode);
    priorRenders.set(episode.scene_dir, saved);
  }
  const applied = new Map<string, Set<string>>();
  for (const batch of listPropagations(root).filter((b) => b.lesson === name && b.digest === ctx.digest)) {
    for (const row of batch.targets.filter((r) => r.review === 'adopted')) {
      const sha = latestCandidate(row).output_sha256;
      if (!sha) continue;
      const hashes = applied.get(row.directory) ?? new Set<string>();
      hashes.add(sha);
      applied.set(row.directory, hashes);
    }
  }
  const matches = summaries.map((summary) =>
    scanPropagationScene(
      ctx,
      summary,
      excluded,
      applied.get(relative(root, summary.directory)) ?? new Set(),
      priorRenders.get(summary.directory) ?? [],
    ),
  );
  const applicable = matches.filter(
    (m, i) => m.recalled && !ctx.blocked && !excluded.has(fs.realpathSync(summaries[i].directory)),
  ).length;
  return { ctx, summaries, matches, applicable };
}

export function effectiveInputs(sc: scene.Scene, ctx: PropagationContext, recall: memory.RecallResult) {
  const env = scene.skillsEnvironment(envMap(), ctx.cfg.overlay);
  const resolved = scene.resolveAllSkills(recall.renderer, sc.directory, env, sc);
  return scene.fingerprint(attachPropagationRecall(ctx, sc, recall), recall.renderer, resolved, undefined, env);
}

function attachPropagationRecall(ctx: PropagationContext, sc: scene.Scene, recall: memory.RecallResult): scene.Scene {
  const exemplars = audition.pickExemplars(ctx.cfg.memory.dir, {
    renderer: recall.renderer,
    model: recall.model,
    features: recall.features,
    project: memory.projectName(ctx.root),
    sceneID: sc.id,
  });
  return { ...memory.attachRecall(recall, sc), ...(exemplars ? { exemplars } : {}) };
}

export function baselineIdentity(sc: scene.Scene, ctx: PropagationContext, recall: memory.RecallResult): string {
  const record = scene.loadRecord(sc);
  if (!record) throw new Error('当前原片没有对应的合格渲染记录');
  return marshal([
    record.output_sha256,
    record.fingerprint,
    effectiveInputs(sc, ctx, recall).fingerprint,
    propagationArtifactDigest(sc),
  ]);
}

export function sourceScene(root: string, row: PropagationTarget, summaries = discoverFormalScenes(root)): scene.Scene {
  const summary = summaries.find((s) => s.id === row.scene_id && relative(root, s.directory) === row.directory);
  if (!summary) throw new Error('正式镜头已经移走或替换，请重新扫描');
  return scene.load(containedPath(root, row.directory));
}

export function requireRecall(ctx: PropagationContext, sc: scene.Scene, actualModel?: string) {
  if (ctx.blocked) throw new Error(ctx.blocked);
  const recall = recallForPropagation(ctx, sc, actualModel);
  if (!recall.items.some((i) => i.name === ctx.lesson.name && i.digest === ctx.digest)) {
    throw new Error('指定经验未进入真实召回，请检查适用条件、模型和记忆预算');
  }
  return recall;
}

function inspect(sc: scene.Scene, ctx: PropagationContext): memory.Finding[] {
  const problems: memory.Finding[] = [];
  try {
    scene.verifyOutput(sc, envMap(), 0.15, true);
  } catch (err) {
    if (!(err instanceof scene.VerificationError)) throw err;
    problems.push(...err.problems.map((problem, i) => ({ check: err.checks?.[i] ?? scene.CheckOutputOther, problem })));
  }
  const checks = ctx.lesson.checked_by ?? [];
  if (checks.includes(scene.CheckFramesBlank)) {
    const stats = newToolchain(envMap()).frameStats(scene.outputPath(sc), 0);
    if (isBlank(stats)) problems.push({ check: scene.CheckFramesBlank, problem: '首帧为纯色或近似纯色' });
  }
  return [...problems, ...memory.readsPostCheck(sc, checks)];
}

async function renderCandidate(
  root: string,
  ctx: PropagationContext,
  batch: PropagationBatch,
  row: PropagationTarget,
  summary: SceneSummary[],
  output: scene.Writer,
  unsafe: boolean,
  signal?: AbortSignal,
): Promise<void> {
  const version = latestCandidate(row);
  const start = Date.now();
  let attempt: scene.Attempt | undefined;
  try {
    signal?.throwIfAborted();
    version.status = 'running';
    savePropagation(root, batch);
    const sc = sourceScene(root, row, summary);
    const recall = requireRecall(ctx, sc);
    const release = scene.acquireSceneLease(sc.directory, sc.id);
    let candidate: scene.Scene;
    try {
      version.baseline = baselineIdentity(sc, ctx, recall);
      version.before = inspect(sc, ctx);
      const stage = candidateDir(root, batch, row, version);
      candidate = freezeCandidate(root, sc, stage, version, summary);
    } finally {
      release();
    }
    version.input = audition.inputDigest(candidate);
    version.snapshot = recall.snapshot;
    version.renderer = recall.renderer;
    version.recall = {
      digest: memory.recallDigest(recall),
      names: memory.recallNames(recall),
      section: memory.recallSection(recall),
      used: recall.used,
      budget: recall.budget,
      model: recall.model,
    };
    savePropagation(root, batch);
    const prepared = attachPropagationRecall(ctx, candidate, recall);
    const readChecks = memory.readsChecks(ctx.lesson.checked_by ?? []);
    const env = envMap();
    const workers = schedule.renderWorkers(os.availableParallelism(), schedule.systemMemory(), 1);
    const run = scene.withRenderWorkers(
      {
        ...prepared,
        audition: true,
        fresh: true,
        isolatedEvidenceNote: readChecks.length ? memory.readsExamNote(readChecks) : undefined,
        afterAttempt: (a) => {
          attempt = a;
        },
      },
      workers,
    );
    await scene.run(run, ctx.cfg, unsafe, env, output, 0.15, signal);
    signal?.throwIfAborted();
    if (attempt?.outcome !== scene.OutcomeSucceeded) throw new Error('渲染未通过正式产物校验');
    const actual = requireRecall(ctx, sc, attempt.model);
    if (memory.recallDigest(actual) !== version.recall.digest) throw new Error('实际模型的正常召回与候选生成时不一致');
    const record = scene.loadRecord(candidate);
    if (!record || record.parts?.memory !== version.recall.digest || record.fingerprint !== attempt.fingerprint) {
      throw new Error('无法核实本次候选的提示词与渲染记录');
    }
    if (audition.inputDigest(scene.load(candidate.directory)) !== version.input)
      throw new Error('冻结的镜头输入在渲染期间被改写');
    verifyResources(candidate.directory);
    version.after = inspect(candidate, ctx);
    version.fingerprint = record.fingerprint;
    version.artifacts = propagationArtifactDigest(candidate, sc);
    version.output_sha256 = record.output_sha256;
    version.output = relative(root, scene.outputPath(candidate));
    version.status = 'succeeded';
  } catch (err) {
    version.status = signal?.aborted ? 'cancelled' : 'failed';
    version.error = signal?.aborted ? '用户取消了渲染' : (err as Error).message;
    output.write(`[${row.scene_id}] ${version.error}\n`);
  } finally {
    version.actual_model = attempt?.model;
    version.usage = attempt?.usage ?? undefined;
    version.warning = attempt?.warning || undefined;
    version.seconds = (Date.now() - start) / 1000;
    savePropagation(root, batch);
  }
}

function freezeCandidate(root: string, sc: scene.Scene, stage: string, version: Candidate, summaries: SceneSummary[]) {
  const work = path.join(stage, 'candidate');
  memory.freezeInput(sc, work);
  const original = path.join(stage, 'original.mp4');
  fs.copyFileSync(scene.outputPath(sc), original, fs.constants.COPYFILE_FICLONE);
  version.original = relative(root, original);
  const { preview_audio: audio } = examPreviewAudio(root, work, summaries) as { preview_audio?: Candidate['audio'] };
  if (audio) {
    const file = path.join(stage, 'voice.wav');
    fs.copyFileSync(containedPath(root, audio.path), file, fs.constants.COPYFILE_FICLONE);
    version.audio = { ...audio, path: relative(root, file) };
    const record = scene.loadRecord(sc);
    const timingInputs = ['scene.json', sc.transcript, sc.timing?.phrases ?? ''].filter(Boolean);
    version.original_audio_matches =
      !!record && timingInputs.every((name) => scene.inputMatchesRecord(sc, name, record));
  }
  return { ...scene.load(work), productionSource: sc.directory };
}

interface RenderOptions {
  id: string;
  task: string;
  name: string;
  expectedRule?: string;
  scenes: string[];
  output: scene.Writer;
  unsafe: boolean;
  signal?: AbortSignal;
}

export async function renderPropagation(root: string, opts: RenderOptions): Promise<PropagationBatch> {
  const release = acquirePropagationLease(root);
  try {
    return await renderBatch(root, opts);
  } finally {
    release();
  }
}

async function renderBatch(root: string, opts: RenderOptions): Promise<PropagationBatch> {
  const retry = opts.name === '';
  const existing = retry ? loadPropagation(root, opts.id) : null;
  if (existing && propagationRunning(existing)) throw new Error('这批候选仍在渲染');
  if (existing) settleInterrupted(existing);
  const { ctx, matches, summaries, applicable } = scanPropagation(root, existing?.lesson ?? opts.name);
  if (ctx.blocked) throw new Error(ctx.blocked);
  if (opts.expectedRule && opts.expectedRule !== ctx.digest) throw new Error('经验规则已更新，请重新扫描');
  if (existing && existing.digest !== ctx.digest) throw new Error('经验规则已更新，请重新扫描并创建推广任务');
  assertStoryboardGateUnlocked(root, false);
  const selected = new Set(opts.scenes);
  if (!selected.size || [...selected].some((id) => !matches.some((m) => m.scene_id === id && m.eligible))) {
    throw new Error('部分所选镜头已无法推广，请重新扫描');
  }
  assertPilotGateUnlocked(root, [...selected]);
  const targets: PropagationTarget[] = summaries
    .filter((s) => selected.has(s.id))
    .map((s) => ({
      scene_id: s.id,
      directory: relative(root, s.directory),
      text: matches.find((m) => m.scene_id === s.id)!.text,
      review: 'pending',
      versions: [{ generation: 1, status: 'queued' }],
    }));
  const batch: PropagationBatch = existing ?? {
    id: opts.id,
    created_at: new Date().toISOString(),
    lesson: ctx.lesson.name,
    description: ctx.lesson.description,
    rule: ctx.lesson.body,
    digest: ctx.digest,
    exam: ctx.exam,
    applicable,
    task_id: '',
    pid: 0,
    targets,
  };
  const selectedRows = batch.targets.filter((row) => selected.has(row.scene_id));
  if (existing) {
    if (selectedRows.length !== selected.size || selectedRows.some((r) => r.review === 'adopted')) {
      throw new Error('只能重新生成尚未采用的本批镜头');
    }
    for (const row of selectedRows) {
      row.versions.push({ generation: latestCandidate(row).generation + 1, status: 'queued' });
      row.review = 'pending';
      delete row.review_error;
    }
  } else {
    fs.mkdirSync(path.dirname(propagationDir(root, opts.id)), { recursive: true });
    fs.mkdirSync(propagationDir(root, opts.id));
  }
  batch.pid = process.pid;
  batch.task_id = opts.task;
  savePropagation(root, batch);
  try {
    // 一次只启动一个模型，复用正式调度的本机编码 worker 预算。
    for (const row of selectedRows)
      await renderCandidate(root, ctx, batch, row, summaries, opts.output, opts.unsafe, opts.signal);
  } finally {
    batch.pid = 0;
    savePropagation(root, settleInterrupted(batch));
  }
  return batch;
}
