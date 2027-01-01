import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  auditBlenderCameras,
  cameraClearanceHint,
  cameraRaycastAuditPythonSource,
  normalizeIgnoreNames,
  normalizeMinClearance,
} from './camera-raycast-audit';
import type { RunBlenderOptions } from './runner';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-camera-raycast-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('camera clearance raycast audit', () => {
  it('builds a read-only script and a stable pullback hint', () => {
    const source = cameraRaycastAuditPythonSource();
    expect(source).toContain('scene.ray_cast');
    expect(source).toContain('CUT TO');
    expect(source).toContain('Pull %s back %.3f m along its view axis');
    expect(source).not.toContain('save_mainfile');
    expect(cameraClearanceHint('Cam', 'Wall', 0.5, 2, 12)).toBe(
      'Pull Cam back 1.500 m along its view axis, or move Wall out of the 2.0 m clearance before frame 12.',
    );
    expect(normalizeMinClearance(undefined)).toBe(2);
    expect(normalizeIgnoreNames([' Hero,Ground ', 'Hero'])).toEqual(['Ground', 'Hero']);
    expect(() => normalizeMinClearance(0)).toThrow(/--min-clearance-m/);
  });

  it('runs with --disable-autoexec and writes the blocked-camera report', async () => {
    const root = tempDir();
    const blend = path.join(root, 'shot.blend');
    const report = path.join(root, 'audit.json');
    fs.writeFileSync(blend, 'blend-bytes');
    let seen: RunBlenderOptions | undefined;
    const result = await auditBlenderCameras(blend, {
      minClearanceM: 2.5,
      ignoreNames: ['Hero', 'Ground'],
      frames: '1,24',
      outPath: report,
      tempRoot: root,
      runner: async (options) => {
        seen = options;
        return {
          ok: true,
          code: 0,
          data: {
            ok: true,
            totalChecked: 2,
            blockedCount: 1,
            findings: [
              {
                scene: 'Scene',
                camera: 'Cam',
                frame: 1,
                occluder: 'Wall',
                hitDistance: 0.4,
                hint: cameraClearanceHint('Cam', 'Wall', 0.4, 2.5, 1),
              },
            ],
          },
          stdout: '',
          stderr: '',
          executable: '/mock/blender',
        };
      },
    });
    expect(seen?.disableAutoexec).toBe(true);
    expect(seen?.args).toEqual(['--min-clearance-m', '2.5', '--ignore-names', 'Ground,Hero', '--frames', '1,24']);
    expect(fs.readFileSync(blend, 'utf8')).toBe('blend-bytes');
    expect(result).toMatchObject({ ok: true, available: true, totalChecked: 2, blockedCount: 1 });
    expect(result.findings[0]?.occluder).toBe('Wall');
    expect(JSON.parse(fs.readFileSync(report, 'utf8')).findings).toHaveLength(1);
  });

  it('returns an empty report when Blender is unavailable', async () => {
    const root = tempDir();
    const blend = path.join(root, 'shot.blend');
    fs.writeFileSync(blend, 'blend-bytes');
    const result = await auditBlenderCameras(blend, {
      tempRoot: root,
      runner: async () => ({
        ok: false,
        code: 2,
        data: null,
        stdout: '',
        stderr: '',
        error: 'missing',
        executable: null,
        installHint: 'install blender',
      }),
    });
    expect(result).toMatchObject({
      ok: true,
      available: false,
      totalChecked: 0,
      blockedCount: 0,
      findings: [],
      disableAutoexec: true,
    });
  });

  it('keeps casting after an ignored foreground hit and still reports the wall', () => {
    const source = cameraRaycastAuditPythonSource();
    const start = source.indexOf('def _sub(');
    const end = source.indexOf('\ndef audit(');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
    const harness = `
import json
import math
${source.slice(start, end)}
class Obj:
    def __init__(self, name, hide_render=False, typ="MESH"):
        self.name = name
        self.hide_render = hide_render
        self.type = typ

def cast(obstacles):
    def ray_cast(cursor, direction, distance):
        start = -cursor[2]
        limit = start + distance
        for dist, obj in obstacles:
            if dist > start + 1e-6 and dist <= limit + 1e-6:
                return True, (0.0, 0.0, -dist), obj
        return False, (0.0, 0.0, 0.0), None
    found = blocking_hit(ray_cast, (0.0, 0.0, 0.0), (0.0, 0.0, -1.0), 2.0, {"Hero"}, "Cam")
    return None if found is None else [found[0].name, found[1]]

hero = Obj("Hero")
wall = Obj("Wall")
ghost = Obj("Ghost", hide_render=True)
print(json.dumps({
    "wall": cast([(0.5, hero), (1.0, wall)]),
    "hidden": cast([(0.4, ghost), (1.2, wall)]),
    "only_hero": cast([(0.5, hero)]),
    "beyond": cast([(0.5, hero), (2.5, wall)]),
}))
`;
    const proc = spawnSync(pythonBin, ['-c', harness], { encoding: 'utf8' });
    expect(proc.status, proc.stderr).toBe(0);
    expect(JSON.parse(proc.stdout)).toEqual({
      wall: ['Wall', 1],
      hidden: ['Wall', 1.2],
      only_hero: null,
      beyond: null,
    });
  });
});
