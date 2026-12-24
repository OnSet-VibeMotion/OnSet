import './testsupport';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasFfmpeg, multiShotVideo } from '../mimic/testutil';
import { send, setEnv, startStudio, studioRequest, tempDir } from './testsupport';

function fixture() {
  const root = tempDir();
  const runs = path.join(root, 'mimic-runs');
  const stations = path.join(root, 'stations');
  setEnv('ONSET_MIMIC_RUNS_DIR', runs);
  setEnv('ONSET_STATIONS_DIR', stations);
  const server = startStudio({ configPath: path.join(root, 'projects.json') });
  return { root, runs, stations, server };
}

describe('projectless mimic API validation', () => {
  it('does not require a project and rejects missing videos, bad IDs, and oversized uploads', async () => {
    const { root, runs, server } = fixture();
    try {
      const empty = await studioRequest(server, 'GET', '/api/mimic/styles');
      expect(empty.status).toBe(200);
      expect(empty.body.styles).toEqual([]);

      const missing = await studioRequest(
        server,
        'POST',
        '/api/mimic/probe',
        JSON.stringify({ videoPath: path.join(root, 'none.mp4') }),
      );
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe('video_not_found');
      expect(fs.existsSync(runs) ? fs.readdirSync(runs) : []).toEqual([]);

      const badRun = await studioRequest(
        server,
        'POST',
        '/api/mimic/extract-style',
        JSON.stringify({ runId: '../secret', name: 'safe' }),
      );
      expect(badRun.status).toBe(400);
      expect(badRun.body.code).toBe('invalid_run_id');
      const badSlug = await studioRequest(
        server,
        'POST',
        '/api/mimic/extract-style',
        JSON.stringify({ runId: 'abc', name: '../evil' }),
      );
      expect(badSlug.status).toBe(400);

      const fake = path.join(root, 'cancelled.mp4');
      fs.writeFileSync(fake, 'not decoded');
      const controller = new AbortController();
      controller.abort();
      const cancelled = await server.handle(
        new Request('http://studio.test/api/mimic/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoPath: fake }),
          signal: controller.signal,
        }),
      );
      expect(cancelled.status).toBe(499);
      expect(fs.existsSync(runs) ? fs.readdirSync(runs) : []).toEqual([]);

      const response = await server.handle(
        new Request('http://studio.test/api/mimic/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'video/mp4', 'Content-Length': String((512 << 20) + 1) },
          body: Buffer.from('tiny'),
        }),
      );
      expect(response.status).toBe(413);
    } finally {
      server.shutdown();
    }
  });
});

