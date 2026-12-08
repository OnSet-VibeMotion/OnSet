import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as flow from '../flow';
import * as series from '../series';
import {
  clearSeriesStoryOnUnbind,
  computeContinuity,
  projectBiblePath,
  projectLedgerPath,
  readStoryConfig,
  recordEpisodeRecap,
  resolveStoryBible,
  resolveStoryLedger,
  saveStoryBible,
  seriesLedgerPath,
  storyPromptBrief,
  syncSeriesBibleToProject,
  validateEpisodeEntry,
  writeStoryConfig,
} from './index';

const temps: string[] = [];
function tempDir(prefix = 'onset-story-edge-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

function minimalBible(title = '雾夜灯塔', mode: 'single' | 'series' = 'series') {
  return {
    schema: 1 as const,
    title,
    mode,
    world: { genre: '悬疑', tone: '冷峻' },
    characters: [{ id: 'lin-chuan', name: '林川', role: 'protagonist' as const }],
    locations: [{ id: 'lighthouse', name: '灯塔' }],
    props: [{ id: 'key', name: '铜钥匙', visual_traits: '生锈的旧铜钥匙' }],
  };
}

describe('story edge cases and data integrity regressions', () => {
  it('round-trips YAML-reserved series_id slugs (true / false / null) as strings', () => {
    for (const slug of ['true', 'false', 'null', 'fog-chronicles']) {
      const dir = tempDir();
      writeStoryConfig(dir, {
        schema: 1,
        mode: 'series',
        input_mode: 'source',
        series_id: slug,
        episode: 2,
        recap_opening: true,
        cliffhanger_ending: false,
      });
      const readBack = readStoryConfig(dir);
      expect(readBack).toMatchObject({
        schema: 1,
        mode: 'series',
        input_mode: 'source',
        series_id: slug,
        episode: 2,
        recap_opening: true,
        cliffhanger_ending: false,
      });
    }
  });

  it('preserves explicit empty props_held: [] to clear carried props while omitted inherits previous episode', () => {
    const bible = minimalBible();
    const ep1 = validateEpisodeEntry(
      {
        episode: 1,
        title: '第一集',
        recap: '拿到钥匙',
        character_states: [{ character_id: 'lin-chuan', location_id: 'lighthouse', props_held: ['key'] }],
      },
      bible,
    );
    const ep2 = validateEpisodeEntry(
      {
        episode: 2,
        title: '第二集',
        recap: '未提及道具，应继承钥匙',
        character_states: [{ character_id: 'lin-chuan', status: '调查地下室' }],
      },
      bible,
    );
    const ep3 = validateEpisodeEntry(
      {
        episode: 3,
        title: '第三集',
        recap: '把钥匙交出，显式清空持有道具',
        character_states: [{ character_id: 'lin-chuan', status: '空手离开', props_held: [] }],
      },
      bible,
    );

    expect(ep1.result.ok).toBe(true);
    expect(ep2.result.ok).toBe(true);
    expect(ep3.result.ok).toBe(true);
    expect(ep2.entry?.character_states?.[0]?.props_held).toBeUndefined();
    expect(ep3.entry?.character_states?.[0]?.props_held).toEqual([]);

    const ledger = { schema: 1 as const, episodes: [ep1.entry!, ep2.entry!, ep3.entry!] };
    const beforeEp3 = computeContinuity(ledger, 3);
    expect(beforeEp3.current_character_states['lin-chuan']?.props_held).toEqual(['key']);

    const afterEp3 = computeContinuity(ledger);
    expect(afterEp3.current_character_states['lin-chuan']?.props_held).toEqual([]);
  });

  it('allows reading and repairing a corrupted local Story Bible mirror when shared series Bible is valid', () => {
    const seriesRoot = tempDir('onset-series-');
    const ep1 = tempDir('onset-ep1-');
    const s = series.createSeries(seriesRoot, { id: 'corrupt-mirror', name: '镜像测试' });
    series.bindProject(seriesRoot, s.id, ep1, { episode: 1 });
    saveStoryBible(ep1, minimalBible('共享正本'), { seriesRoot, scope: 'series' });

    // 破坏本地副本 JSON。
    fs.writeFileSync(projectBiblePath(ep1), '{ broken json', 'utf8');

    const resolved = resolveStoryBible(ep1, seriesRoot);
    expect(resolved.source).toBe('series');
    expect(resolved.bible?.title).toBe('共享正本');
    expect(resolved.in_sync).toBe(false);

    // 通过 syncSeriesBibleToProject(..., true) 恢复本地副本。
    const repaired = syncSeriesBibleToProject(seriesRoot, ep1, s.id, true);
    expect(repaired.synced).toBe(true);
    expect(resolveStoryBible(ep1, seriesRoot).in_sync).toBe(true);
  });

  it('falls back to matching local Story Ledger snapshot when shared ledger is missing and preserves history on append', () => {
    const seriesRoot = tempDir('onset-series-');
    const ep1 = tempDir('onset-ep1-');
    const s = series.createSeries(seriesRoot, { id: 'migrated-series', name: '迁移剧场' });
    series.bindProject(seriesRoot, s.id, ep1, { episode: 1 });
    recordEpisodeRecap(
      ep1,
      { episode: 1, title: '第一夜', recap: '历史第 1 集内容', cliffhanger: '神秘敲门声' },
      { seriesRoot },
    );

    // 模拟迁移到新机器：删除共享账本，仅保留项目本地快照。
    fs.rmSync(seriesLedgerPath(seriesRoot, s.id), { force: true });

    const resolved = resolveStoryLedger(ep1, seriesRoot);
    expect(resolved.source).toBe('project');
    expect(resolved.ledger.episodes.map((e) => e.episode)).toEqual([1]);

    // 显式查询另一个专栏时不得误读本专栏的本地快照。
    const other = resolveStoryLedger(ep1, seriesRoot, 'other-series');
    expect(other.source).toBe('empty');
    expect(other.ledger.episodes).toEqual([]);

    // 补录第 2 集时应保留本地快照中的第 1 集，而不是覆写丢失。
    const appended = recordEpisodeRecap(ep1, { episode: 2, title: '第二夜', recap: '紧接第一夜展开' }, { seriesRoot });
    expect(appended.ledger.episodes.map((e) => e.episode)).toEqual([1, 2]);
    expect(JSON.parse(fs.readFileSync(projectLedgerPath(ep1), 'utf8')).episodes).toHaveLength(2);
  });

  it('does not inject Story context into non-Story projects bound to a series that has a shared Story Bible', () => {
    const seriesRoot = tempDir('onset-series-');
    const storyEp = tempDir('onset-story-ep-');
    const speechProj = tempDir('onset-speech-proj-');

    const s = series.createSeries(seriesRoot, { id: 'mixed-series', name: '混合专栏' });
    series.bindProject(seriesRoot, s.id, storyEp, { episode: 1 });
    saveStoryBible(storyEp, minimalBible('共享故事设定'), { seriesRoot, scope: 'series' });

    // speech 项目无 story.yaml，仅绑定了同一专栏。
    flow.recordFlow(speechProj, { id: 'speech', canvas: 'landscape-16x9' });
    series.bindProject(seriesRoot, s.id, speechProj, { episode: 2 });

    const brief = storyPromptBrief(seriesRoot, speechProj);
    expect(brief.active).toBe(false);
    expect(brief.text).toBe('');
  });

  it('clears series ownership in story.yaml on unbind while keeping local Story Bible intact', () => {
    const seriesRoot = tempDir('onset-series-');
    const ep1 = tempDir('onset-ep1-');
    const s = series.createSeries(seriesRoot, { id: 'unbind-test', name: '解绑测试' });
    series.bindProject(seriesRoot, s.id, ep1, { episode: 3 });
    writeStoryConfig(ep1, {
      schema: 1,
      mode: 'series',
      input_mode: 'idea',
      series_id: s.id,
      episode: 3,
      recap_opening: true,
      cliffhanger_ending: true,
    });
    saveStoryBible(ep1, minimalBible('解绑前设定'), { seriesRoot, scope: 'auto' });

    series.unbindProject(ep1);
    const cleared = clearSeriesStoryOnUnbind(ep1);
    expect(cleared.updated_config).toBe(true);
    const cfg = readStoryConfig(ep1);
    expect(cfg?.mode).toBe('single');
    expect(cfg?.series_id).toBeUndefined();
    expect(cfg?.episode).toBeUndefined();
    expect(fs.existsSync(projectBiblePath(ep1))).toBe(true);
  });

  it('serializes concurrent cross-process recordEpisodeRecap writes with a series-level lock', async () => {
    const seriesRoot = tempDir('onset-series-lock-');
    const ep1 = tempDir('onset-lock-ep1-');
    const ep2 = tempDir('onset-lock-ep2-');
    const s = series.createSeries(seriesRoot, { id: 'concurrent-series', name: '并发账本测试' });
    series.bindProject(seriesRoot, s.id, ep1, { episode: 1 });
    series.bindProject(seriesRoot, s.id, ep2, { episode: 2 });

    // 预先放一把短命锁，模拟另一进程持有锁并在 120ms 后释放，验证本进程等待而非丢失更新。
    const lockFile = path.join(series.seriesDir(seriesRoot, s.id), '.story-ledger.lock');
    fs.writeFileSync(lockFile, 'external-holder\n', 'utf8');
    const releaser = spawn(
      process.execPath,
      [
        '-e',
        `const fs = require('node:fs');
         setTimeout(() => {
           fs.writeFileSync(${JSON.stringify(seriesLedgerPath(seriesRoot, s.id))}, JSON.stringify({
             schema: 1,
             series_id: 'concurrent-series',
             episodes: [{ episode: 1, title: '进程A第一集', recap: '由并发进程A写入', recorded_at: new Date().toISOString() }]
           }, null, 2) + '\\n');
           fs.rmSync(${JSON.stringify(lockFile)}, { force: true });
         }, 120);`,
      ],
      { stdio: 'ignore' },
    );
    try {
      // 主进程在锁释放前发起写入 EP2：必须在锁内重新读取进程 A 刚写下的 EP1，最终同时保留 EP1 与 EP2。
      const res = recordEpisodeRecap(
        ep2,
        { episode: 2, title: '进程B第二集', recap: '由并发进程B在锁后写入' },
        { seriesRoot },
      );
      expect(res.ledger.episodes.map((e) => e.episode)).toEqual([1, 2]);
      expect(res.ledger.episodes[0]?.title).toBe('进程A第一集');
      expect(res.ledger.episodes[1]?.title).toBe('进程B第二集');
    } finally {
      await new Promise<void>((resolve) => {
        if (releaser.exitCode !== null) return resolve();
        releaser.once('close', () => resolve());
      });
    }
  });
});
