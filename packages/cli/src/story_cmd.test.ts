import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as series from '@onset/engine/series';
import { afterEach, describe, expect, it } from 'vitest';
import { execute } from './cli';
import { Buffer as OutBuffer, tempDir } from './testutil';
import { describeToolCatalog, searchTools, ToolCallName, ToolSearchName } from './toolsmcp';

const savedSeriesEnv = process.env[series.DirEnv];

afterEach(() => {
  if (savedSeriesEnv === undefined) delete process.env[series.DirEnv];
  else process.env[series.DirEnv] = savedSeriesEnv;
});

async function runJson(
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string; json: Record<string, unknown> }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await execute(args, out, err);
  return { code, stdout: out.text, stderr: err.text, json: JSON.parse(out.text) as Record<string, unknown> };
}

function payloadBytes(tools: Array<{ name: string; description: string; inputSchema: unknown }>): number {
  const wire = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
  return globalThis.Buffer.byteLength(JSON.stringify(wire), 'utf8');
}

describe('onset story CLI commands (--json, --input-json, @file, series continuity)', () => {
  it('supports single & series story workflows end-to-end with machine-readable JSON and ops introspection', async () => {
    const seriesRoot = tempDir();
    process.env[series.DirEnv] = seriesRoot;

    // 1. ops list & ops schema 可完整发现 story 领域命令。
    const listRes = await runJson(['ops', 'list', '--domain', 'story', '--json']);
    expect(listRes.code, listRes.stderr).toBe(0);
    const listed = listRes.json as { ok: boolean; data: { ops: Array<{ op: string }> } };
    expect(listed.ok).toBe(true);
    const storyOpNames = listed.data.ops.map((o) => o.op);
    for (const name of [
      'story_init',
      'story_status',
      'story_bible_show',
      'story_bible_set',
      'story_bible_validate',
      'story_outline_show',
      'story_outline_set',
      'story_episode_list',
      'story_episode_record_recap',
    ]) {
      expect(storyOpNames).toContain(name);
    }

    const schemaRes = await runJson(['ops', 'schema', 'story', 'bible', 'set', '--json']);
    expect(schemaRes.code, schemaRes.stderr).toBe(0);
    const schemaJson = schemaRes.json as { ok: boolean; data: { op: string; cli: string } };
    expect(schemaJson.ok).toBe(true);
    expect(schemaJson.data.op).toBe('story_bible_set');
    expect(schemaJson.data.cli).toBe('onset story bible set');

    // 2. 初始化第 1 集讲故事项目并用 story init 建立连载专栏。
    const ep1 = path.join(tempDir(), 'ep01');
    const initRes = await runJson([
      'init',
      ep1,
      '--delivery',
      'story',
      '--canvas',
      'landscape-16x9',
      '--skip-hyperframes',
      '--json',
    ]);
    expect(initRes.code, initRes.stderr).toBe(0);
    const initJson = initRes.json as { ok: boolean; data: { delivery: string } };
    expect(initJson.ok).toBe(true);
    expect(initJson.data.delivery).toBe('story');

    const storyInitRes = await runJson([
      'story',
      'init',
      '--project-root',
      ep1,
      '--mode',
      'series',
      '--input-mode',
      'idea',
      '--series-id',
      'voxel-fables',
      '--create-series',
      '--series-name',
      '方块寓言',
      '--episode',
      '1',
      '--cliffhanger-ending',
      '--visual-style',
      'voxel-theater-3d/campfire-woods',
      '--json',
    ]);
    expect(storyInitRes.code, storyInitRes.stderr).toBe(0);
    const storyInitJson = storyInitRes.json as { ok: boolean; data: { series_created: boolean } };
    expect(storyInitJson.ok).toBe(true);
    expect(storyInitJson.data.series_created).toBe(true);

    // 3. 通过 @file 写入 Story Bible 并校验，再测试 --merge 局部更新。
    const bibleFile = path.join(tempDir(), 'bible.json');
    fs.writeFileSync(
      bibleFile,
      JSON.stringify({
        schema: 1,
        title: '方块寓言',
        mode: 'series',
        premise: '铁匠学徒在森林深处发现了会说话的红石罗盘。',
        world: {
          era: '体素奇幻森林',
          genre: '冒险奇幻',
          tone: '温暖带悬疑',
          visual_style: 'voxel-theater-3d/campfire-woods',
          color_mood: { palette: ['#1B2430', '#F4EAD5', '#E87A3E'], lighting: '篝火暖光 + 冷蓝夜空' },
        },
        characters: [
          {
            id: 'a-mu',
            name: '阿木',
            role: 'protagonist',
            costume: '棕色皮围裙配红色围巾',
            signature_colors: ['#7A4B2A', '#D6453A'],
            voxel_skin: { head: 'messy-brown', torso: 'leather-apron', accessories: ['red-scarf'] },
            voice: '少年清亮男声',
          },
        ],
        locations: [
          {
            id: 'campfire-clearing',
            name: '林间篝火空地',
            time_of_day: '深夜',
            weather: '微风晴夜',
            lighting_temp: '篝火 2400K + 月光 6200K',
            ambience: '篝火噼啪声与夜虫鸣叫',
            stage_id: 'campfire-clearing',
          },
        ],
        props: [
          {
            id: 'redstone-compass',
            name: '红石罗盘',
            visual_traits: '暗铜边框，中心红石晶柱随危险逼近闪烁',
            story_role: '指引古代遗迹方向',
            owner_character_id: 'a-mu',
          },
        ],
      }),
    );

    const setBibleRes = await runJson([
      'story',
      'bible',
      'set',
      '--project-root',
      ep1,
      '--bible-json',
      `@${bibleFile}`,
      '--json',
    ]);
    expect(setBibleRes.code, setBibleRes.stderr).toBe(0);
    const setBibleJson = setBibleRes.json as { ok: boolean; data: { scope: string; written_paths: string[] } };
    expect(setBibleJson.ok).toBe(true);
    expect(setBibleJson.data.scope).toBe('series');
    expect(setBibleJson.data.written_paths).toHaveLength(2);

    const valRes = await runJson(['story', 'bible', 'validate', '--project-root', ep1, '--json']);
    expect(valRes.code, valRes.stderr).toBe(0);
    expect((valRes.json as { ok: boolean }).ok).toBe(true);

    // 4. 通过 --input-json 写入戏剧大纲（outline.json + outline.md）。
    const outlineInputFile = path.join(tempDir(), 'outline-input.json');
    fs.writeFileSync(
      outlineInputFile,
      JSON.stringify({
        project_root: ep1,
        outline_json: JSON.stringify({
          schema: 1,
          title: '红石初醒',
          episode: 1,
          input_mode: 'idea',
          logline: '阿木在林间拾获红石罗盘，指针首次指向禁林深处。',
          cliffhanger_ending: '禁林树影后亮起一对青色眼睛。',
          beats: [
            {
              id: 'beat-01',
              act: 'hook',
              title: '篝火熄灭的一瞬',
              summary: '林间起风，火苗压低，罗盘发出第一声红光蜂鸣。',
              location_id: 'campfire-clearing',
              character_ids: ['a-mu'],
              prop_ids: ['redstone-compass'],
              intensity: 7,
              silence_beat: true,
              camera_plan: '建置全景切慢推特写至罗盘',
            },
          ],
        }),
      }),
    );
    const outlineRes = await runJson(['story', 'outline', 'set', '--input-json', outlineInputFile, '--json']);
    expect(outlineRes.code, outlineRes.stderr).toBe(0);
    expect((outlineRes.json as { ok: boolean }).ok).toBe(true);

    // 5. 记录第 1 集剧情账本。
    const recapRes = await runJson([
      'story',
      'episode',
      'record-recap',
      '--project-root',
      ep1,
      '--episode',
      '1',
      '--title',
      '红石初醒',
      '--recap',
      '阿木在篝火空地拾得红石罗盘并发现它指向禁林。',
      '--cliffhanger',
      '禁林边缘亮起青色眼睛。',
      '--foreshadowing-planted-json',
      '[{"id":"cyan-eyes","summary":"禁林边缘出现神秘青色双瞳"}]',
      '--json',
    ]);
    expect(recapRes.code, recapRes.stderr).toBe(0);
    expect((recapRes.json as { ok: boolean }).ok).toBe(true);

    // 6. 新建第 2 集并绑定同一专栏：自动继承 Story Bible、切换为 series 模式、prompt show 注入 EP1 前情与伏笔。
    const ep2 = path.join(tempDir(), 'ep02');
    const ep2InitRes = await runJson(['init', ep2, '--series', 'voxel-fables', '--skip-hyperframes', '--json']);
    expect(ep2InitRes.code, ep2InitRes.stderr).toBe(0);
    expect(fs.existsSync(path.join(ep2, 'production', 'story', 'story-bible.json'))).toBe(true);

    const statusRes = await runJson(['status', '--project-root', ep2, '--json']);
    expect(statusRes.code, statusRes.stderr).toBe(0);
    const statusJson = statusRes.json as {
      ok: boolean;
      data: { flow: string; artifacts: { story_bible: boolean; story_outline: boolean } };
    };
    expect(statusJson.data.flow).toBe('story');
    expect(statusJson.data.artifacts.story_bible).toBe(true);
    expect(statusJson.data.artifacts.story_outline).toBe(false);

    const epListRes = await runJson([
      'story',
      'episode',
      'list',
      '--project-root',
      ep2,
      '--before-episode',
      '2',
      '--json',
    ]);
    expect(epListRes.code, epListRes.stderr).toBe(0);
    const epListJson = epListRes.json as {
      data: { continuity: { open_foreshadowing: Array<{ id: string }> } };
    };
    expect(epListJson.data.continuity.open_foreshadowing.map((f) => f.id)).toEqual(['cyan-eyes']);

    const promptCliRes = await runJson(['prompt', 'show', '--project-root', ep2, '--mode', 'cli', '--json']);
    expect(promptCliRes.code, promptCliRes.stderr).toBe(0);
    const promptCliJson = promptCliRes.json as { data: { mode: string; text: string } };
    expect(promptCliJson.data.mode).toBe('cli');
    expect(promptCliJson.data.text).toContain('纯 CLI 自主执行模式覆盖说明');
    expect(promptCliJson.data.text).toContain('严格去 PPT 化');
    expect(promptCliJson.data.text).toContain('第 1 集《红石初醒》');
    expect(promptCliJson.data.text).toContain('cyan-eyes');

    const promptStudioRes = await runJson(['prompt', 'show', '--project-root', ep2, '--mode', 'studio', '--json']);
    expect(promptStudioRes.code, promptStudioRes.stderr).toBe(0);
    const promptStudioJson = promptStudioRes.json as { data: { mode: string; text: string } };
    expect(promptStudioJson.data.mode).toBe('studio');
    expect(promptStudioJson.data.text).not.toContain('纯 CLI 自主执行模式覆盖说明');
    expect(promptStudioJson.data.text).toContain('gate-bible');

    // 7. 联动已注册的离线 story-theater-styles 插件：既能通过 --visual-style 写入专栏默认 film_style，也能在下一集 init 时自动安装风格。
    const theaterEp1 = path.join(tempDir(), 'theater-ep01');
    const tInit1 = await runJson([
      'init',
      theaterEp1,
      '--delivery',
      'story',
      '--canvas',
      'landscape-16x9',
      '--film-style',
      'story-theater/voxel-theater-3d',
      '--skip-hyperframes',
      '--json',
    ]);
    expect(tInit1.code, tInit1.stderr).toBe(0);
    const tStoryInit = await runJson([
      'story',
      'init',
      '--project-root',
      theaterEp1,
      '--mode',
      'series',
      '--series-id',
      'voxel-chronicles',
      '--create-series',
      '--series-name',
      '体素剧场',
      '--episode',
      '1',
      '--title',
      '第一夜',
      '--visual-style',
      'story-theater/voxel-theater-3d',
      '--json',
    ]);
    expect(tStoryInit.code, tStoryInit.stderr).toBe(0);
    expect(series.getSeries(seriesRoot, 'voxel-chronicles')?.defaults.film_style).toBe(
      'story-theater/voxel-theater-3d',
    );
    const theaterEp2 = path.join(tempDir(), 'theater-ep02');
    const tInit2 = await runJson(['init', theaterEp2, '--series', 'voxel-chronicles', '--skip-hyperframes', '--json']);
    expect(tInit2.code, tInit2.stderr).toBe(0);
    expect(fs.existsSync(path.join(theaterEp2, '.agents', 'skills', 'onset-film-style', 'STYLE.md'))).toBe(true);
    expect(fs.existsSync(path.join(theaterEp2, 'production', 'story', 'story-bible.json'))).toBe(true);
  });
});

