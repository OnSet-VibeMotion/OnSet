import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as series from '../series';
import {
  computeContinuity,
  mergeStoryBible,
  parseStoryConfig,
  projectBiblePath,
  readStoryConfig,
  readStoryOutline,
  recordEpisodeRecap,
  resolveStoryBible,
  resolveStoryLedger,
  StoryBibleFile,
  StoryOutlineMdFile,
  saveStoryBible,
  saveStoryOutline,
  seriesBiblePath,
  storyPromptBrief,
  syncSeriesStoryOnBind,
  validateStoryBible,
  validateStoryLedger,
  validateStoryOutline,
  writeStoryConfig,
} from './index';

const temps: string[] = [];
function tempDir(prefix = 'onset-story-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

function sampleBible(mode: 'single' | 'series' = 'single') {
  return {
    schema: 1,
    title: '雾夜灯塔',
    mode,
    premise: '每逢大雾，灯塔顶层的铜钟会倒转三分钟。',
    world: {
      era: '架空近现代海港',
      genre: '悬疑奇幻',
      tone: '克制冷峻',
      // 开放式风格字段：任意未硬编码的未来或外部风格插件 ID 均可直接通过。
      visual_style: 'voxel-theater-3d/lighthouse-night',
      default_canvas: 'landscape-16x9',
      color_mood: {
        palette: ['#0B1320', '#E8E3D5', '#F0A830'],
        lighting: '冷蓝月光与暖黄灯塔探照灯对撞',
        atmosphere: '海雾弥漫、细雨反光',
      },
      rules: ['只有触碰铜怀表的人能记住倒转的三分钟'],
    },
    characters: [
      {
        id: 'lin-chuan',
        name: '林川',
        role: 'protagonist',
        appearance: '清瘦、眼角有一道旧疤',
        costume: '深蓝防风油布雨衣配铜扣',
        signature_colors: ['#1E3A5F', '#D9A441'],
        expressions: ['calm', 'alert', 'shocked'],
        voxel_skin: { head: 'short-dark-hair', torso: 'navy-raincoat', accessories: ['brass-lantern'] },
        voice: '沉稳男声',
        cast_id: 'lin-chuan',
      },
      {
        id: 'narrator',
        name: '旁白',
        role: 'narrator',
        voice: '低沉剧场旁白',
      },
    ],
    locations: [
      {
        id: 'lighthouse-top',
        name: '灯塔顶层机房',
        description: '圆形砖石塔顶，中央是旋转菲涅尔透镜',
        time_of_day: '深夜',
        weather: '浓雾细雨',
        lighting_temp: '冷月光 6500K + 透镜暖金 2900K',
        ambience: '海浪拍岸、雨点打窗、齿轮低鸣',
        stage_id: 'lighthouse-top',
      },
    ],
    props: [
      {
        id: 'pocket-watch',
        name: '逆行铜怀表',
        visual_traits: '表面有裂纹的黄铜怀表，秒针呈暗红色且逆时针走动',
        story_role: '触发时间倒流的关键信物',
        owner_character_id: 'lin-chuan',
      },
    ],
  };
}

describe('story config & bible validation', () => {
  it('validates story.yaml and rejects invalid modes or episode numbers', () => {
    const dir = tempDir();
    const saved = writeStoryConfig(dir, {
      schema: 1,
      mode: 'series',
      input_mode: 'idea',
      series_id: 'midnight-tales',
      episode: 2,
      recap_opening: true,
      cliffhanger_ending: true,
    });
    expect(readStoryConfig(dir)).toEqual(saved);
    expect(() => parseStoryConfig({ mode: 'invalid' })).toThrow(/mode 无效/);
    expect(() => parseStoryConfig({ input_mode: 'ppt' })).toThrow(/input_mode 无效/);
    expect(() => parseStoryConfig({ episode: 0 })).toThrow(/正整数/);
    expect(() => parseStoryConfig({ series_id: '../escape' })).toThrow(/series_id 格式无效/);
  });

  it('validates Story Bible strictly while keeping visual_style open and decoupled', () => {
    const ok = validateStoryBible(sampleBible('single'));
    expect(ok.result.ok).toBe(true);
    expect(ok.result.errors).toEqual([]);
    expect(ok.bible?.world.visual_style).toBe('voxel-theater-3d/lighthouse-night');
    expect(ok.bible?.characters[0]?.voxel_skin?.torso).toBe('navy-raincoat');

    // 校验错误：缺标题、重复角色 ID、道具引用未登记角色、非法 slug。
    const bad = validateStoryBible({
      schema: 1,
      title: '   ',
      mode: 'single',
      characters: [
        { id: 'hero', name: '甲', role: 'protagonist' },
        { id: 'hero', name: '乙', role: 'supporting' },
      ],
      locations: [{ id: 'Bad_ID', name: '大厅' }],
      props: [{ id: 'key', name: '钥匙', visual_traits: '铜钥匙', owner_character_id: 'ghost' }],
    });
    expect(bad.result.ok).toBe(false);
    expect(bad.result.errors.some((e) => e.includes('title'))).toBe(true);
    expect(bad.result.errors.some((e) => e.includes('角色 id 重复'))).toBe(true);
    expect(bad.result.errors.some((e) => e.includes('Bad_ID'))).toBe(true);
    expect(bad.result.errors.some((e) => e.includes('未登记的角色：ghost'))).toBe(true);
  });
});

describe('single & series Story Bible inheritance, outline, and Story Ledger continuity', () => {
  it('saves, merges, and validates single-episode Story Bible and Outline', () => {
    const projectDir = tempDir('onset-story-single-');
    const saved = saveStoryBible(projectDir, sampleBible('single'), { seriesRoot: '' });
    expect(saved.scope).toBe('project');
    expect(fs.existsSync(projectBiblePath(projectDir))).toBe(true);

    const merged = mergeStoryBible(saved.bible, {
      world: { tone: '温暖治愈' },
      characters: [{ id: 'cat', name: '招财', role: 'cameo', appearance: '短毛猫' }],
    });
    const updated = saveStoryBible(projectDir, merged, { seriesRoot: '' });
    expect(updated.bible.world.tone).toBe('温暖治愈');
    expect(updated.bible.world.genre).toBe('悬疑奇幻');
    expect(updated.bible.characters.map((c) => c.id)).toEqual(['lin-chuan', 'narrator', 'cat']);

    const outlineSaved = saveStoryOutline(
      projectDir,
      {
        schema: 1,
        title: '雾夜灯塔',
        input_mode: 'idea',
        logline: '守塔人在浓雾中发现铜怀表逆行三分钟。',
        beats: [
          {
            id: 'beat-01',
            act: 'hook',
            title: '逆行的秒针',
            summary: '浓雾淹没码头，铜怀表在掌心突然倒转。',
            location_id: 'lighthouse-top',
            character_ids: ['lin-chuan'],
            prop_ids: ['pocket-watch'],
            emotion: '屏息',
            intensity: 7,
            silence_beat: true,
            camera_plan: '建置全景切慢推特写至怀表表盘',
            audio_notes: '雨声渐弱，放大齿轮停顿与逆行滴答',
            estimated_seconds: 18,
          },
          {
            id: 'beat-02',
            act: 'climax',
            title: '未知来电',
            summary: '未登记场景测试告警。',
            location_id: 'hidden-cellar',
          },
        ],
      },
      updated.bible,
    );
    expect(outlineSaved.validation.ok).toBe(true);
    expect(outlineSaved.validation.warnings.some((w) => w.includes('hidden-cellar'))).toBe(true);
    expect(fs.existsSync(path.join(projectDir, StoryOutlineMdFile))).toBe(true);
    expect(fs.readFileSync(path.join(projectDir, StoryOutlineMdFile), 'utf8')).toContain('含无声留白拍');
    expect(readStoryOutline(projectDir, updated.bible).outline?.beats).toHaveLength(2);
  });

  it('shares Story Bible across series episodes and injects Ledger continuity into Episode N prompts', () => {
    const seriesRoot = tempDir('onset-story-series-root-');
    const ep1 = tempDir('onset-story-ep1-');
    const ep2 = tempDir('onset-story-ep2-');
    const ep3 = tempDir('onset-story-ep3-');

    const s = series.createSeries(seriesRoot, {
      id: 'fog-chronicles',
      name: '雾港奇谭',
      defaults: { delivery: 'story', canvas: 'landscape-16x9' },
    });

    // EP1 绑定并写入专栏共享 Story Bible + 记录 EP1 剧情账本。
    const b1 = series.bindProject(seriesRoot, s.id, ep1, { episode: 1 });
    writeStoryConfig(ep1, {
      schema: 1,
      mode: 'single',
      input_mode: 'idea',
      recap_opening: false,
      cliffhanger_ending: false,
    });
    syncSeriesStoryOnBind(seriesRoot, ep1, b1);
    expect(readStoryConfig(ep1)?.mode).toBe('series');
    expect(readStoryConfig(ep1)?.series_id).toBe('fog-chronicles');

    const savedBible = saveStoryBible(ep1, sampleBible('series'), { seriesRoot, scope: 'auto' });
    expect(savedBible.scope).toBe('series');
    expect(fs.existsSync(seriesBiblePath(seriesRoot, s.id))).toBe(true);
    expect(fs.existsSync(path.join(ep1, StoryBibleFile))).toBe(true);

    recordEpisodeRecap(
      ep1,
      {
        episode: 1,
        title: '雾夜灯塔',
        recap: '林川在灯塔发现逆行怀表，目睹沉船幽影闪现三分钟。',
        character_states: [
          {
            character_id: 'lin-chuan',
            location_id: 'lighthouse-top',
            status: '发现时间异常，右手烫伤',
            props_held: ['pocket-watch'],
          },
        ],
        foreshadowing_planted: [
          { id: 'red-hand', summary: '暗红秒针指向海图上的无名礁', clue: '表盖内侧刻着坐标 31N' },
          { id: 'second-horn', summary: '地下室深处传来第二声雾笛' },
        ],
        cliffhanger: '灯塔底门被从里面反锁，铁梯传来沉重脚步声。',
      },
      { seriesRoot, bible: savedBible.bible },
    );

    // EP2 新建绑定时自动继承专栏 Story Bible 并同步 story.yaml。
    writeStoryConfig(ep2, {
      schema: 1,
      mode: 'single',
      input_mode: 'source',
      recap_opening: true,
      cliffhanger_ending: true,
    });
    const b2 = series.bindProject(seriesRoot, s.id, ep2, { episode: 2 });
    const sync2 = syncSeriesStoryOnBind(seriesRoot, ep2, b2);
    expect(sync2.synced_bible).toBe(true);
    expect(resolveStoryBible(ep2, seriesRoot).source).toBe('series');
    expect(resolveStoryBible(ep2, seriesRoot).in_sync).toBe(true);

    // EP2 提示词自动注入 EP1 前情提要、角色状态、未回收伏笔与上集悬念。
    const briefEp2 = storyPromptBrief(seriesRoot, ep2);
    expect(briefEp2.active).toBe(true);
    expect(briefEp2.text).toContain('第 1 集《雾夜灯塔》');
    expect(briefEp2.text).toContain('右手烫伤');
    expect(briefEp2.text).toContain('red-hand');
    expect(briefEp2.text).toContain('second-horn');
    expect(briefEp2.text).toContain('灯塔底门被从里面反锁');

    // EP2 回收 second-horn，新埋 sea-chart，更新角色位置。
    recordEpisodeRecap(
      ep2,
      {
        episode: 2,
        title: '暗门之下',
        recap: '林川撬开暗门，发现发声的是旧蒸汽管道机关与失踪老灯塔工的日志。',
        character_states: [
          { character_id: 'lin-chuan', status: '拿到航海日志，决定出海', relationships: '与港务长决裂' },
        ],
        foreshadowing_planted: [{ id: 'sea-chart', summary: '日志末页撕掉了一角海图' }],
        foreshadowing_resolved: [{ id: 'second-horn', resolution: '第二声雾笛来自地下旧蒸汽警报机关' }],
        cliffhanger: '码头最后一艘汽艇已经离岸。',
      },
      { seriesRoot, bible: savedBible.bible },
    );

    // EP3 连续性推导：second-horn 已回收不再出现在 open_foreshadowing；red-hand 与 sea-chart 仍未回收。
    const ledger = resolveStoryLedger(ep3, seriesRoot, s.id, savedBible.bible).ledger;
    const contEp3 = computeContinuity(ledger, 3);
    expect(contEp3.prior_episodes.map((e) => e.episode)).toEqual([1, 2]);
    expect(contEp3.open_foreshadowing.map((f) => f.id)).toEqual(['red-hand', 'sea-chart']);
    expect(contEp3.resolved_foreshadowing.map((r) => r.id)).toEqual(['second-horn']);
    expect(contEp3.current_character_states['lin-chuan']).toMatchObject({
      location_id: 'lighthouse-top',
      status: '拿到航海日志，决定出海',
      relationships: '与港务长决裂',
      props_held: ['pocket-watch'],
      updated_in_episode: 2,
    });
    expect(contEp3.previous_cliffhanger?.text).toBe('码头最后一艘汽艇已经离岸。');

    // 非讲故事目录不注入任何内容（保证既有口播/卡点/歌曲流程 0 字节回归）。
    const plainDir = tempDir('onset-plain-');
    expect(storyPromptBrief(seriesRoot, plainDir)).toEqual({ active: false, text: '', digest: '' });
  });

  it('rejects malformed ledger and outline inputs cleanly', () => {
    expect(
      validateStoryLedger({
        schema: 1,
        episodes: [
          { episode: 1, title: 'a', recap: 'b' },
          { episode: 1, title: 'c', recap: 'd' },
        ],
      }).result.ok,
    ).toBe(false);
    expect(validateStoryOutline({ schema: 1, title: 't', logline: 'l', beats: [] }).result.ok).toBe(false);
  });
});
