import './testsupport';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as memory from '../memory';
import { writeSceneDir } from '../memory/testsupport';
import * as scene from '../scene';
import { runAll } from '../schedule';
import { renderPropagation, scanPropagation } from './propagation';
import { installPropagation } from './propagation_install';
import { reviewPropagation } from './propagation_review';
import {
  candidateDir,
  latestCandidate,
  loadPropagation,
  savePropagation,
  settleInterrupted,
} from './propagation_store';
import * as tasks from './tasks';
import { setEnv, startStudio, studioRequest, tempDir, waitStudioTask, writeStudioFile } from './testsupport';

const name = 'onset-test-grid';
const renderer = 'claude';
const model = 'model-fixture';
const endpoint = '/api/memory/propagation';
const id = () => `prop-${randomUUID()}`;
const output = { write: () => {} };

async function fixture() {
  const root = fs.realpathSync(tempDir());
  setEnv('ONSET_MEMORY_DIR', tempDir());
  const setup = (extra = '') =>
    writeStudioFile(
      path.join(root, 'onset.conf'),
      `MEMORY=on\nRENDERER=${renderer}\nRENDERER_MODEL=${model}\n${extra}`,
    );
  setup();
  const dir = (key: string) => path.join(root, 'scenes', key);
  const a = writeSceneDir(dir('a'), 'a', 'grid A', '');
  for (const key of ['b', 'c', 'd', 'e', 'holdout']) {
    const sc = writeSceneDir(dir(key), key, key === 'd' ? 'other content' : `grid ${key}`, '');
    if (key !== 'e') {
      writeStudioFile(scene.outputPath(sc), `original video ${key}`);
      writeStudioFile(path.join(sc.directory, 'index.html'), `old composition ${key}`);
      scene.writeRecord(sc, scene.fingerprint(sc, renderer, {}));
    }
  }
  writeSceneDir(path.join(root, 'production', 'archive', 'archived'), 'archived', 'grid', '');
  writeSceneDir(path.join(root, 'production', 'studio', 'auditions', 'copy'), 'copy', 'grid', '');
  const store = memory.open(process.env.ONSET_MEMORY_DIR!);
  const initial = store.takeSnapshot('fixture', 'before', false).id;
  const source = store.recordAttempt(
    a,
    scene.newAttempt({
      renderer,
      model,
      outcome: scene.OutcomeVerificationFailed,
      checks: ['determinism.random'],
      problems: ['test fixture'],
    }),
    { source: memory.SourceRender },
  );
  store.write(
    memory.newMemory({
      name,
      kind: memory.KindLesson,
      status: memory.StatusTrial,
      body: '固定格栅位置，每次使用相同的行数。',
      description: '固定格栅位置',
      from_episodes: [source.id],
      checked_by: ['determinism.random'],
      applies_when: memory.newApplies({ keywords: ['grid'], models: [model], renderers: [renderer] }),
    }),
  );
  const examine = () =>
    store.exam({
      renderers: [renderer],
      modelOf: () => model,
      trial: [name],
      budget: 1200,
      repeat: 1,
      jobs: 1,
      holdout: [dir('holdout')],
      workspace: path.join(root, 'production', 'memory-exams'),
      run: async (sc) =>
        scene.newAttempt(
          sc.memory?.names?.includes(name)
            ? { model, outcome: scene.OutcomeSucceeded }
            : {
                model,
                outcome: scene.OutcomeVerificationFailed,
                checks: ['determinism.random'],
                problems: ['test fixture'],
              },
        ),
    });
  const hash = (key: string) =>
    [
      scene.outputPath(scene.load(dir(key))),
      path.join(dir(key), 'index.html'),
      path.join(dir(key), scene.RecordFile),
    ].map((file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
  return { root, dir, setup, store, initial, examine, hash };
}

function stubRender(failure?: (sc: scene.Scene, signal?: AbortSignal) => string) {
  vi.spyOn(scene, 'verifyOutput').mockImplementation(() => {});
  return vi.spyOn(scene, 'run').mockImplementation(async (sc, _cfg, _unsafe, _env, _writer, _tolerance, signal) => {
    const error = failure?.(sc, signal);
    expect(sc.memory?.section).toContain('固定格栅位置');
    expect(sc.audition).toBe(true);
    if (error) {
      sc.afterAttempt?.(scene.newAttempt({ model, outcome: scene.OutcomeFailed, error }));
      throw new Error(error);
    }
    const env = scene.skillsEnvironment({}, {});
    const skills = scene.resolveAllSkills(renderer, sc.directory, env, sc);
    const fingerprint = scene.fingerprint(sc, renderer, skills, undefined, env);
    writeStudioFile(scene.outputPath(sc), `candidate video ${sc.id}`);
    writeStudioFile(path.join(sc.directory, 'index.html'), `candidate source ${sc.id}`);
    scene.writeRecord(sc, fingerprint);
    sc.afterAttempt?.(
      scene.newAttempt({ renderer, model, outcome: scene.OutcomeSucceeded, fingerprint: fingerprint.fingerprint }),
    );
  });
}

afterEach(() => vi.restoreAllMocks());

describe('production promotion using a simulated rendering worker', () => {
  it('rolls back every touched production file when the final input check fails after staging', async () => {
    const f = await fixture();
    const original = scene.load(f.dir('b'));
    const before = f.hash('b');
    const work = tempDir();
    const proposed = writeSceneDir(path.join(work, 'candidate'), 'b', 'grid b', '');
    writeStudioFile(scene.outputPath(proposed), 'new video');
    writeStudioFile(path.join(proposed.directory, 'index.html'), 'new composition');
    writeStudioFile(path.join(proposed.directory, 'added.txt'), 'new dependency');
    const commit = vi.fn();
    expect(() =>
      installPropagation(
        original,
        proposed,
        work,
        () => {
          expect(() => scene.acquireSceneLease(original.directory, original.id)).toThrow('尚未恢复');
          throw new Error('resource changed during installation');
        },
        commit,
      ),
    ).toThrow('resource changed during installation');
    expect(f.hash('b')).toEqual(before);
    expect(fs.existsSync(path.join(original.directory, 'added.txt'))).toBe(false);
    expect(fs.readdirSync(path.join(original.directory, 'attempts'))).toEqual([]);
    scene.acquireSceneLease(original.directory, original.id)();
    expect(commit).not.toHaveBeenCalled();
  });

  it('finishes committed installs without rolling back media and keeps serving history after another install fails', async () => {
    const f = await fixture();
    await f.examine();
    stubRender();
    const batch = await renderPropagation(f.root, {
      id: id(),
      task: '',
      name,
      scenes: ['b', 'c'],
      output,
      unsafe: false,
    });
    const [b, c] = batch.targets;
    for (const row of [b, c]) {
      const work = candidateDir(f.root, batch, row, latestCandidate(row));
      writeStudioFile(path.join(work, 'backup', 'out.mp4'), 'backup must not replace current video');
      writeStudioFile(
        path.join(work, 'install.json'),
        JSON.stringify({
          guarded: true,
          files: [{ path: 'out.mp4', existed: true }],
          archive: 'attempt-01',
        }),
      );
      writeStudioFile(
        path.join(f.dir(row.scene_id), scene.PendingAdoptionFile),
        path.relative(f.dir(row.scene_id), work).split(path.sep).join('/'),
      );
    }
    const installed = path.join(f.dir('b'), 'out.mp4');
    writeStudioFile(installed, 'committed candidate');
    const render = vi.fn(async () => {
      throw new Error('another render failed');
    });
    const report = await runAll(new AbortController().signal, [scene.load(f.dir('b'))], 1, 1, render);
    expect(render).toHaveBeenCalledOnce();
    expect(report.scenes[0].reason).toContain('another render failed');
    expect(report.scenes[0].reason).toContain('尚未恢复');
    expect(fs.readFileSync(installed, 'utf8')).toBe('committed candidate');
    b.review = 'adopted';
    latestCandidate(b).decision = { kind: 'adopted', at: new Date().toISOString() };
    c.directory = 'scenes/removed';
    savePropagation(f.root, batch);
    const badID = id();
    savePropagation(f.root, { ...batch, id: badID, targets: [{ ...b, versions: [] }] });
    const server = startStudio({ projectPath: f.root, configPath: path.join(tempDir(), 'projects.json') });
    const response = await studioRequest(server, 'GET', endpoint);
    expect(response.status).toBe(200);
    expect(response.body.batches.map((item: { id: string }) => item.id)).toEqual([batch.id]);
    expect(fs.readFileSync(installed, 'utf8')).toBe('committed candidate');
    scene.acquireSceneLease(f.dir('b'), 'b')();
    expect(loadPropagation(f.root, batch.id).targets[1].review_error).toContain('移走');
    expect(fs.existsSync(path.join(candidateDir(f.root, batch, c, latestCandidate(c)), 'install.json'))).toBe(true);
  });

  it('scans official scenes and checks active proof, current scope, pins and normal budget', async () => {
    const f = await fixture();
    expect(scanPropagation(f.root, name).ctx.blocked).toContain('正式考试');
    expect((await f.examine()).verdict.pass).toBe(true);
    const { matches, applicable } = scanPropagation(f.root, name);
    expect(matches.map((m) => m.scene_id)).toEqual(['a', 'b', 'c', 'd', 'e', 'holdout']);
    expect(matches.filter((m) => m.eligible).map((m) => m.scene_id)).toEqual(['b', 'c']);
    expect(applicable).toBe(3);
    expect(matches.find((m) => m.scene_id === 'e')).toMatchObject({
      recalled: true,
      qualified: false,
      eligible: false,
    });
    expect(matches.find((m) => m.scene_id === 'holdout')?.reason).toContain('来源考试');
    f.setup(`MEMORY_SNAPSHOT=${f.initial}\n`);
    expect(scanPropagation(f.root, name).ctx.blocked).toContain('快照');
    f.setup('MEMORY=off\n');
    expect(scanPropagation(f.root, name).ctx.blocked).toContain('关闭');
    f.setup('MEMORY_RECALL_BUDGET=1\n');
    expect(scanPropagation(f.root, name).matches.find((m) => m.scene_id === 'b')?.reason).toContain('字数预算');
    f.setup();
    const original = f.store.find(name)!;
    f.store.write({ ...original, body: '修改考试以后生效的规则' });
    expect(scanPropagation(f.root, name).ctx.blocked).toContain('当前规则版本');
  });

  it('recognizes the same lesson version in a verified normal production render', async () => {
    const f = await fixture();
    expect((await f.examine()).verdict.pass).toBe(true);
    const source = scene.load(f.dir('e'));
    const recall = f.store.recallScene(source, { renderer, model, budget: 2000 });
    const prepared = memory.attachRecall(recall, source);
    const inputs = scene.fingerprint(prepared, renderer, {});
    const ended = new Date();
    const attempt = scene.newAttempt({
      renderer,
      model,
      fingerprint: inputs.fingerprint,
      outcome: scene.OutcomeSucceeded,
      ended_at: ended.toISOString(),
      seconds: 4,
    });
    writeStudioFile(scene.outputPath(source), 'first production output');
    scene.writeRecord(source, inputs);
    scene.writeAttempt(source, attempt);
    const receipt = f.store.recordAttempt(prepared, attempt, { source: memory.SourceRender });
    // Both timestamps can be serialized at second precision. Use the persisted receipt clock for the fixture.
    scene.writeAttempt(source, { ...attempt, ended_at: receipt.created_at });
    const row = () => scanPropagation(f.root, name).matches.find((m) => m.scene_id === 'e');
    expect(row()).toMatchObject({ applied: true, eligible: false });
    scene.writeAttempt(source, { ...attempt, ended_at: new Date(ended.getTime() + 60000).toISOString() });
    expect(row()?.applied).toBe(false);
  });

  it('runs the Studio job, shows durable candidates, adopts one and leaves rejected and confirmed film bytes intact', async () => {
    const f = await fixture();
    expect((await f.examine()).verdict.pass).toBe(true);
    stubRender();
    const server = startStudio({ projectPath: f.root, configPath: path.join(tempDir(), 'projects.json') });
    const call = vi.spyOn(tasks, 'runStudioOp').mockImplementation(async (_server, signal, _project, op, props) => {
      const params = props as {
        id: string;
        scenes: string[];
        versions: string[];
        name: string;
        task: string;
        decision: 'adopt' | 'reject';
      };
      if (op === 'memory_propagate') await renderPropagation(f.root, { ...params, output, unsafe: false, signal });
      else if (op === 'memory_propagation_review')
        reviewPropagation(f.root, params.id, params.scenes, params.versions, params.decision, signal);
      else throw new Error(op);
      return { text: '' };
    });
    const beforeB = f.hash('b');
    const beforeC = f.hash('c');
    const scan = (await studioRequest(server, 'GET', `${endpoint}?name=${name}`)).body;
    const response = await studioRequest(
      server,
      'POST',
      endpoint,
      JSON.stringify({
        action: 'start',
        scenes: ['b', 'c'],
        name,
        project: scan.project,
        digest: scan.digest,
      }),
    );
    expect(response.status).toBe(202);
    expect((await waitStudioTask(server, response.body.task_id)).status).toBe('succeeded');
    expect(call).toHaveBeenCalledOnce();
    expect(f.hash('b')).toEqual(beforeB);
    expect(f.hash('c')).toEqual(beforeC);
    const reopened = startStudio({ projectPath: f.root, configPath: path.join(tempDir(), 'projects.json') });
    const history = (await studioRequest(reopened, 'GET', endpoint)).body.batches;
    expect(history[0].targets.map(latestCandidate)).toMatchObject([
      { status: 'succeeded', actual_model: model },
      { status: 'succeeded', actual_model: model },
    ]);
    const film = path.join(f.root, 'final.mp4');
    writeStudioFile(film, 'approved film');
    const evidence = f.store.episodes().length;
    for (const [action, key] of [
      ['adopt', 'b'],
      ['reject', 'c'],
    ]) {
      const task = await studioRequest(
        reopened,
        'POST',
        endpoint,
        JSON.stringify({
          action,
          id: response.body.id,
          scenes: [key],
          versions: ['1'],
        }),
      );
      expect(task.status).toBe(202);
      expect((await waitStudioTask(reopened, task.body.task_id)).status).toBe('succeeded');
    }
    expect(loadPropagation(f.root, response.body.id).targets.map((r) => r.review)).toEqual(['adopted', 'rejected']);
    expect(f.hash('b')).not.toEqual(beforeB);
    const adoptedOutput = path.join(f.root, latestCandidate(history[0].targets[0]).output!);
    for (const file of ['out.mp4', 'index.html']) {
      expect(fs.readFileSync(path.join(f.dir('b'), file))).toEqual(
        fs.readFileSync(path.join(path.dirname(adoptedOutput), file)),
      );
    }
    expect(f.hash('c')).toEqual(beforeC);
    expect(fs.readFileSync(film, 'utf8')).toBe('approved film');
    expect(fs.readFileSync(path.join(f.dir('b'), 'attempts', 'attempt-01', 'out.mp4'), 'utf8')).toBe(
      'original video b',
    );
    expect(scene.loadRecord(scene.load(f.dir('b')))?.parts?.memory).toBeTruthy();
    expect(f.store.episodes()).toHaveLength(evidence);
    expect(scanPropagation(f.root, name).matches.find((m) => m.scene_id === 'b')?.applied).toBe(true);
  });

  it('retains successful siblings, rejects changed inputs and keeps originals on quota failure, cancellation and retry', async () => {
    const f = await fixture();
    await f.examine();
    const cancelled = new AbortController();
    stubRender((sc) => (sc.id === 'c' ? 'quota exceeded' : ''));
    const start = { id: id(), task: '', name, scenes: ['b', 'c'], output, unsafe: false };
    const b = f.hash('b');
    const c = f.hash('c');
    const batch = await renderPropagation(f.root, start);
    expect(batch.targets.map(latestCandidate)).toMatchObject([
      { status: 'succeeded' },
      { status: 'failed', error: 'quota exceeded' },
    ]);
    writeStudioFile(path.join(f.dir('b'), 'prompt.md'), 'changed effective input');
    expect(() => reviewPropagation(f.root, start.id, ['b'], ['2'], 'adopt')).toThrow('候选版本已经变化');
    const review = reviewPropagation(f.root, start.id, ['b'], ['1'], 'adopt');
    expect(review.targets[0].review_error).toContain('已经变化');
    expect(f.hash('b')).toEqual(b);
    expect(f.hash('c')).toEqual(c);
    vi.restoreAllMocks();
    stubRender(() => {
      cancelled.abort();
      return 'aborted';
    });
    const retry = await renderPropagation(f.root, { ...start, name: '', scenes: ['c'], signal: cancelled.signal });
    expect(retry.targets[1].versions.map((v) => v.status)).toEqual(['failed', 'cancelled']);
    expect(f.hash('c')).toEqual(c);
    const dead = structuredClone(retry);
    dead.pid = 2147483647;
    latestCandidate(dead.targets[1]).status = 'running';
    expect(latestCandidate(settleInterrupted(dead).targets[1]).status).toBe('cancelled');
  });
});
