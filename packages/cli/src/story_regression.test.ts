import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as series from '@onset/engine/series';
import * as story from '@onset/engine/story';
import { afterEach, describe, expect, it } from 'vitest';
import { execute } from './cli';
import { Buffer as OutBuffer } from './testutil';

const temps: string[] = [];
function tempDir(prefix = 'onset-story-reg-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

let savedSeriesEnv: string | undefined;
let savedDataHome: string | undefined;
afterEach(() => {
  if (savedSeriesEnv === undefined) delete process.env[series.DirEnv];
  else process.env[series.DirEnv] = savedSeriesEnv;
  if (savedDataHome === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = savedDataHome;
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await execute(args, out, err);
  return { code, stdout: out.text, stderr: err.text };
}

async function runJson(args: string[]) {
  const res = await runCli(args);
  return { ...res, json: res.stdout.trim() ? JSON.parse(res.stdout) : null };
}

describe('story CLI regressions (retry init, unbind, scope merge, series switch, booleans, exclusions, episodes)', () => {
  it('supports retrying onset init --series after HyperFrames skill install failure while preserving skeleton checks', async () => {
    savedSeriesEnv = process.env[series.DirEnv];
    savedDataHome = process.env.XDG_DATA_HOME;
    const seriesRoot = tempDir('onset-series-');
    const emptyDataHome = tempDir('onset-xdg-empty-');
    process.env[series.DirEnv] = seriesRoot;
    process.env.XDG_DATA_HOME = emptyDataHome;

    series.createSeries(seriesRoot, {
      id: 'retry-tales',
      name: '重试剧场',
      defaults: { delivery: 'story', canvas: 'landscape-16x9' },
    });

    const ep1 = path.join(tempDir(), 'ep01');
    // 1. 首次 init 不带 --skip-hyperframes：骨架与专栏绑定成功，但因空缓存 HyperFrames 技能安装失败。
    const first = await runCli(['init', ep1, '--series', 'retry-tales']);
    expect(first.code).not.toBe(0);
    expect(first.stderr).toContain('HyperFrames');
    expect(series.readBinding(ep1)?.series_id).toBe('retry-tales');
    expect(series.readBinding(ep1)?.episode).toBe(1);

    // 2. 用原参数重跑（此处带 --skip-hyperframes 模拟缓存就绪后的补齐）：story.yaml 字节一致，幂等通过且不重复自增期号。
    const retry = await runJson(['init', ep1, '--series', 'retry-tales', '--skip-hyperframes', '--json']);
    expect(retry.code, retry.stderr).toBe(0);
    expect(retry.json.data.series.episode).toBe(1);
    expect(story.readStoryConfig(ep1)?.series_id).toBe('retry-tales');

    // 3. 修改其他骨架文件后重试仍应触发字节冲突检查。
    fs.appendFileSync(path.join(ep1, 'onset.conf'), '\n# modified\n');
    const conflict = await runCli(['init', ep1, '--series', 'retry-tales', '--skip-hyperframes']);
    expect(conflict.code).not.toBe(0);
    expect(conflict.stderr).toContain('已存在且内容不同');
  });

  it('clears story series ownership on series unbind so default bible set no longer mutates old series', async () => {
    savedSeriesEnv = process.env[series.DirEnv];
    const seriesRoot = tempDir('onset-series-');
    process.env[series.DirEnv] = seriesRoot;

    series.createSeries(seriesRoot, { id: 'series-a', name: '专栏A', defaults: { delivery: 'story' } });
    const proj = path.join(tempDir(), 'ep01');
    expect(
      (
        await runJson([
          'init',
          proj,
          '--delivery',
          'story',
          '--canvas',
          'landscape-16x9',
          '--skip-hyperframes',
          '--json',
        ])
      ).code,
    ).toBe(0);
    expect(
      (await runJson(['series', 'bind', 'series-a', '--project-root', proj, '--episode', '1', '--json'])).code,
    ).toBe(0);

    const bibleV1 = JSON.stringify({
      schema: 1,
      title: '初始设定',
      mode: 'series',
      world: { genre: '悬疑', tone: 'A' },
      characters: [],
      locations: [],
      props: [],
    });
    expect(
      (await runJson(['story', 'bible', 'set', '--project-root', proj, '--bible-json', bibleV1, '--json'])).code,
    ).toBe(0);
    expect(JSON.parse(fs.readFileSync(story.seriesBiblePath(seriesRoot, 'series-a'), 'utf8')).world.tone).toBe('A');

    // 解绑后 story.yaml 应清除 series_id，但保留本地 Story Bible。
    const unbind = await runJson(['series', 'unbind', '--project-root', proj, '--json']);
    expect(unbind.code, unbind.stderr).toBe(0);
    expect(unbind.json.data.story_cleared).toBe(true);
    expect(story.readStoryConfig(proj)?.series_id).toBeUndefined();
    expect(fs.existsSync(story.projectBiblePath(proj))).toBe(true);

    // 解绑后默认保存（scope: auto）只写本地项目，不再改写原专栏 A 的共享 Story Bible。
    const localEdit = await runJson([
      'story',
      'bible',
      'set',
      '--project-root',
      proj,
      '--merge',
      '--bible-json',
      JSON.stringify({ world: { tone: 'LOCAL-ONLY' } }),
      '--json',
    ]);
    expect(localEdit.code, localEdit.stderr).toBe(0);
    expect(localEdit.json.data.scope).toBe('project');
    expect(JSON.parse(fs.readFileSync(story.projectBiblePath(proj), 'utf8')).world.tone).toBe('LOCAL-ONLY');
    expect(JSON.parse(fs.readFileSync(story.seriesBiblePath(seriesRoot, 'series-a'), 'utf8')).world.tone).toBe('A');
  });

  it('preserves prior local edits on consecutive scope=project merge calls', async () => {
    savedSeriesEnv = process.env[series.DirEnv];
    const seriesRoot = tempDir('onset-series-');
    process.env[series.DirEnv] = seriesRoot;

    series.createSeries(seriesRoot, { id: 'merge-s', name: '合并测试', defaults: { delivery: 'story' } });
    const proj = path.join(tempDir(), 'ep01');
    expect(
      (
        await runJson([
          'init',
          proj,
          '--series',
          'merge-s',
          '--canvas',
          'landscape-16x9',
          '--skip-hyperframes',
          '--json',
        ])
      ).code,
    ).toBe(0);

    const baseBible = JSON.stringify({
      schema: 1,
      title: '共享基底',
      mode: 'series',
      world: { genre: '悬疑', tone: 'A' },
      characters: [],
      locations: [],
      props: [],
    });
    expect(
      (await runJson(['story', 'bible', 'set', '--project-root', proj, '--bible-json', baseBible, '--json'])).code,
    ).toBe(0);

    // 第一次 scope=project merge：改 tone 为 B。
    expect(
      (
        await runJson([
          'story',
          'bible',
          'set',
          '--project-root',
          proj,
          '--scope',
          'project',
          '--merge',
          '--bible-json',
          JSON.stringify({ world: { tone: 'B' } }),
          '--json',
        ])
      ).code,
    ).toBe(0);

    // 第二次 scope=project merge：只改 genre 为 科幻，必须保留第一次的 tone: B。
    const second = await runJson([
      'story',
      'bible',
      'set',
      '--project-root',
      proj,
      '--scope',
      'project',
      '--merge',
      '--bible-json',
      JSON.stringify({ world: { genre: '科幻' } }),
      '--json',
    ]);
    expect(second.code, second.stderr).toBe(0);
    expect(second.json.data.bible.world.tone).toBe('B');
    expect(second.json.data.bible.world.genre).toBe('科幻');
    // 共享版本保持未变。
    expect(JSON.parse(fs.readFileSync(story.seriesBiblePath(seriesRoot, 'merge-s'), 'utf8')).world).toMatchObject({
      genre: '悬疑',
      tone: 'A',
    });
  });

  it('handles series switch episode, explicit false booleans, mutually exclusive flows, and non-positive episodes', async () => {
    savedSeriesEnv = process.env[series.DirEnv];
    const seriesRoot = tempDir('onset-series-');
    process.env[series.DirEnv] = seriesRoot;

    series.createSeries(seriesRoot, { id: 'col-a', name: '专栏A', next_episode: 7, defaults: { delivery: 'story' } });
    series.createSeries(seriesRoot, { id: 'col-b', name: '专栏B', next_episode: 2, defaults: { delivery: 'story' } });

    // 1. 互斥流程拒绝（beat / song）且不写 story.yaml。
    const beatProj = path.join(tempDir(), 'beat-proj');
    expect(
      (
        await runJson([
          'init',
          beatProj,
          '--delivery',
          'beat',
          '--canvas',
          'vertical-9x16',
          '--skip-hyperframes',
          '--json',
        ])
      ).code,
    ).toBe(0);
    const beatAttempt = await runCli(['story', 'init', '--project-root', beatProj, '--series-id', 'col-a']);
    expect(beatAttempt.code).not.toBe(0);
    expect(beatAttempt.stderr).toContain('不能与卡点或歌曲讲解同时启用');
    expect(fs.existsSync(path.join(beatProj, story.StoryConfigFile))).toBe(false);
    expect(series.readBinding(beatProj)).toBeNull();

    // 2. 切换专栏 A(EP7) -> B(next_episode=2) 不继承旧期号 7。
    const proj = path.join(tempDir(), 'switch-ep');
    expect(
      (await runJson(['init', proj, '--series', 'col-a', '--canvas', 'landscape-16x9', '--skip-hyperframes', '--json']))
        .code,
    ).toBe(0);
    expect(story.readStoryConfig(proj)?.episode).toBe(7);

    const switched = await runJson(['story', 'init', '--project-root', proj, '--series-id', 'col-b', '--json']);
    expect(switched.code, switched.stderr).toBe(0);
    expect(switched.json.data.config.series_id).toBe('col-b');
    expect(switched.json.data.config.episode).toBe(2);

    // 3. 显式传入 false 可关闭已开启的 recap_opening 与 cliffhanger_ending；省略时保留原值。
    const enableBoth = await runJson([
      'story',
      'init',
      '--project-root',
      proj,
      '--recap-opening',
      '--cliffhanger-ending',
      '--json',
    ]);
    expect(enableBoth.code, enableBoth.stderr).toBe(0);
    expect(enableBoth.json.data.config.recap_opening).toBe(true);
    expect(enableBoth.json.data.config.cliffhanger_ending).toBe(true);

    // 省略布尔参数时应保留已开启的 true 值，不得被默认 false 覆盖。
    const omitBools = await runJson(['story', 'init', '--project-root', proj, '--input-mode', 'idea', '--json']);
    expect(omitBools.code, omitBools.stderr || omitBools.stdout).toBe(0);
    expect(omitBools.json.data.config.recap_opening).toBe(true);
    expect(omitBools.json.data.config.cliffhanger_ending).toBe(true);

    // 显式通过 --recap-opening=false 与 --input-json 文件传入 false，必须关闭对应选项。
    const disableInputFile = path.join(tempDir(), 'disable.json');
    fs.writeFileSync(disableInputFile, JSON.stringify({ cliffhanger_ending: false }), 'utf8');
    const disableBoth = await runJson([
      'story',
      'init',
      '--project-root',
      proj,
      '--recap-opening=false',
      '--input-json',
      disableInputFile,
      '--json',
    ]);
    expect(disableBoth.code, disableBoth.stderr || disableBoth.stdout).toBe(0);
    expect(disableBoth.json.data.config.recap_opening).toBe(false);
    expect(disableBoth.json.data.config.cliffhanger_ending).toBe(false);

    // 4. 显式传入非正 episode（-1 / 0）在 story init 与 story episode record-recap 均报错，不静默回退到第 2 集。
    const badInitEp = await runCli(['story', 'init', '--project-root', proj, '--episode', '-1']);
    expect(badInitEp.code).not.toBe(0);
    expect(badInitEp.stderr).toContain('episode 必须是正整数');

    const badRecapEp = await runCli([
      'story',
      'episode',
      'record-recap',
      '--project-root',
      proj,
      '--episode',
      '-1',
      '--title',
      '错误集数',
      '--recap',
      '不应写入',
    ]);
    expect(badRecapEp.code).not.toBe(0);
    expect(badRecapEp.stderr).toContain('episode 必须是正整数');
    expect(story.resolveStoryLedger(proj, seriesRoot).ledger.episodes).toHaveLength(0);
  });
});
