import '../../studio/testsupport';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as flow from '../../flow';
import * as project from '../../project';
import * as projectinit from '../../projectinit';
import * as series from '../../series';
import * as story from '../../story';
import { computeStations, gateFilesFor, recordGate } from '../../studio/progress';
import { discoverScenes } from '../../studio/scenes';
import { StoryFlow } from './index';

const temps: string[] = [];
function tempDir(prefix = 'onset-story-plugin-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('story builtin plugin', () => {
  it('registers flow, presets, cast compatibility, and exclusions', () => {
    expect(projectinit.deliveryFlows().some((f) => f.id === StoryFlow)).toBe(true);
    const presets = projectinit.presets();
    expect(presets.find((p) => p.id === 'story')).toMatchObject({ delivery: 'story', narration: 'solo' });
    expect(presets.find((p) => p.id === 'story-cast')).toMatchObject({ delivery: 'story', narration: 'cast' });

    // story 兼容多角色对话（cast），但与 beat / song 互斥。
    const storyCastDir = tempDir();
    projectinit.create({ target: storyCastDir, canvas: 'landscape-16x9', delivery: 'story', narration: 'cast' });
    expect(fs.existsSync(path.join(storyCastDir, story.StoryConfigFile))).toBe(true);
    expect(fs.existsSync(path.join(storyCastDir, 'cast.yaml'))).toBe(true);

    const beatDir = tempDir();
    projectinit.create({ target: beatDir, canvas: 'vertical-9x16', delivery: 'beat', narration: 'solo' });
    expect(() =>
      projectinit.validate({ target: beatDir, canvas: 'landscape-16x9', delivery: 'story', narration: 'solo' }),
    ).toThrow(/不能与卡点或歌曲讲解同时启用/);
  });

  it('tracks bible & gate-bible progress and injects series continuity into runPrompt', () => {
    const savedSeriesEnv = process.env[series.DirEnv];
    const seriesRoot = tempDir('onset-story-series-');
    process.env[series.DirEnv] = seriesRoot;
    try {
      const ep1 = tempDir('onset-story-ep1-');
      const ep2 = tempDir('onset-story-ep2-');
      projectinit.create({ target: ep1, canvas: 'landscape-16x9', delivery: 'story', narration: 'solo' });
      projectinit.create({ target: ep2, canvas: 'landscape-16x9', delivery: 'story', narration: 'cast' });

      // 刚建好时 gate-bible 已注册在路线与 gateFilesFor 中（同时绑定 Bible 与 Outline），且 bible 站尚未完成。
      expect(gateFilesFor(ep1)['gate-bible']).toEqual([story.StoryBibleFile, story.StoryOutlineFile]);
      const before = computeStations(ep1, discoverScenes(ep1));
      expect(before.stations.find((s) => s.id === 'bible')?.status).toBe('todo');

      // 建专栏并写入 Story Bible + EP1 账本。
      const col = series.createSeries(seriesRoot, {
        id: 'midnight-theater',
        name: '午夜剧场',
        defaults: { delivery: 'story', canvas: 'landscape-16x9' },
      });
      const b1 = series.bindProject(seriesRoot, col.id, ep1, { episode: 1 });
      story.syncSeriesStoryOnBind(seriesRoot, ep1, b1);
      const savedBible = story.saveStoryBible(
        ep1,
        {
          schema: 1,
          title: '午夜剧场',
          mode: 'series',
          world: { genre: '悬疑', tone: '冷峻', visual_style: 'noir-comic-2d/rainy-alley' },
          characters: [{ id: 'detective', name: '陈墨', role: 'protagonist', costume: '灰呢大衣', voice: '沉稳男声' }],
          locations: [{ id: 'alley', name: '雨夜旧巷', ambience: '雨声与远处电车鸣笛' }],
          props: [{ id: 'matchbox', name: '银火柴盒', visual_traits: '刻着乌鸦徽记的旧银盒' }],
        },
        { seriesRoot, scope: 'auto' },
      );

      // 仅有 Story Bible、尚无 outline.json 时，bible 站未齐备且 gate-bible 拒绝确认。
      expect(computeStations(ep1, discoverScenes(ep1)).stations.find((s) => s.id === 'bible')?.status).toBe('todo');
      expect(() => recordGate(ep1, 'gate-bible', new Date(), '设定集确认通过')).toThrow(/尚未齐备/);

      // 补写 outline.json 后 bible 站完成、gate-bible 可确认。
      story.saveStoryOutline(
        ep1,
        {
          schema: 1,
          title: '雨巷证人',
          episode: 1,
          input_mode: 'idea',
          logline: '雨夜旧巷的银火柴盒引出废弃钟表厂之谜',
          beats: [{ id: 'beat-01', act: 'hook', title: '雨巷拾盒', summary: '陈墨在雨巷捡到刻有乌鸦徽记的银火柴盒' }],
        },
        savedBible.bible,
      );
      const afterBible = computeStations(ep1, discoverScenes(ep1));
      expect(afterBible.stations.find((s) => s.id === 'bible')?.status).toBe('done');
      expect(afterBible.stations.find((s) => s.id === 'bible')?.detail).toContain('午夜剧场');
      recordGate(ep1, 'gate-bible', new Date(), '设定集和大纲确认通过');
      expect(computeStations(ep1, discoverScenes(ep1)).stations.find((s) => s.id === 'gate-bible')?.status).toBe(
        'confirmed',
      );
      // 未修改文件时继续保持 confirmed。
      expect(computeStations(ep1, discoverScenes(ep1)).stations.find((s) => s.id === 'gate-bible')?.status).toBe(
        'confirmed',
      );
      // 确认后仅修改 outline.json，gate-bible 必须失效并重新等待确认。
      story.saveStoryOutline(
        ep1,
        {
          schema: 1,
          title: '雨巷证人（改结局）',
          episode: 1,
          input_mode: 'idea',
          logline: '火柴盒里的半张车票直指海港渡口',
          beats: [{ id: 'beat-01', act: 'turn', title: '渡口反转', summary: '幕后黑手竟是旧搭档' }],
        },
        savedBible.bible,
      );
      expect(computeStations(ep1, discoverScenes(ep1)).stations.find((s) => s.id === 'gate-bible')?.status).not.toBe(
        'confirmed',
      );

      story.recordEpisodeRecap(
        ep1,
        {
          episode: 1,
          title: '雨巷证人',
          recap: '陈墨在雨巷捡到刻有乌鸦徽记的银火柴盒。',
          foreshadowing_planted: [{ id: 'crow-emblem', summary: '乌鸦徽记指向废弃钟表厂' }],
          cliffhanger: '火柴盒夹层里掉出半张车票。',
        },
        { seriesRoot, bible: savedBible.bible },
      );

      // EP2 绑定后 runPrompt 自动包含去 PPT 化剧场提示词 + Story Bible + EP1 前情与未回收伏笔。
      const b2 = series.bindProject(seriesRoot, col.id, ep2, { episode: 2 });
      story.syncSeriesStoryOnBind(seriesRoot, ep2, b2);
      const ep2Prompt = project.runPrompt(ep2, '').prompt.toString('utf8');
      expect(ep2Prompt).toContain('严格去 PPT 化');
      expect(ep2Prompt).toContain('noir-comic-2d/rainy-alley');
      expect(ep2Prompt).toContain('第 1 集《雨巷证人》');
      expect(ep2Prompt).toContain('crow-emblem');
      expect(ep2Prompt).toContain('火柴盒夹层里掉出半张车票');
      expect(flow.detectFlow(ep2, flow.stationExtras())).toBe('story');
    } finally {
      if (savedSeriesEnv === undefined) delete process.env[series.DirEnv];
      else process.env[series.DirEnv] = savedSeriesEnv;
    }
  });
});
