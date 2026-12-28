import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { PipeCDPTransport } from '../sceneqa';
import {
  extractStageExitState,
  finalizeStageExitState,
  loadStageContract,
  loadStageExitState,
  loadStagePlan,
  MaxStageBytes,
  parseStageContract,
  parseStagePlan,
  promoteStage,
  StageContractFile,
  StageExitStateFile,
  StagePlanFile,
  StageReadmeFile,
  stageDir,
  stageWaitingForScene,
  topologicalStageShots,
  writeStageExitState,
} from './index';

const temps: string[] = [];
function tempDir(prefix = 'onset-stage-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function sampleContract(id = 'lab', extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    id,
    engine: 'threejs',
    entry: 'stage.mjs',
    world_seed: 42,
    actors: [{ id: 'cube', kind: 'mesh', initial_position: [0, 1, 0], visible: true }],
    cameras: [
      { id: 'wide', position: [0, 4, 12], target: [0, 1, 0], fov: 45 },
      { id: 'closeup', position: [2, 2, 5], target: [0, 1, 0], fov: 35 },
    ],
    lighting: { preset: 'studio', background: '#101622', ambient: { color: '#ffffff', intensity: 0.6 } },
    shared_runtimes: ['three', 'onset-fx'],
    ...extra,
  };
}

