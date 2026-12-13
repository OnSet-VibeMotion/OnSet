import './testsupport';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { newSessionFixture, studioRequest } from './testsupport';

describe('studio shot-design API & storyboard enrichment', () => {
  it('serves catalog, recommendations, saves/deletes shot design, and enriches /api/storyboard', async () => {
    const f = newSessionFixture();
    fs.mkdirSync(path.join(f.root, 'production'), { recursive: true });
    fs.writeFileSync(
      path.join(f.root, 'production', 'scene-plan.json'),
      JSON.stringify({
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

    // 6. DELETE /api/shot-design/scene-001
    const delRes = await studioRequest(f.s, 'DELETE', '/api/shot-design/scene-001');
    expect(delRes.status).toBe(200);
    expect(delRes.body.removed).toBe(true);

    const sbAfter = await studioRequest(f.s, 'GET', '/api/storyboard');
    const scAfter = sbAfter.body.scenes.find((x: { id: string }) => x.id === 'scene-001');
    expect(scAfter.shot_design).toBeUndefined();
  });
});