describe.skipIf(!hasFfmpeg)('mimic HTTP real FFmpeg workflow', () => {
  it('probes, serves contained PNGs, installs a style, refreshes the registry, and supports one-step extraction', async () => {
    const { root, runs, stations, server } = fixture();
    const video = path.join(root, 'reference.mp4');
    multiShotVideo(video, ['#101820', '#e63946'], 6);
    try {
      const probe = await studioRequest(
        server,
        'POST',
        '/api/mimic/probe',
        JSON.stringify({
          videoPath: video,
          maxShots: 12,
          sensitivity: 0.45,
        }),
      );
      expect(probe.status).toBe(200);
      expect(probe.body.runId).toMatch(/^[a-f0-9-]{36}$/);
      expect(probe.body.dna.shots).toHaveLength(2);
      expect(probe.body.videoMd).toContain('## Layer 3 — Shot Table');
      expect(probe.body.artifacts.keyframes).toHaveLength(2);
      expect(probe.body.artifacts.bursts).toHaveLength(2);
      expect(probe.body.artifacts.seams).toHaveLength(1);
      const runId = probe.body.runId as string;
      const artifactURL = probe.body.artifacts.keyframes[0] as string;
      expect(artifactURL).toBe(`/api/mimic/artifact/${runId}/keyframes/shot-001.png`);

      const png = await send(server, 'GET', artifactURL);
      expect(png.status).toBe(200);
      expect(png.headers.get('Content-Type')).toBe('image/png');
      expect(
        Buffer.from(await png.arrayBuffer())
          .subarray(1, 4)
          .toString(),
      ).toBe('PNG');
      const missing = await studioRequest(server, 'GET', `/api/mimic/artifact/${runId}/keyframes/missing.png`);
      expect(missing.status).toBe(404);
      const traversal = await studioRequest(
        server,
        'GET',
        `/api/mimic/artifact/${runId}/keyframes/..%5Cstyle-dna.json`,
      );
      expect(traversal.status).toBe(400);
      const badID = await studioRequest(server, 'GET', '/api/mimic/artifact/bad..id/keyframes/shot-001.png');
      expect(badID.status).toBe(400);
      const notPNG = await studioRequest(server, 'GET', `/api/mimic/artifact/${runId}/keyframes/style-dna.json`);
      expect(notPNG.status).toBe(400);

      if (process.platform !== 'win32') {
        const outside = path.join(root, 'outside.png');
        fs.copyFileSync(path.join(runs, runId, 'probe', 'keyframes', 'shot-001.png'), outside);
        fs.symlinkSync(outside, path.join(runs, runId, 'probe', 'keyframes', 'escape.png'));
        const symlink = await studioRequest(server, 'GET', `/api/mimic/artifact/${runId}/keyframes/escape.png`);
        expect(symlink.status).toBe(403);
      }

      const extracted = await studioRequest(
        server,
        'POST',
        '/api/mimic/extract-style',
        JSON.stringify({
          runId,
          name: 'vox-editorial',
          title: 'Vox 编辑风',
          notes: '保留清晰硬切与克制动效。',
        }),
      );
      expect(extracted.status).toBe(201);
      expect(extracted.body.runId).toBe(runId);
      expect(extracted.body.plugin).toMatchObject({
        id: 'mimic-vox-editorial',
        slug: 'vox-editorial',
        title: 'Vox 编辑风',
        styleKey: 'x-mimic-vox-editorial/vox-editorial',
        pacing: 'fast',
      });
      expect(extracted.body.plugin.palette.swatches.length).toBeGreaterThan(0);
      expect(extracted.body.plugin.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(fs.existsSync(path.join(stations, 'mimic-vox-editorial', 'onset-station.json'))).toBe(true);

      const styles = await studioRequest(server, 'GET', '/api/mimic/styles');
      expect(styles.status).toBe(200);
      expect(styles.body.styles.map((style: any) => style.styleKey)).toContain('x-mimic-vox-editorial/vox-editorial');
      expect(styles.body.styles[0].palette.background).toMatch(/^#[0-9a-f]{6}$/i);
      const globalStyles = await studioRequest(server, 'GET', '/api/film-styles');
      expect(
        globalStyles.body.styles.some(
          (style: any) => style.source === 'x-mimic-vox-editorial' && style.slug === 'vox-editorial',
        ),
      ).toBe(true);

      const oneStep = await studioRequest(
        server,
        'POST',
        '/api/mimic/extract-style',
        JSON.stringify({
          videoPath: video,
          name: 'one-step',
          title: '一步提取',
        }),
      );
      expect(oneStep.status).toBe(201);
      expect(oneStep.body.runId).not.toBe(runId);
      expect(oneStep.body.plugin.styleKey).toBe('x-mimic-one-step/one-step');
      const refreshed = await studioRequest(server, 'GET', '/api/mimic/styles');
      expect(refreshed.body.styles).toHaveLength(2);
    } finally {
      server.shutdown();
    }
  }, 120_000);

  it('accepts bounded raw and multipart video uploads with safe filenames', async () => {
    const { root, server } = fixture();
    const video = path.join(root, 'raw.mov');
    multiShotVideo(video, ['#101820'], 6);
    try {
      const response = await server.handle(
        new Request('http://studio.test/api/mimic/probe', {
          method: 'POST',
          headers: {
            'Content-Type': 'video/quicktime',
            'X-Onset-Filename': encodeURIComponent('../raw.mov'),
          },
          body: fs.readFileSync(video),
        }),
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as any;
      expect(body.dna.source.filename).toBe('raw.mov');
      expect(body.artifacts.keyframes).toHaveLength(1);
      const png = await send(server, 'GET', body.artifacts.keyframes[0]);
      expect(png.status).toBe(200);

      const form = new FormData();
      form.append('file', new Blob([fs.readFileSync(video)], { type: 'video/quicktime' }), '../raw.mov');
      const multipart = await server.handle(
        new Request('http://studio.test/api/mimic/probe', { method: 'POST', body: form }),
      );
      expect(multipart.status).toBe(200);
      const uploaded = (await multipart.json()) as any;
      expect(uploaded.dna.source.filename).toBe('raw.mov');
      expect(uploaded.artifacts.keyframes).toHaveLength(1);
    } finally {
      server.shutdown();
    }
  }, 90_000);
});
