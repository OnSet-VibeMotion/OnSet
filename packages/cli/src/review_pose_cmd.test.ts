import { Buffer as NodeBuffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import type { ExecFileFn } from '@onset/engine/blender';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer, run, setenv, tempDir } from './testutil';
import { describeToolCatalog } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = ['review_pose_contact', 'review_cutaway_route', 'review_blender_specialists'];
async function runJson(args: string[]) {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await run([...args, '--json'], stdout, stderr);
  return { code, body: JSON.parse(stdout.text), stderr: stderr.text };
}
function pose(distanceMeters: number) {
  const joints = {
    Hips: { pos: [0, 0, 0] },
    Chest: { pos: [0, 1, 0] },
    LeftShoulder: { pos: [-0.25, 1, 0] },
    RightShoulder: { pos: [0.25, 1, 0] },
    LeftLowerArm: { pos: [-0.6, 1, 0], quat: [0, 0, 0, 1] },
    LeftHand: { pos: [-0.9, 1, 0], quat: [0, 0, 0, 1] },
    RightLowerArm: { pos: [0.6, 1, 0], quat: [0, 0, 0, 1] },
    RightHand: { pos: [0.9, 1, 0], quat: [0, 0, 0, 1] },
  };
  return {
    frames: [
      {
        frame: 1,
        timeSec: 0,
        joints,
        contacts: [{ actorBone: 'LeftHand', targetId: 'cup', distanceMeters, expectedContact: true }],
      },
    ],
  };
}
function spec(extra: Record<string, unknown> = {}) {
  return {
    title: 'Pump',
    aspectRatio: '16:9',
    parts: [
      {
        id: 'housing',
        label: 'Housing',
        role: 'container',
        geometryType: 'box',
        cutawayPlane: { axis: 'x', offset: 0 },
      },
    ],
    ...extra,
  };
}