function writeExportedStage(sceneDir: string, id = 'lab', code = 'export function createStage() {}\n'): string {
  const dir = path.join(sceneDir, 'export', `stage-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, StageContractFile), JSON.stringify(sampleContract(id), null, 2));
  fs.writeFileSync(path.join(dir, StageReadmeFile), `# Stage ${id}\n`);
  fs.writeFileSync(path.join(dir, 'stage.mjs'), code);
  return dir;
}

describe('stage contract & DAG plan', () => {
  it('parses valid stage.json and rejects unknown fields, bad entry, or duplicate cameras', () => {
    const parsed = parseStageContract(sampleContract('lab'), 'lab');
    expect(parsed.id).toBe('lab');
    expect(parsed.cameras.map((c) => c.id)).toEqual(['wide', 'closeup']);

    expect(() => parseStageContract(sampleContract('lab', { extra_key: 1 }))).toThrow('未知字段');
    expect(() => parseStageContract(sampleContract('lab', { schema: 2 }))).toThrow('schema 必须为 1');
    expect(() => parseStageContract(sampleContract('lab', { entry: '../escape.mjs' }))).toThrow('相对路径');
    expect(() =>
      parseStageContract(
        sampleContract('lab', {
          cameras: [
            { id: 'dup', position: [0, 0, 5], target: [0, 0, 0] },
            { id: 'dup', position: [1, 0, 5], target: [0, 0, 0] },
          ],
        }),
      ),
    ).toThrow('重复');
  });

  it('parses optional spatial/temporal extensions and rejects invalid compose/readings/camera_zone', () => {
    const parsed = parseStageContract(
      sampleContract('lab', {
        must_see: [
          'cube',
          {
            id: 'dial',
            mode: 'glass',
            min_share: 0.01,
            box: [
              [-1, 0, -1],
              [1, 1, 1],
            ],
            frames: [0, 30],
          },
        ],
        camera_zone: { min: [-2, 1, 4], max: [2, 3, 8], tolerance_m: 0.3 },
        readings: [{ run: 'timer', from: 0, to: 10, order: 'up', unit: 's', slack: 0.1, shows: '00:10' }],
        compose: {
          relations: [
            { id: 'r1', a: 'cup', b: 'table', kind: 'touch', gap_mm: 2, depth_mm: 1, move_by: [['cup'], ['table']] },
            { id: 'r2', a: 'drawer', b: 'desk', kind: 'slide', slide_mm: 120, window: [0, 60] },
            { id: 'r3', a: 'lamp', b: 'wall', kind: 'clear', gap_mm: 50, move_by: ['lamp'] },
          ],
          fatal: ['new_crossing'],
        },
      }),
      'lab',
    );
    expect(parsed.must_see).toHaveLength(2);
    expect(parsed.camera_zone).toEqual({ min: [-2, 1, 4], max: [2, 3, 8], tolerance_m: 0.3 });
    expect(parsed.readings?.[0]?.order).toBe('up');
    expect(parsed.compose?.relations).toHaveLength(3);

    const tupleZone = parseStageContract(
      sampleContract('lab', {
        camera_zone: [
          [-1, 0, 3],
          [1, 2, 5],
        ],
        compose: [{ id: 'c1', a: 'box', b: 'floor', kind: 'clear', gap_mm: 5 }],
      }),
    );
    expect(tupleZone.camera_zone).toEqual([
      [-1, 0, 3],
      [1, 2, 5],
    ]);
    expect(tupleZone.compose?.relations[0]?.id).toBe('c1');

    expect(() =>
      parseStageContract(sampleContract('lab', { compose: [{ id: 'bad', a: 'x', b: 'y', kind: 'glue' }] })),
    ).toThrow('clear / touch / slide');
    expect(() =>
      parseStageContract(
        sampleContract('lab', { compose: [{ id: 'bad', a: 'x', b: 'y', kind: 'clear', gap_mm: -1 }] }),
      ),
    ).toThrow('非负');
    expect(() =>
      parseStageContract(sampleContract('lab', { compose: [{ id: 'bad', a: 'x', b: 'x', kind: 'touch' }] })),
    ).toThrow('不能相同');
    expect(() =>
      parseStageContract(
        sampleContract('lab', {
          compose: [
            { id: 'dup', a: 'x', b: 'y', kind: 'touch' },
            { id: 'dup', a: 'a', b: 'b', kind: 'clear' },
          ],
        }),
      ),
    ).toThrow('重复');
    expect(() =>
      parseStageContract(sampleContract('lab', { readings: [{ run: 'clk', from: 1, order: 'sideways' }] })),
    ).toThrow('up / down / any');
    expect(() => parseStageContract(sampleContract('lab', { camera_zone: [[0, 0, 0]] }))).toThrow('[min, max]');
  });

  it('validates stage-plan DAG order and rejects cycles, cross-stage handoffs, and self references', () => {
    const known = new Set(['scene-001', 'scene-002', 'scene-003']);
    const plan = parseStagePlan(
      [
        {
          id: 'lab',
          source_scene: 'scene-001',
          shots: [
            { scene_id: 'scene-003', role: 'shot', camera: 'orbit', enter_state_from: 'scene-002' },
            { scene_id: 'scene-001', role: 'master', camera: 'wide' },
            { scene_id: 'scene-002', role: 'shot', camera: 'closeup', enter_state_from: 'scene-001' },
          ],
        },
      ],
      known,
    );
    expect(topologicalStageShots(plan[0]!).map((s) => s.scene_id)).toEqual(['scene-001', 'scene-002', 'scene-003']);

    // 环路检测：scene-002 <-> scene-003
    expect(() =>
      parseStagePlan(
        [
          {
            id: 'lab',
            source_scene: 'scene-001',
            shots: [
              { scene_id: 'scene-001', role: 'master', camera: 'wide' },
              { scene_id: 'scene-002', role: 'shot', camera: 'closeup', enter_state_from: 'scene-003' },
              { scene_id: 'scene-003', role: 'shot', camera: 'orbit', enter_state_from: 'scene-002' },
            ],
          },
        ],
        known,
      ),
    ).toThrow('循环依赖');

    // 自引用
    expect(() =>
      parseStagePlan(
        [
          {
            id: 'lab',
            source_scene: 'scene-001',
            shots: [
              { scene_id: 'scene-001', role: 'master', camera: 'wide' },
              { scene_id: 'scene-002', role: 'shot', camera: 'closeup', enter_state_from: 'scene-002' },
            ],
          },
        ],
        known,
      ),
    ).toThrow('不能引用自身');
  });
});

describe('promoteStage atomic upgrade & security guards', () => {
  it('promotes stage atomically, detects unchanged/replace, rejects symlinks and >10MB trees', () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'onset.conf'), 'RENDERER=codex\n');
    const s1 = path.join(root, 'scenes', 'scene-001');
    const s2 = path.join(root, 'scenes', 'scene-002');
    fs.mkdirSync(s1, { recursive: true });
    fs.mkdirSync(s2, { recursive: true });
    fs.mkdirSync(path.join(root, 'production'), { recursive: true });
    fs.writeFileSync(
      path.join(root, StagePlanFile),
      JSON.stringify({
        schema: 1,
        stages: [
          {
            id: 'lab',
            source_scene: 'scene-001',
            shots: [
              { scene_id: 'scene-001', role: 'master', camera: 'wide' },
              { scene_id: 'scene-002', role: 'shot', camera: 'closeup', enter_state_from: 'scene-001' },
            ],
          },
        ],
      }),
    );
    expect(loadStagePlan(root)).toHaveLength(1);
    writeExportedStage(s1, 'lab');
    fs.writeFileSync(
      path.join(s1, 'index.html'),
      '<html><body><script type="module">import { createStage } from "./export/stage-lab/stage.mjs";</script></body></html>',
    );

    // 非指定主镜头不得登记
    writeExportedStage(s2, 'lab');
    expect(() => promoteStage(root, s2, 'lab')).toThrow('只能由计划指定的主镜头 scene-001 登记');

    // 等待状态在 promote 之前命中
    expect(
      stageWaitingForScene(
        'scene-002',
        { stage_id: 'lab', role: 'shot', camera: 'closeup', enter_state_from: 'scene-001' },
        root,
      ),
    ).toEqual({
      scene_id: 'scene-002',
      stage_id: 'lab',
      source_scene: 'scene-001',
      waiting_for_stage: true,
      waiting_for_state_from: 'scene-001',
    });

    // 首次登记
    const first = promoteStage(root, s1, 'lab');
    expect(first.replaced).toBe(false);
    expect(first.unchanged).toBe(false);
    expect(loadStageContract(stageDir(root, 'lab'), 'lab').entry).toBe('stage.mjs');

    // 幂等重复登记
    const same = promoteStage(root, s1, 'lab');
    expect(same.unchanged).toBe(true);
    expect(same.sha256).toBe(first.sha256);

    // 内容变化不传 replace 报错，传 replace 成功替换
    fs.writeFileSync(
      path.join(s1, 'export', 'stage-lab', 'stage.mjs'),
      'export function createStage() { return 2; }\n',
    );
    expect(() => promoteStage(root, s1, 'lab', '', false)).toThrow('"replace": true');
    const replaced = promoteStage(root, s1, 'lab', '', true);
    expect(replaced.replaced).toBe(true);
    expect(replaced.sha256).not.toBe(first.sha256);

    // 拒收符号链接
    if (process.platform !== 'win32') {
      const outside = path.join(tempDir(), 'leak.txt');
      fs.writeFileSync(outside, 'secret');
      fs.symlinkSync(outside, path.join(s1, 'export', 'stage-lab', 'link.txt'));
      expect(() => promoteStage(root, s1, 'lab', '', true)).toThrow('符号链接');
      fs.unlinkSync(path.join(s1, 'export', 'stage-lab', 'link.txt'));
    }

    // 超过 10MB 上限拒收
    fs.writeFileSync(path.join(s1, 'export', 'stage-lab', 'huge.bin'), Buffer.alloc(MaxStageBytes + 1));
    expect(() => promoteStage(root, s1, 'lab', '', true)).toThrow('体积超限');
  });
});