describe('story compact MCP byte budget and on-demand discovery', () => {
  function withFlowDir(flowId: string | null, fn: (dir: string) => void): void {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-story-mcp-'));
    try {
      if (flowId) {
        fs.writeFileSync(
          path.join(dir, 'onset.flow.json'),
          JSON.stringify({ version: 1, production: { id: flowId, canvas: 'landscape-16x9' } }),
        );
      }
      fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it('adds 0 bytes to eager compact MCP schemas and discovers all story_* ops via tool_search / tool_call', () => {
    for (const flowId of ['speech', 'beat', 'song', 'story', null] as const) {
      withFlowDir(flowId, (dir) => {
        const compact = describeToolCatalog('orchestrator', dir);
        const exposedNames = compact.exposed.map((t) => t.name);
        // 所有 story_* 绝不进入 eager CompactCoreOps，保证顶层紧凑声明字节增量严格为 +0 B。
        expect(
          exposedNames.some((n) => n.startsWith('story_')),
          `flow=${flowId ?? 'none'}`,
        ).toBe(false);
        expect(exposedNames).toContain(ToolSearchName);
        expect(exposedNames).toContain(ToolCallName);
        const maxBytes = flowId === null ? 24_000 : 18_000;
        expect(payloadBytes(compact.exposed), `flow=${flowId ?? 'none'}`).toBeLessThan(maxBytes);

        if (flowId === 'story') {
          const allNames = compact.all.map((t) => t.name);
          expect(allNames).toContain('story_bible_set');
          expect(allNames).toContain('story_episode_record_recap');
          expect(allNames).toContain('cast_new');
          expect(allNames).toContain('stage_promote');
          expect(allNames).not.toContain('beat_analyze');
          expect(allNames).not.toContain('song_generate');

          const byCn = searchTools(compact, { query: '故事' });
          expect(byCn.isError).toBe(false);
          expect(byCn.text).toContain('story_bible_set');

          const byCat = searchTools(compact, { category: 'story' });
          expect(byCat.isError).toBe(false);
          expect(byCat.text).toContain('story_episode_list');
          expect(byCat.text).toContain('[经 tool_call]');
        }
      });
    }
  });
});
