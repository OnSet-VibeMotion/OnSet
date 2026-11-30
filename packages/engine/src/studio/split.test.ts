import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setSplitSuggestRunnerForTest } from './split';
import { Server } from './studio';

const tempDirs: string[] = [];
function makeTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  setSplitSuggestRunnerForTest(null);
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function setupMiniProject(): string {
  const root = makeTemp('onset-studio-split-');
  fs.writeFileSync(
    path.join(root, 'frame.md'),
    `---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n  orientation: landscape\naudio:\n  final_integrated_lufs: -16\n  final_lufs_tolerance: 1.5\n  true_peak_max_dbtp: -1.0\n---\n`,
  );
  fs.mkdirSync(path.join(root, 'production/audio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'production/production-config.json'), JSON.stringify({ title: '测试片' }));
  for (const [idx, ch] of ['第一章', '第二章'].entries()) {
    const id = `scene-00${idx + 1}`;
    const dir = path.join(root, 'scenes', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'transcription.srt'), '1\n00:00:00,000 --> 00:00:02,000\n测试\n');
    fs.writeFileSync(
      path.join(dir, 'scene.json'),
      JSON.stringify({
        id,
        duration_seconds: 2,
        output: 'out.mp4',
        transcript: 'transcription.srt',
        text: `${ch}台词`,
        timing: { fps: 30, start_frame: idx * 60, end_frame_exclusive: (idx + 1) * 60, chapter: ch },
      }),
    );
  }
  return root;
}

describe('/api/split/* studio routes', () => {
  it('supports analyze, PUT plan, and POST suggest with mock runner', async () => {
    const root = setupMiniProject();
    const cfgDir = makeTemp('onset-studio-cfg-');
    const server = new Server({ configPath: path.join(cfgDir, 'projects.json'), projectPath: root });
    try {
      const aRes = await server.handle(new Request('http://studio.test/api/split/analyze'));
      expect(aRes.status).toBe(200);
      const analysis = (await aRes.json()) as { scenes: unknown[]; default_plan: unknown };
      expect(analysis.scenes).toHaveLength(2);

      const saveRes = await server.handle(
        new Request('http://studio.test/api/split/plan', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ plan: analysis.default_plan }),
        }),
      );
      expect(saveRes.status).toBe(200);
      expect(fs.existsSync(path.join(root, 'production/split-plan.json'))).toBe(true);

      setSplitSuggestRunnerForTest(async () =>
        JSON.stringify({
          rationale: '按两章平分',
          episodes: [
            { title: '第一章精讲', start_scene_id: 'scene-001', end_scene_id: 'scene-001', rationale: '开场' },
            { title: '第二章精讲', start_scene_id: 'scene-002', end_scene_id: 'scene-002', rationale: '收尾' },
          ],
        }),
      );
      const sugRes = await server.handle(
        new Request('http://studio.test/api/split/suggest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target_episodes: 2 }),
        }),
      );
      expect(sugRes.status).toBe(200);
      const sug = (await sugRes.json()) as { plan: { episodes: Array<{ title: string }> } };
      expect(sug.plan.episodes[0].title).toBe('第一章精讲');
    } finally {
      server.shutdown();
    }
  });
});