describe('stage state handoff determinism & CDP extraction', () => {
  it('validates finite bounds, rejects NaN, and produces identical SHA-256 across repeated extractions', async () => {
    const rawGood = {
      camera: {
        id: 'wide',
        position: [0, 4, 12],
        target: [0, 1, 0],
        up: [0, 1, 0],
        quaternion: [0, 0, 0, 1],
        fov: 45,
      },
      actors: {
        cube: { id: 'cube', position: [0, 1.5, 0], rotation: [0, 1.2, 0], visible: true },
      },
      lighting: { preset: 'studio', ambient_intensity: 0.6, key_intensity: 1.2 },
    };

    const s1 = finalizeStageExitState(rawGood, {
      frame: 59,
      atSeconds: 59 / 30,
      stageId: 'lab',
      sceneId: 'scene-001',
      elapsedMs: 12,
    });
    const s2 = finalizeStageExitState(rawGood, {
      frame: 59,
      atSeconds: 59 / 30,
      stageId: 'lab',
      sceneId: 'scene-001',
      elapsedMs: 99,
    });
    expect(s1.sha256).toBe(s2.sha256);

    expect(() =>
      finalizeStageExitState(
        { ...rawGood, camera: { ...rawGood.camera, position: [0, Number.NaN, 12] } },
        { frame: 59, atSeconds: 1.9667, elapsedMs: 5 },
      ),
    ).toThrow('NaN');

    const sceneDir = tempDir();
    fs.writeFileSync(path.join(sceneDir, 'index.html'), '<html><body>ok</body></html>');
    const outFile = path.join(sceneDir, StageExitStateFile);

    const makeConnector = () => async () => {
      const toFake = new PassThrough();
      const fromFake = new PassThrough();
      let buf = '';
      toFake.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        for (let end = buf.indexOf('\0'); end !== -1; end = buf.indexOf('\0')) {
          const msg = JSON.parse(buf.slice(0, end)) as { id: number; method: string; params?: { expression?: string } };
          buf = buf.slice(end + 1);
          const send = (payload: Record<string, unknown>) => fromFake.write(JSON.stringify(payload) + '\0');
          if (msg.method === 'Target.createTarget') send({ id: msg.id, result: { targetId: 't1' } });
          else if (msg.method === 'Target.attachToTarget') send({ id: msg.id, result: { sessionId: 's1' } });
          else if (msg.method === 'Page.navigate') {
            send({ id: msg.id, result: { frameId: 'f1' } });
            setImmediate(() => send({ method: 'Page.loadEventFired', sessionId: 's1', params: {} }));
          } else if (msg.method === 'Runtime.evaluate') {
            const expr = String(msg.params?.expression ?? '');
            if (expr.includes('buildReady')) send({ id: msg.id, result: { result: { value: { ok: true } } } });
            else send({ id: msg.id, result: { result: { value: { __ok: true, state: rawGood } } } });
          } else {
            send({ id: msg.id, result: {} });
          }
        }
      });
      return new PipeCDPTransport(toFake, fromFake, async () => {
        toFake.end();
        fromFake.end();
      });
    };

    const first = await extractStageExitState({
      sceneDir,
      frame: 59,
      fps: 30,
      stageId: 'lab',
      sceneId: 'scene-001',
      outputPath: outFile,
      connect: makeConnector(),
    });
    const second = await extractStageExitState({
      sceneDir,
      frame: 59,
      fps: 30,
      stageId: 'lab',
      sceneId: 'scene-001',
      connect: makeConnector(),
    });
    expect(first.sha256).toBe(second.sha256);
    expect(loadStageExitState(outFile).sha256).toBe(first.sha256);

    // 篡改后校验和核对必须失败
    const tampered = { ...first, frame: 60 };
    writeStageExitState(tampered, outFile);
    expect(() => loadStageExitState(outFile)).toThrow('校验和不匹配');

    // 缺失/清空/非字符串 sha256 必须拒收
    const rawNoSha = JSON.parse(fs.readFileSync(outFile, 'utf8')) as Record<string, unknown>;
    delete rawNoSha.sha256;
    fs.writeFileSync(outFile, JSON.stringify(rawNoSha));
    expect(() => loadStageExitState(outFile)).toThrow('sha256');
    fs.writeFileSync(outFile, JSON.stringify({ ...rawNoSha, sha256: 123 }));
    expect(() => loadStageExitState(outFile)).toThrow('sha256');

    // stage_id / scene_id / stage_sha256 绑定核对
    const bound = finalizeStageExitState(rawGood, {
      frame: 59,
      atSeconds: 59 / 30,
      stageId: 'lab',
      stageSha256: 'abc123',
      sceneId: 'scene-001',
      elapsedMs: 10,
    });
    writeStageExitState(bound, outFile);
    expect(loadStageExitState(outFile, { stageId: 'lab', sceneId: 'scene-001', stageSha256: 'abc123' }).sha256).toBe(
      bound.sha256,
    );
    expect(() => loadStageExitState(outFile, { stageId: 'other' })).toThrow('stage_id');
    expect(() => loadStageExitState(outFile, { sceneId: 'scene-999' })).toThrow('scene_id');
    expect(() => loadStageExitState(outFile, { stageSha256: 'new-ver' })).toThrow('舞台版本已过期');

    // 就绪检查 timedOut 时拒绝抽取且不写出交接文件
    const timedOutFile = path.join(sceneDir, 'should-not-exist.json');
    await expect(
      extractStageExitState({
        sceneDir,
        frame: 59,
        fps: 30,
        outputPath: timedOutFile,
        connect: async () => {
          const toFake = new PassThrough();
          const fromFake = new PassThrough();
          let buf = '';
          toFake.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf8');
            for (let end = buf.indexOf('\0'); end !== -1; end = buf.indexOf('\0')) {
              const msg = JSON.parse(buf.slice(0, end)) as {
                id: number;
                method: string;
                params?: { expression?: string };
              };
              buf = buf.slice(end + 1);
              const send = (payload: Record<string, unknown>) => fromFake.write(JSON.stringify(payload) + '\0');
              if (msg.method === 'Target.createTarget') send({ id: msg.id, result: { targetId: 't1' } });
              else if (msg.method === 'Target.attachToTarget') send({ id: msg.id, result: { sessionId: 's1' } });
              else if (msg.method === 'Page.navigate') {
                send({ id: msg.id, result: { frameId: 'f1' } });
                setImmediate(() => send({ method: 'Page.loadEventFired', sessionId: 's1', params: {} }));
              } else if (msg.method === 'Runtime.evaluate') {
                send({
                  id: msg.id,
                  result: { result: { value: { ok: false, timedOut: true, reason: 'buildReady timeout' } } },
                });
              } else {
                send({ id: msg.id, result: {} });
              }
            }
          });
          return new PipeCDPTransport(toFake, fromFake, async () => {
            toFake.end();
            fromFake.end();
          });
        },
      }),
    ).rejects.toThrow('buildReady timeout');
    expect(fs.existsSync(timedOutFile)).toBe(false);

    // 预取消信号在启动前即中止
    const preAborted = new AbortController();
    preAborted.abort(new Error('already cancelled'));
    await expect(extractStageExitState({ sceneDir, frame: 0, signal: preAborted.signal })).rejects.toThrow(
      'already cancelled',
    );

    // loadStageContract 拒绝符号链接父目录与符号链接嵌套入口目录
    if (process.platform !== 'win32') {
      const realStage = tempDir('onset-stage-real-');
      fs.mkdirSync(path.join(realStage, 'sub'), { recursive: true });
      fs.writeFileSync(path.join(realStage, 'sub', 'entry.mjs'), 'export function createStage() {}\n');
      fs.writeFileSync(
        path.join(realStage, StageContractFile),
        JSON.stringify(sampleContract('lab', { entry: 'sub/entry.mjs' })),
      );
      expect(loadStageContract(realStage, 'lab').entry).toBe('sub/entry.mjs');

      const linkStage = path.join(tempDir('onset-stage-link-'), 'linked');
      fs.symlinkSync(realStage, linkStage);
      expect(() => loadStageContract(linkStage, 'lab')).toThrow('符号链接');

      const escapedSub = tempDir('onset-stage-esc-');
      fs.writeFileSync(path.join(escapedSub, 'entry.mjs'), 'export function createStage() {}\n');
      const sneakyStage = tempDir('onset-stage-sneak-');
      fs.symlinkSync(escapedSub, path.join(sneakyStage, 'sub'));
      fs.writeFileSync(
        path.join(sneakyStage, StageContractFile),
        JSON.stringify(sampleContract('lab', { entry: 'sub/entry.mjs' })),
      );
      expect(() => loadStageContract(sneakyStage, 'lab')).toThrow('符号链接');
    }
  });
});
