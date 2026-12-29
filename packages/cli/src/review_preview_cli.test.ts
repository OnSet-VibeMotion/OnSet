import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Buffer, hasFfmpeg, makeFilm, makeSceneDir, run, tempDir } from './testutil';
import { describeTools } from './toolsmcp';

describe('Wave 22D CLI preview & frame-qc MCP zero-delta wiring', () => {
  it('keeps all new Wave 22D flags strictly CLI-only (+0 B MCP delta)', () => {
    const tools = describeTools('orchestrator', '', { compact: false });
    for (const toolName of ['concat', 'review', 'media_frame_qc']) {
      const tool = tools.find((t) => t.name === toolName);
      expect(tool, toolName).toBeDefined();
      const props = tool!.inputSchema.properties ?? {};
      expect(props).not.toHaveProperty('preview');
      expect(props).not.toHaveProperty('preview_height');
      expect(props).not.toHaveProperty('preview_out');
      expect(props).not.toHaveProperty('ignore_bumper');
      expect(props).not.toHaveProperty('ignore_head_ms');
      expect(props).not.toHaveProperty('ignore_tail_ms');
    }
    expect(tools.map((t) => t.name)).not.toContain('skill_sync');
  });

  it.skipIf(!hasFfmpeg)(
    'exports --preview alongside concat, review, and publish pack without altering manifest',
    async () => {
      const root = tempDir();
      const scenes = path.join(root, 'scenes');
      makeSceneDir(scenes, 'scene-001', 1, 'testsrc=size=1280x720:rate=30:duration=1');
      const concatOut = path.join(root, 'master.mp4');
      const concatBuf = new Buffer();
      const concatErr = new Buffer();
      const concatCode = await run(
        [
          '--json',
          'concat',
          scenes,
          '--out',
          concatOut,
          '--canvas',
          '1280x720',
          '--fps',
          '30',
          '--preview',
          '--preview-height',
          '540',
        ],
        concatBuf,
        concatErr,
      );
      expect(concatCode, concatErr.text).toBe(0);
      const concatJson = JSON.parse(concatBuf.text);
      expect(concatJson.data.preview).toMatchObject({ width_px: 960, height_px: 540, target_height: 540 });
      expect(fs.existsSync(concatJson.data.preview.path)).toBe(true);

      // review --preview writes preview inside review out dir
      const film = path.join(root, 'film.mp4');
      makeFilm(film, '1', '1');
      const reviewDir = path.join(root, 'review-out');
      const reviewBuf = new Buffer();
      const reviewErr = new Buffer();
      const reviewCode = await run(
        ['--json', 'review', film, '--fps', '30', '--out', reviewDir, '--thumb-width', '64', '--preview'],
        reviewBuf,
        reviewErr,
      );
      expect(reviewCode, reviewErr.text).toBe(0);
      const reviewJson = JSON.parse(reviewBuf.text);
      expect(reviewJson.data.preview.path).toBe(path.join(reviewDir, 'film-preview.mp4'));
      expect(fs.existsSync(reviewJson.data.preview.path)).toBe(true);

      // publish pack --preview writes preview alongside bundle without changing manifest files[]
      const bundlePath = path.join(root, 'bundle.onset-publish.zip');
      const packBuf = new Buffer();
      const packErr = new Buffer();
      const packCode = await run(
        [
          '--json',
          'publish',
          'pack',
          '--video',
          concatOut,
          '--out',
          bundlePath,
          '--preview',
          '--preview-height',
          '720',
        ],
        packBuf,
        packErr,
      );
      expect(packCode, packErr.text).toBe(0);
      const packJson = JSON.parse(packBuf.text);
      expect(packJson.data.preview).toMatchObject({ width_px: 1280, height_px: 720, target_height: 720 });
      expect(fs.existsSync(packJson.data.preview.path)).toBe(true);
      // Bundle manifest still only lists video + publish.md (no preview injected into manifest)
      const manifestFiles = (packJson.data.manifest.files as Array<{ path: string }>).map((f) => f.path);
      expect(manifestFiles).toEqual(['media/video.mp4', 'publish.md']);
    },
    45_000,
  );
});
