import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Buffer, run, tempDir } from './testutil';
import { describeToolCatalog } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

interface CliPayload {
  ok: boolean;
  error?: string;
  data: {
    pass: boolean;
    maxSlip: number;
    slipFrameCount: number;
    summary: { maxPanDegPerSec: number };
    violations: Array<{ code: string; foot?: string }>;
  };
}

async function runJson(args: string[]): Promise<{ code: number; payload: CliPayload; stderr: string }> {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await run([...args, '--json'], stdout, stderr);
  return { code, payload: JSON.parse(stdout.text), stderr: stderr.text };
}

function pan(angleDeg: number, frame: number): Record<string, unknown> {
  const angle = (angleDeg * Math.PI) / 180;
  return { frame, time_sec: frame, position: [0, 0, 0], target: [Math.sin(angle), 0, Math.cos(angle)] };
}

describe('zero-render review math CLI and compact MCP budget', () => {
  it('keeps both review operations outside the eager compact core', () => {
    const catalog = describeToolCatalog('orchestrator');
    for (const name of ['review_camera_math', 'review_foot_skate']) {
      expect(CompactCoreOps.has(name)).toBe(false);
      expect(catalog.exposed.some((tool) => tool.name === name)).toBe(false);
      expect(catalog.all.some((tool) => tool.name === name)).toBe(true);
    }
  });

  it('runs camera-math with snake_case JSON, thresholds, and declared cuts', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'camera.json');
    fs.writeFileSync(file, JSON.stringify({ samples: [pan(0, 0), pan(5, 1), pan(10, 2)], mode: 'pan' }));
    const clean = await runJson(['review', 'camera-math', file, '--max-pan-deg', '10']);
    expect(clean.code, clean.stderr).toBe(0);
    expect(clean.payload.ok).toBe(true);
    expect(clean.payload.data.pass).toBe(true);
    expect(clean.payload.data.summary.maxPanDegPerSec).toBeCloseTo(5, 8);

    fs.writeFileSync(file, JSON.stringify({ samples: [pan(0, 0), pan(0, 1), pan(20, 2)], mode: 'pan' }));
    const bad = await runJson(['review', 'camera-math', file]);
    expect(bad.code).toBe(0);
    expect(bad.payload.data.pass).toBe(false);
    expect(bad.payload.data.violations.map((v: { code: string }) => v.code)).toContain('angular_jerk');

    fs.writeFileSync(
      file,
      JSON.stringify({ samples: [pan(0, 0), pan(0, 1), pan(20, 2)], declared_cuts: [2], mode: 'pan' }),
    );
    const cut = await runJson(['review', 'camera-math', file]);
    expect(cut.payload.data.pass).toBe(true);
  });

  it('runs foot-skate with per-frame feet and returns max slip and unique slip frames', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'feet.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        y_ground: 0,
        contact_threshold: 0.001,
        frames: [
          { frame: 0, left: [-0.2, 0, 0], right: [0.2, 0, 0] },
          { frame: 1, left: [-0.19, 0, 0], right: [0.2, 0, 0] },
        ],
      }),
    );
    const result = await runJson(['review', 'foot-skate', file, '--max-slip', '0.001']);
    expect(result.code, result.stderr).toBe(0);
    expect(result.payload.data.pass).toBe(false);
    expect(result.payload.data.maxSlip).toBeCloseTo(0.01, 10);
    expect(result.payload.data.slipFrameCount).toBe(1);
    expect(result.payload.data.violations[0].foot).toBe('left');
    const tolerant = await runJson(['review', 'foot-skate', file, '--max-slip', '0.02']);
    expect(tolerant.payload.data.pass).toBe(true);

    fs.writeFileSync(
      file,
      JSON.stringify({
        y_ground: 1,
        contact_threshold: 0.2,
        frames: [
          { frame: 0, left: [-0.2, 0, 0], right: [0.2, 0, 0] },
          { frame: 1, left: [-0.19, 0, 0], right: [0.2, 0, 0] },
        ],
      }),
    );
    const explicitZero = await runJson(['review', 'foot-skate', file, '--y-ground', '0', '--contact-threshold', '0']);
    expect(explicitZero.code, explicitZero.stderr).toBe(0);
    expect(explicitZero.payload.data.pass).toBe(false);
    expect(explicitZero.payload.data.maxSlip).toBeCloseTo(0.01, 10);
  });

  it('prints useful human output and safely rejects missing or non-JSON inputs', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'feet.json');
    fs.writeFileSync(file, '[]');
    const stdout = new Buffer();
    const stderr = new Buffer();
    expect(await run(['review', 'foot-skate', file], stdout, stderr), stderr.text).toBe(0);
    expect(stdout.text).toContain('支撑脚 QA：通过');
    const missing = await runJson(['review', 'camera-math', path.join(dir, 'missing.json')]);
    expect(missing.code).toBe(1);
    expect(missing.payload.ok).toBe(false);
    const txt = path.join(dir, 'camera.txt');
    fs.writeFileSync(txt, '{}');
    const wrongExtension = await runJson(['review', 'camera-math', txt]);
    expect(wrongExtension.code).toBe(1);
    expect(wrongExtension.payload.error).toContain('.json');
  });
});
