import './testsupport';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { recordActivity } from '../activity';
import { saveCheckpoint } from '../blender/checkpoint';
import { addFinding, recordUnverifiedGap, settleFinding } from '../sceneqa/findings-ledger';
import { send, startStudio, studioRequest, tempDir, writeTree } from './testsupport';

function makePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 2;
  return buf;
}

function makeJpeg(): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
}

function createFixture() {
  const projectDir = tempDir();
  writeTree(projectDir, {
    'onset.conf': 'ORCHESTRATOR=claude\n',
    'frame.md': '---\ncanvas:\n  width_px: 1080\n  height_px: 1920\n  fps: 30\n---\n',
    'scenes/scene-001/index.html':
      '<!doctype html><html><body><script>const x = Math.random();</script></body></html>\n',
    'scenes/scene-001/prompt.md': 'v1 prompt\n',
    '.env': 'SECRET_KEY=top-secret\n',
    'evil.html': '<script>alert(1)</script>\n',
    'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n',
  });
  const server = startStudio({
    projectPath: projectDir,
    configPath: path.join(tempDir(), 'projects.json'),
  });
  const project = server.currentProject();
  return { server, project };
}

function populateArtifacts(projectPath: string) {
  const writeBin = (rel: string, data: Buffer | string) => {
    const full = path.join(projectPath, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, data);
  };
  writeBin('production/review/contact-sheet.png', makePng(1280, 720));
  writeBin('production/review/xt.jpg', makeJpeg());
  writeBin('production/review/lookdev-tiles/tile-0-0.png', makePng(960, 540));
  writeBin('production/audio/sound-sheet.png', makePng(1024, 320));
  writeBin('blender/shot1/six-view-sheet.png', makePng(1536, 1024));
  writeBin('blender/shot1/proof_mid.png', makePng(960, 540));
  writeBin('blender/shot1/crop_c.png', makePng(480, 480));
  writeBin(
    'blender/shot1/lock-receipt.json',
    JSON.stringify({
      schema: 1,
      shot_id: 'shot1',
      blend_sha256: 'a'.repeat(64),
      contract_sha256: 'b'.repeat(64),
      budget_s: 60,
      rules_only: false,
      pass: false,
      as_delivered: { fps: 30 },
      timing: { s16_s: 4.2, s48_s: 11.4, reach_samples: 72, time_ok: true },
      rules: { resolution_ok: true, dof_ok: false },
      rules_failed: ['dof_ok'],
      unmeasured: ['must_see_ok'],
      must_see: {},
      python_drivers: 0,
      crops: { c: { file: 'crop_c.png', box: [0, 0, 480, 480], sha256: 'c'.repeat(64) } },
      proof_files: { 'crop_c.png': 'c'.repeat(64), 'proof_mid.png': 'd'.repeat(64) },
      errors: [],
    }),
  );
  writeBin(
    'production/review/keep-or-revert.json',
    JSON.stringify({
      verdict: 'revert',
      visualDiff: {
        passed: false,
        same_image: false,
        width: 1280,
        height: 720,
        frame_count: 24,
        bounds: { largest_block: 2.0, mean_block: 0.5, mean_pixel: 1.0, far_pixels: 0.5, flicker: 2.0 },
        summary: {
          largest_block: 4.8,
          mean_block: 0.9,
          mean_pixel: 1.4,
          far_pixels: 2.1,
          flicker: 3.6,
          luma_ratio: 0.62,
          detail_ratio: 0.85,
        },
      },
      reasons: [{ code: 'excessive_dimming', message: 'Dimming detected', measured: 0.62, threshold: 0.7 }],
    }),
  );

  // Seed findings.json: 1 open, 1 unverified (left/unverified), 1 dismissed (settled)
  const ledger = path.join(projectPath, 'findings.json');
  addFinding(ledger, {
    source: 'qc',
    shot: 'scene-001',
    key: 'flicker',
    text: 'Light flicker on frame 12',
    level: 'address',
  });
  const closed = addFinding(ledger, {
    source: 'qc',
    shot: 'scene-001',
    key: 'grain',
    text: 'Slight film grain',
    level: 'report',
  });
  settleFinding(ledger, { id: closed.id, state: 'dismissed', by: 'reviewer', why: 'Intentional look' });
  recordUnverifiedGap(ledger, { check: 'tile', shot: 'scene-001', key: 'r0_c1', why: 'crop timeout' });
}

