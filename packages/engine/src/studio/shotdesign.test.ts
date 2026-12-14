import './testsupport';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { marshal } from '../gojson';
import * as scene from '../scene';
import { MaxSketchBytes, shotDesignDigest } from '../shotdesign';
import { discoverScenes } from './scenes';
import { setShotPreviewRunnerForTest } from './shotdesign_actions';
import { newSessionFixture, studioRequest } from './testsupport';

afterEach(() => {
  setShotPreviewRunnerForTest(undefined);
});

describe('studio shot-design API & storyboard enrichment', () => {
  it('serves catalog, recommendations, saves/deletes shot design, and enriches /api/storyboard', async () => {
    const f = newSessionFixture();
    fs.mkdirSync(path.join(f.root, 'production'), { recursive: true });
    fs.writeFileSync(
      path.join(f.root, 'production', 'scene-plan.json'),
      marshal({
        schema: 1,
        scenes: [
          {
            id: 'scene-001',
            dir: 'scenes/scene-001',
            summary: '实时 K 线走势与关键指标对比',
          },
        ],
      }),
      'utf8',
    );

    // 1. GET /api/shot-design/catalog
    const cat = await studioRequest(f.s, 'GET', '/api/shot-design/catalog');
    expect(cat.status).toBe(200);
    expect(cat.body.totalPatterns).toBe(67);
    expect(cat.body.totalFx).toBe(10);
    expect(cat.body.enums.cameraMoves.length).toBe(7);

    // 2. GET /api/shot-design/recommend?scene=scene-001
    const rec = await studioRequest(f.s, 'GET', '/api/shot-design/recommend?scene=scene-001');
    expect(rec.status).toBe(200);
    expect(rec.body.sceneId).toBe('scene-001');
    expect(rec.body.recommendations.length).toBeGreaterThan(0);
    expect(rec.body.brainstorm).toHaveLength(3);
    expect(rec.body.current).toBeNull();

    // 3. Reject invalid enum & path traversal
    const badEnum = await studioRequest(
      f.s,
      'PUT',
      '/api/shot-design/scene-001',
      JSON.stringify({ cameraMove: 'pushin' }),
    );
    expect(badEnum.status).toBe(400);
    expect(badEnum.body.message).toContain('push-in');

    const badRef = await studioRequest(
      f.s,
      'PUT',
      '/api/shot-design/scene-001',
      JSON.stringify({ referenceAssets: ['../outside.png'] }),
    );
    expect(badRef.status).toBe(400);

    // 4. PUT /api/shot-design/scene-001
    const saved = await studioRequest(
      f.s,
      'PUT',
      '/api/shot-design/scene-001',
      JSON.stringify({
        fxComponent: 'candlestick-chart',
        subject: 'data-chart',
        cameraMove: 'pan-slide',
        pacingMood: 'crisp-explainer',
        textDensity: 'balanced',
        transitionIn: 'smooth-evolve',
        notes: '强调突破均线节点',
      }),
    );
    expect(saved.status).toBe(200);
    expect(saved.body.ok).toBe(true);
    expect(saved.body.design.fxComponent).toBe('candlestick-chart');
    expect(saved.body.promptSection).toContain('candlestick-chart');

    // 5. GET /api/storyboard includes shot_design + shot_design_catalog
    const sb = await studioRequest(f.s, 'GET', '/api/storyboard');
    expect(sb.status).toBe(200);
    expect(sb.body.shot_design_catalog).toEqual({ patterns: 67, fx: 10 });
    const sc = sb.body.scenes.find((x: { id: string }) => x.id === 'scene-001');
    expect(sc.shot_design.fxComponent).toBe('candlestick-chart');
    expect(sc.shot_design.cameraMove).toBe('pan-slide');

    // 6. Respect project write lock (409 Conflict while busy)
    f.s.acquire(f.root, '正在对话');
    try {
      const busyPut = await studioRequest(
        f.s,
        'PUT',
        '/api/shot-design/scene-001',
        JSON.stringify({ cameraMove: 'push-in' }),
      );
      expect(busyPut.status).toBe(409);
      const busyDel = await studioRequest(f.s, 'DELETE', '/api/shot-design/scene-001');
      expect(busyDel.status).toBe(409);
    } finally {
      f.s.release(f.root);
    }

    // 7. Studio discoverScenes detects stale when ShotDesign changes or is cleared vs .onset-render.json
    const sceneDir = path.join(f.root, 'scenes', 'scene-001');
    const sceneJson = JSON.parse(fs.readFileSync(path.join(sceneDir, 'scene.json'), 'utf8')) as { output: string };
    const mp4 = path.join(sceneDir, sceneJson.output);
    fs.writeFileSync(mp4, 'fake-mp4-bytes');
    const mp4Size = fs.statSync(mp4).size;
    fs.writeFileSync(
      path.join(sceneDir, scene.RecordFile),
      marshal({
        schema: 4,
        output: sceneJson.output,
        output_size: mp4Size,
        output_sha256: 'abc',
        fingerprint: 'fp',
        parts: { shot_design: shotDesignDigest(sceneDir, 'scene-001') },
      }),
    );
    expect(discoverScenes(f.root).find((x) => x.id === 'scene-001')?.stale).toBe(false);

    await studioRequest(
      f.s,
      'PUT',
      '/api/shot-design/scene-001',
      JSON.stringify({ fxComponent: 'candlestick-chart', cameraMove: 'push-in' }),
    );
    expect(discoverScenes(f.root).find((x) => x.id === 'scene-001')?.stale).toBe(true);

    // 8. DELETE /api/shot-design/scene-001
    const delRes = await studioRequest(f.s, 'DELETE', '/api/shot-design/scene-001');
    expect(delRes.status).toBe(200);
    expect(delRes.body.removed).toBe(true);
    // Still stale because record was rendered WITH a shot_design and now it is cleared
    expect(discoverScenes(f.root).find((x) => x.id === 'scene-001')?.stale).toBe(true);

    const sbAfter = await studioRequest(f.s, 'GET', '/api/storyboard');
    const scAfter = sbAfter.body.scenes.find((x: { id: string }) => x.id === 'scene-001');
    expect(scAfter.shot_design).toBeUndefined();
  });

  it('handles sketch upload/get/delete with PNG magic-byte, size, and write-lock guards', async () => {
    const f = newSessionFixture();
    const validPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const validDataUrl = `data:image/png;base64,${validPng.toString('base64')}`;

    // Reject non-PNG magic bytes
    const badMagic = await studioRequest(
      f.s,
      'POST',
      '/api/shot-design/scene-001/sketch',
      JSON.stringify({ dataUrl: `data:image/png;base64,${Buffer.from('not-a-png-file').toString('base64')}` }),
    );
    expect(badMagic.status).toBe(400);

    // Reject oversized > 2 MB PNG
    const tooBig = Buffer.concat([validPng.subarray(0, 8), Buffer.alloc(MaxSketchBytes + 16)]);
    const bigRes = await studioRequest(
      f.s,
      'POST',
      '/api/shot-design/scene-001/sketch',
      JSON.stringify({ dataUrl: `data:image/png;base64,${tooBig.toString('base64')}` }),
    );
    expect([400, 413]).toContain(bigRes.status);

    // Respect Studio write lock
    f.s.acquire(f.root, '正在渲染');
    try {
      const locked = await studioRequest(
        f.s,
        'POST',
        '/api/shot-design/scene-001/sketch',
        JSON.stringify({ dataUrl: validDataUrl }),
      );
      expect(locked.status).toBe(409);
    } finally {
      f.s.release(f.root);
    }

    // Valid upload writes production/shot-sketches/scene-001.png and updates ShotDesign
    const uploaded = await studioRequest(
      f.s,
      'POST',
      '/api/shot-design/scene-001/sketch',
      JSON.stringify({ dataUrl: validDataUrl }),
    );
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.ok).toBe(true);
    expect(uploaded.body.sketchPath).toBe('production/shot-sketches/scene-001.png');
    expect(uploaded.body.url).toContain('/api/shot-design/scene-001/sketch');
    expect(fs.existsSync(path.join(f.root, 'production', 'shot-sketches', 'scene-001.png'))).toBe(true);

    // GET serves the saved PNG cleanly
    const served = await f.s.handle(new Request('http://studio.local/api/shot-design/scene-001/sketch'));
    expect(served.status).toBe(200);
    expect(served.headers.get('Content-Type')).toBe('image/png');
    expect(Buffer.from(await served.arrayBuffer()).equals(validPng)).toBe(true);

    // GET /api/shot-design/scene-001 returns sketchUrl & promptSection referencing sketchPath
    const detail = await studioRequest(f.s, 'GET', '/api/shot-design/scene-001');
    expect(detail.status).toBe(200);
    expect(detail.body.design.sketchPath).toBe('production/shot-sketches/scene-001.png');
    expect(detail.body.sketchUrl).toContain('/api/shot-design/scene-001/sketch');
    expect(detail.body.promptSection).toContain('production/shot-sketches/scene-001.png');

    // DELETE removes file and clears sketchPath
    const removed = await studioRequest(f.s, 'DELETE', '/api/shot-design/scene-001/sketch');
    expect(removed.status).toBe(200);
    expect(removed.body.removed).toBe(true);
    expect(fs.existsSync(path.join(f.root, 'production', 'shot-sketches', 'scene-001.png'))).toBe(false);
    const servedAfter = await f.s.handle(new Request('http://studio.local/api/shot-design/scene-001/sketch'));
    expect(servedAfter.status).toBe(404);
  });

  it('handles POST /api/shot-design/:sceneId/preview-render for missing HTML (409) and isolated preview render', async () => {
    const f = newSessionFixture();
    const sceneDir = path.join(f.root, 'scenes', 'scene-001');
    fs.writeFileSync(
      path.join(sceneDir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 3,
        output: 'out.mp4',
        transcript: 'transcription.srt',
        text: '测试半清试渲',
      }),
    );
    fs.writeFileSync(path.join(sceneDir, 'transcription.srt'), '1\n00:00:00,000 --> 00:00:03,000\n测试半清试渲\n');
    fs.rmSync(path.join(sceneDir, 'index.html'), { force: true });
    const prodMp4 = path.join(sceneDir, 'out.mp4');
    fs.writeFileSync(prodMp4, 'production-full-hd-bytes');

    // 1. Missing index.html returns structured 409 without crashing
    const missing = await studioRequest(f.s, 'POST', '/api/shot-design/scene-001/preview-render', '{}');
    expect(missing.status).toBe(409);
    expect(missing.body.code).toBe('scene_html_missing');
    expect(missing.body.message).toContain('请先生成该镜头画面');

    // 2. Create index.html; storyboard now reports has_html: true
    fs.writeFileSync(path.join(sceneDir, 'index.html'), '<!doctype html><html><body>ok</body></html>', 'utf8');
    const sb = await studioRequest(f.s, 'GET', '/api/storyboard');
    expect(sb.body.scenes.find((x: { id: string }) => x.id === 'scene-001')?.has_html).toBe(true);

    // 3. Respect Studio write lock (409 project_busy)
    f.s.acquire(f.root, '正在渲染全片');
    try {
      const busy = await studioRequest(f.s, 'POST', '/api/shot-design/scene-001/preview-render', '{}');
      expect(busy.status).toBe(409);
    } finally {
      f.s.release(f.root);
    }

    // 4. Mock isolated half-res preview runner & verify production MP4 is never touched
    setShotPreviewRunnerForTest(async (sc) => {
      const dest = scene.previewOutputPath(sc);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, 'half-res-preview-mp4');
      return {
        output: dest,
        relativeOutput: path.relative(sc.directory, dest).split(path.sep).join('/'),
        preview: true,
        widthPx: 960,
        heightPx: 540,
        fps: 30,
        frames: 90,
        preset: 'ultrafast',
        method: 'cdp-half-res',
      };
    });

    const rendered = await studioRequest(f.s, 'POST', '/api/shot-design/scene-001/preview-render', '{}');
    expect(rendered.status).toBe(200);
    expect(rendered.body.ok).toBe(true);
    expect(rendered.body.width).toBe(960);
    expect(rendered.body.height).toBe(540);
    expect(rendered.body.previewPath).toContain('.onset/preview/');
    expect(rendered.body.url).toContain('/api/raw?path=');
    expect(typeof rendered.body.elapsedMs).toBe('number');
    expect(fs.readFileSync(prodMp4, 'utf8')).toBe('production-full-hd-bytes');
  });
});