describe('pose/cutaway review registration and compact MCP +0 B budget', () => {
  it('keeps all three operations on demand and leaves eager schema bytes unchanged', () => {
    const ops = opNames.map((name) => findOp(name)!);
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      for (const name of opNames) removeOp(name);
      const after = JSON.stringify(describeToolCatalog('orchestrator').exposed);
      expect(NodeBuffer.byteLength(after) - NodeBuffer.byteLength(before)).toBe(0);
      expect(after).toBe(before);
    } finally {
      for (const op of ops) defineOp(op);
    }
    const catalog = describeToolCatalog('orchestrator');
    for (const op of ops) {
      expect(op).toBeDefined();
      expect(opScopes(op)).toEqual(['cli']);
      expect(CompactCoreOps.has(op.name)).toBe(false);
      expect(catalog.exposed.some((tool) => tool.name === op.name)).toBe(false);
      expect(catalog.all.some((tool) => tool.name === op.name)).toBe(false);
    }
  });

  it('runs pose-contact with millimeter and wrist thresholds', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'pose-scene.json');
    fs.writeFileSync(file, JSON.stringify(pose(0.005)));
    const pass = await runJson(['review', 'pose-contact', file]);
    expect(pass.code, pass.stderr).toBe(0);
    expect(pass.body.data).toMatchObject({ pass: true, summary: { contactsChecked: 1, wristsChecked: 2 } });
    fs.writeFileSync(file, JSON.stringify(pose(0.006)));
    const floating = await runJson(['review', 'pose-contact', file, '--max-gap-mm', '5']);
    expect(floating.body.data.pass).toBe(false);
    expect(floating.body.data.violations[0].code).toBe('floating');
    const widened = await runJson(['review', 'pose-contact', file, '--max-gap-mm', '6']);
    expect(widened.body.data.pass).toBe(true);
    const negative = await runJson(['review', 'pose-contact', file, '--max-gap-mm', '-1']);
    expect(negative.code).toBe(1);
    expect(negative.body.ok).toBe(false);
  });

  it('routes forced Blender capabilities and returns explicit fallback reasons', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'mechanism-spec.json');
    fs.writeFileSync(file, JSON.stringify(spec({ requiresCycles: true })));
    const fallback = await runJson(['review', 'cutaway-route', file, '--blender-available', 'false']);
    expect(fallback.code, fallback.stderr).toBe(0);
    expect(fallback.body.data).toMatchObject({ backend: 'threejs', blenderAvailable: false, title: 'Pump' });
    expect(fallback.body.data.fallbackReason).toContain('Blender unavailable');
    const rendered = await runJson(['review', 'cutaway-route', file, '--blender-available', 'true']);
    expect(rendered.body.data).toMatchObject({
      backend: 'blender_render',
      blenderAvailable: true,
      fallbackReason: null,
    });
    fs.writeFileSync(file, JSON.stringify(spec({ requiresCadPrecision: true })));
    const cad = await runJson(['review', 'cutaway-route', file, '--blender-available', 'false']);
    expect(cad.body.data.backend).toBe('procedural_cad');
  });

  it('does not execute Blender detection for explicit modes and validates specs', async () => {
    const dir = tempDir();
    setenv('BLENDER_EXE', path.join(dir, 'missing-blender'));
    const file = path.join(dir, 'mechanism-spec.json');
    fs.writeFileSync(file, JSON.stringify(spec()));
    const forced = await runJson(['review', 'cutaway-route', file, '--blender-available', 'true']);
    expect(forced.body.data.backend).toBe('threejs');
    expect(forced.body.data.blenderAvailable).toBe(true);
    fs.writeFileSync(file, JSON.stringify({ ...spec(), parts: [] }));
    const invalid = await runJson(['review', 'cutaway-route', file, '--blender-available', 'false']);
    expect(invalid.code).toBe(1);
    expect(invalid.body.error).toContain('parts');
  });

  it('passes cancellation to Blender probing and propagates it without trying another process', async () => {
    const { detectBlenderForReview } = await import('./review_pose_cmd');
    const controller = new AbortController();
    const calls: Array<{ file: string; signal?: AbortSignal; timeoutMs?: number }> = [];
    const execFileFn: ExecFileFn = (file, _args, options) => {
      calls.push({ file, signal: options.signal, timeoutMs: options.timeoutMs });
      return new Promise<never>((_resolve, reject) => {
        const abort = () => reject(options.signal?.reason ?? new Error('missing abort signal'));
        if (options.signal?.aborted) abort();
        else options.signal?.addEventListener('abort', abort, { once: true });
      });
    };
    const pending = detectBlenderForReview({
      env: { BLENDER_EXE: '/first', PATH: '/bin', HOME: '/missing' },
      platform: 'linux',
      projectDir: '/missing',
      existsSyncFn: (file) => file === '/first' || file === '/bin/blender',
      execFileFn,
      signal: controller.signal,
    });
    expect(calls).toHaveLength(1);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toEqual([{ file: '/first', signal: controller.signal, timeoutMs: 10_000 }]);
  });

  it('retrieves specialist metadata on demand and prints useful human output', async () => {
    const result = await runJson(['review', 'blender-specialists', '--query', 'anisotropic']);
    expect(result.code, result.stderr).toBe(0);
    expect(result.body.data).toMatchObject({ count: 1, results: [{ id: 'realistic-product-shaders' }] });
    expect(result.body.data.results[0]).not.toHaveProperty('content');
    const all = await runJson(['review', 'blender-specialists']);
    expect(all.body.data.count).toBe(10);
    const stdout = new Buffer();
    const code = await run(['review', 'blender-specialists', '--query', 'god-rays'], stdout, stdout);
    expect(code, stdout.text).toBe(0);
    expect(stdout.text).toContain('cinema-three-point-volumetric');
    expect(stdout.text).toContain('specialists/cinema-three-point-volumetric.md');
  });
});