describe('Studio HTTP Visual QA API', () => {
  it('discovers QA artifacts, parses receipts/findings, and serves safe artifacts with nosniff', async () => {
    const { server, project } = createFixture();
    populateArtifacts(project.path);

    // Symlink escaping outside project must be skipped by scanner and rejected by /artifact
    const outsideDir = tempDir();
    const outsidePng = path.join(outsideDir, 'contact-sheet-outside.png');
    fs.writeFileSync(outsidePng, makePng(16, 16));
    const linkPath = path.join(project.path, 'production/review/contact-sheet-escape.png');
    fs.symlinkSync(outsidePng, linkPath);

    const base = `/api/projects/${project.id}/qa`;
    const res = await studioRequest(server, 'GET', `${base}/summary`);
    expect(res.status).toBe(200);
    expect(res.body.preflight).toBeNull();

    const artifacts = res.body.artifacts as Record<
      string,
      Array<{ path: string; width?: number; shotId?: string; crops?: unknown[] }>
    >;
    expect(artifacts.contactSheets.map((a) => a.path)).toEqual(['production/review/contact-sheet.png']);
    expect(artifacts.contactSheets[0].width).toBe(1280);
    expect(artifacts.xtSlitScans.map((a) => a.path)).toEqual(['production/review/xt.jpg']);
    expect(artifacts.tiles.map((a) => a.path)).toEqual(['production/review/lookdev-tiles/tile-0-0.png']);
    expect(artifacts.spectrograms.map((a) => a.path)).toEqual(['production/audio/sound-sheet.png']);
    expect(artifacts.blenderSixView.map((a) => a.path)).toContain('blender/shot1/six-view-sheet.png');
    expect(artifacts.shotLockReceipts).toHaveLength(1);
    expect(artifacts.shotLockReceipts[0].shotId).toBe('shot1');
    expect(artifacts.shotLockReceipts[0].crops).toHaveLength(1);

    const findings = res.body.findings as {
      tally: Record<string, unknown>;
      items: Array<{ id: string; state: string }>;
    };
    expect(findings.tally).toMatchObject({
      total: 3,
      open: 1,
      settled: 1,
      unverified: 1,
      allVerifiedAndClosed: false,
    });

    const kor = res.body.keepOrRevert as { verdict: string; metrics: Record<string, number> };
    expect(kor.verdict).toBe('revert');
    expect(kor.metrics).toMatchObject({
      largest_block: 4.8,
      mean_block: 0.9,
      mean_pixel: 1.4,
      far_pixels: 2.1,
      flicker: 3.6,
    });

    // Safe artifact serving for PNG, JPEG, and JSON with X-Content-Type-Options: nosniff
    for (const [rel, mime] of [
      ['production/review/contact-sheet.png', 'image/png'],
      ['production/review/xt.jpg', 'image/jpeg'],
      ['blender/shot1/lock-receipt.json', 'application/json'],
    ] as const) {
      const r = await server.handle(new Request(`http://studio.local${base}/artifact?path=${encodeURIComponent(rel)}`));
      expect(r.status).toBe(200);
      expect(r.headers.get('Content-Type')).toBe(mime);
      expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }

    // Security checks: traversal, absolute path, symlink escape, disallowed ext, .env, empty, missing, null Origin
    for (const [query, expected] of [
      ['../outside.png', 403],
      ['/etc/passwd', 403],
      ['production/review/contact-sheet-escape.png', 403],
      ['.env', 403],
      ['onset.conf', 403],
      ['evil.html', 403],
      ['icon.svg', 403],
      ['', 400],
      ['production/review/missing.png', 404],
    ] as const) {
      const r = await studioRequest(server, 'GET', `${base}/artifact?path=${encodeURIComponent(query)}`);
      expect(r.status, `path=${query}`).toBe(expected);
    }
    const nullOrigin = await send(server, 'GET', `${base}/summary`, undefined, { Origin: 'null' });
    expect(nullOrigin.status).toBe(403);
  });

  it('runs Argus zero-render preflight on demand and caches it in summary', async () => {
    const { server, project } = createFixture();
    const base = `/api/projects/${project.id}/qa`;

    // Initial scene contains Math.random() -> fail
    let res = await studioRequest(server, 'POST', `${base}/preflight`, '{}');
    expect(res.status).toBe(200);
    expect(res.body.preflight.status).toBe('fail');
    expect(res.body.preflight.blockingIssues.length).toBeGreaterThan(0);

    // Summary reflects cached preflight
    res = await studioRequest(server, 'GET', `${base}/summary`);
    expect(res.status).toBe(200);
    expect(res.body.preflight.status).toBe('fail');
    expect(res.body.preflight.cached).toBe(true);

    // Fix determinism violation -> pass
    fs.writeFileSync(
      path.join(project.path, 'scenes/scene-001/index.html'),
      '<!doctype html><html><body><script>const x = 42;</script></body></html>\n',
    );
    res = await studioRequest(server, 'POST', `${base}/preflight`, '{}');
    expect(res.status).toBe(200);
    expect(res.body.preflight.status).toBe('pass');
    expect(res.body.preflight.blockingIssues).toEqual([]);
  });

  it('settles findings while enforcing unverified !== pass and handles validation/busy errors', async () => {
    const { server, project } = createFixture();
    populateArtifacts(project.path);
    const base = `/api/projects/${project.id}/qa`;

    const summary = await studioRequest(server, 'GET', `${base}/summary`);
    const openItem = (summary.body.findings.items as Array<{ id: string; state: string }>).find(
      (i) => i.state === 'open',
    )!;

    // Bad state & missing id
    expect(
      (
        await studioRequest(
          server,
          'POST',
          `${base}/findings/settle`,
          JSON.stringify({ id: openItem.id, state: 'open', why: 'nope' }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await studioRequest(
          server,
          'POST',
          `${base}/findings/settle`,
          JSON.stringify({ id: 'missing:id', state: 'dismissed', why: 'n/a' }),
        )
      ).status,
    ).toBe(404);

    // Busy lock check
    server.acquire(project.path, 'busy task');
    try {
      const busy = await studioRequest(
        server,
        'POST',
        `${base}/findings/settle`,
        JSON.stringify({ id: openItem.id, state: 'dismissed', why: 'ok' }),
      );
      expect(busy.status).toBe(409);
      expect(busy.body.code).toBe('project_busy');
    } finally {
      server.release(project.path);
    }

    // Settle open finding -> open=0, but unverified=1 keeps allVerifiedAndClosed=false!
    const settled = await studioRequest(
      server,
      'POST',
      `${base}/findings/settle`,
      JSON.stringify({ id: openItem.id, state: 'dismissed', by: 'user', why: 'Verified visually ok' }),
    );
    expect(settled.status).toBe(200);
    expect(settled.body.item.state).toBe('dismissed');
    expect(settled.body.item.history).toHaveLength(1);
    expect(settled.body.tally).toMatchObject({
      open: 0,
      settled: 2,
      unverified: 1,
      allVerifiedAndClosed: false,
    });
  });

  it('reverts activity entries (with 409 conflict & force) and restores Blender checkpoints atomically', async () => {
    const { server, project } = createFixture();
    const base = `/api/projects/${project.id}/qa`;
    const promptPath = path.join(project.path, 'scenes/scene-001/prompt.md');

    // Method & validation guards
    expect((await studioRequest(server, 'POST', `${base}/summary`, '{}')).status).toBe(405);
    expect((await studioRequest(server, 'GET', `${base}/preflight`)).status).toBe(405);
    expect((await studioRequest(server, 'POST', `${base}/artifact?path=a.png`, '{}')).status).toBe(405);
    expect((await studioRequest(server, 'GET', `${base}/findings/settle`)).status).toBe(405);
    expect((await studioRequest(server, 'GET', `${base}/revert`)).status).toBe(405);
    expect((await studioRequest(server, 'POST', `${base}/revert`, '{}')).status).toBe(400);

    // 1. Wave 18B Activity rollback
    recordActivity(project.path, {
      actor: 'orchestrator',
      action: 'init',
      summary: 'init prompt',
      files: ['scenes/scene-001/prompt.md'],
    });
    fs.writeFileSync(promptPath, 'v2 prompt\n');
    const second = recordActivity(project.path, {
      actor: 'renderer',
      action: 'edit',
      summary: 'edit prompt',
      files: ['scenes/scene-001/prompt.md'],
    });

    // External modification triggers 409 conflict
    fs.writeFileSync(promptPath, 'external edit\n');
    const conflict = await studioRequest(server, 'POST', `${base}/revert`, JSON.stringify({ entryId: second.id }));
    expect(conflict.status).toBe(409);
    expect(conflict.body.conflict).toBe(true);
    expect(conflict.body.conflictedFiles).toEqual(['scenes/scene-001/prompt.md']);

    // Force rollback succeeds and restores v1 bytes
    const forced = await studioRequest(
      server,
      'POST',
      `${base}/revert`,
      JSON.stringify({ entryId: second.id, force: true }),
    );
    expect(forced.status).toBe(200);
    expect(forced.body.ok).toBe(true);
    expect(forced.body.receipt.kind).toBe('activity');
    expect(fs.readFileSync(promptPath, 'utf8')).toBe('v1 prompt\n');

    // 2. Wave 17A Blender checkpoint restore
    const blendPath = path.join(project.path, 'blender/hero.blend');
    fs.mkdirSync(path.dirname(blendPath), { recursive: true });
    const origBlend = Buffer.from('BLENDER-ORIG-V1');
    fs.writeFileSync(blendPath, origBlend);
    const ck = saveCheckpoint(blendPath, { workDir: project.path, label: 'before-edit' });
    fs.writeFileSync(blendPath, Buffer.from('BLENDER-BROKEN-V2'));

    // Escaping target rejected
    const escape = await studioRequest(
      server,
      'POST',
      `${base}/revert`,
      JSON.stringify({ checkpointId: ck.id, checkpointTarget: '../escape.blend' }),
    );
    expect(escape.status).toBe(403);

    // Valid restore verifies SHA-256 and restores exact bytes
    const restored = await studioRequest(server, 'POST', `${base}/revert`, JSON.stringify({ checkpointId: ck.id }));
    expect(restored.status).toBe(200);
    expect(restored.body.receipt).toMatchObject({
      kind: 'blender_checkpoint',
      checkpointId: ck.id,
      verified: true,
      target: 'blender/hero.blend',
    });
    expect(fs.readFileSync(blendPath)).toEqual(origBlend);

    // Busy lock check
    server.acquire(project.path, 'rendering');
    try {
      const busy = await studioRequest(server, 'POST', `${base}/revert`, JSON.stringify({ checkpointId: ck.id }));
      expect(busy.status).toBe(409);
      expect(busy.body.code).toBe('project_busy');
    } finally {
      server.release(project.path);
    }
  });
});
