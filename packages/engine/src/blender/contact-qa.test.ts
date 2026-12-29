import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadFindingsLedger, tallyFindings } from '../sceneqa/findings-ledger';
import {
  contactQaPythonSource,
  evaluateContactMeasurements,
  parseContactQaSpec,
  runBlenderContactQa,
  writeContactQaToLedger,
} from './index';

const dirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-contact-qa-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('thin-wall multi-contact gap and overlap QA', () => {
  it('validates contact pair specs and rejects invalid configurations', () => {
    const valid = parseContactQaSpec({
      shot: 'S01',
      contactPairs: [
        { a: 'Cup', b: 'Saucer', mode: 'touch', maxGapMm: 0.4 },
        { a: 'Lid', b: 'Rim', mode: 'clear', minGapMm: 1.0 },
        { a: 'Shell', b: 'Core', mode: 'thin_wall', minThicknessMm: 1.5 },
      ],
    });
    expect(valid.contactPairs).toHaveLength(3);
    expect(valid.shot).toBe('S01');

    const bad = [
      null,
      { contactPairs: [] },
      { contactPairs: [{ a: 'A', b: 'A', mode: 'touch' }] },
      { contactPairs: [{ a: 'A', b: 'B', mode: 'weld' }] },
      { contactPairs: [{ a: 'A', b: 'B', mode: 'clear', minGapMm: -0.1 }] },
      { contactPairs: [{ a: 'A', b: 'B', mode: 'clear', minGapMm: 2, maxGapMm: 1 }] },
      { contactPairs: [{ a: 'A', b: 'B', mode: 'thin_wall', minThicknessMm: Number.NaN }] },
    ];
    for (const item of bad) expect(() => parseContactQaSpec(item)).toThrow();
  });

  it('classifies pass, warn, fail findings and suggests translation deltas', () => {
    const spec = parseContactQaSpec({
      shot: 'S02',
      contactPairs: [
        { a: 'Base', b: 'Floor', mode: 'touch', maxGapMm: 0.5 },
        { a: 'Cap', b: 'Body', mode: 'touch', maxGapMm: 0.5 },
        { a: 'Door', b: 'Frame', mode: 'clear', minGapMm: 1.0, warnMarginMm: 0.3 },
        { a: 'Rotor', b: 'Casing', mode: 'clear', minGapMm: 1.5 },
        { a: 'Shell', b: 'Bracket', mode: 'thin_wall', minThicknessMm: 2.0, warnMarginMm: 0.4 },
        { a: 'MissingPart', b: 'Floor', mode: 'touch' },
      ],
    });

    const evalRes = evaluateContactMeasurements(spec, [
      { a: 'Base', b: 'Floor', mode: 'touch', min_distance_mm: 0.05, overlap_triangle_pairs: 0, overlap_depth_mm: 0 },
      {
        a: 'Cap',
        b: 'Body',
        mode: 'touch',
        min_distance_mm: 2.5,
        overlap_triangle_pairs: 0,
        overlap_depth_mm: 0,
        separation_dir: [0, 0, 1],
      },
      {
        a: 'Door',
        b: 'Frame',
        mode: 'clear',
        min_distance_mm: 1.15,
        overlap_triangle_pairs: 0,
        overlap_depth_mm: 0,
        separation_dir: [1, 0, 0],
      },
      {
        a: 'Rotor',
        b: 'Casing',
        mode: 'clear',
        min_distance_mm: 0,
        overlap_triangle_pairs: 6,
        overlap_depth_mm: 0.8,
        separation_dir: [0, 1, 0],
      },
      {
        a: 'Shell',
        b: 'Bracket',
        mode: 'thin_wall',
        min_distance_mm: 0.2,
        overlap_triangle_pairs: 0,
        overlap_depth_mm: 0,
        min_wall_thickness_mm: 1.1,
        thin_face_count: 14,
      },
      { a: 'MissingPart', b: 'Floor', mode: 'touch', missing: ['MissingPart'] },
    ]);

    expect(evalRes.pass).toBe(false);
    expect(evalRes.status).toBe('fail');
    expect(evalRes.summary).toEqual({ total: 6, pass: 1, warn: 1, fail: 4 });

    const cap = evalRes.pairs.find((p) => p.a === 'Cap')!;
    expect(cap.status).toBe('fail');
    expect(cap.suggested_delta_mm).toEqual([0, 0, -2.25]);

    const rotor = evalRes.pairs.find((p) => p.a === 'Rotor')!;
    expect(rotor.status).toBe('fail');
    expect(rotor.suggested_delta_mm?.[1]).toBeGreaterThan(2);

    const door = evalRes.pairs.find((p) => p.a === 'Door')!;
    expect(door.status).toBe('warn');

    const shell = evalRes.pairs.find((p) => p.a === 'Shell')!;
    expect(shell.findings[0]?.kind).toBe('thin_wall');

    // Round-trip into Wave 19C findings-ledger.
    const ledgerDir = tmp();
    const written = writeContactQaToLedger(ledgerDir, evalRes, { version: 'v1' });
    expect(written).toHaveLength(evalRes.ledger_entries.length);
    const ledger = loadFindingsLedger(ledgerDir);
    const tally = tallyFindings(ledger);
    expect(tally.open_count).toBe(evalRes.findings.length);
    expect(tally.by_source.contact_qa?.open).toBe(evalRes.findings.length);
    expect(ledger.items[0]?.id.startsWith('contact_qa:S02:')).toBe(true);
  });

  it('returns graceful unavailable JSON when Blender is absent and preserves source .blend in runner mode', async () => {
    const root = tmp();
    const blend = path.join(root, 'assembly.blend');
    const specFile = path.join(root, 'pairs.json');
    const outFile = path.join(root, 'report.json');
    const ledgerDir = path.join(root, 'ledger');
    fs.writeFileSync(blend, 'immutable-assembly-bytes');
    fs.writeFileSync(specFile, JSON.stringify({ contactPairs: [{ a: 'A', b: 'B', mode: 'touch', maxGapMm: 0.5 }] }));
    const beforeSha = crypto.createHash('sha256').update('immutable-assembly-bytes').digest('hex');

    const unavailable = await runBlenderContactQa(blend, {
      specPath: specFile,
      env: { BLENDER_EXE: path.join(root, 'missing-blender'), PATH: '', HOME: root },
      projectDir: root,
    });
    expect(unavailable).toMatchObject({
      ok: true,
      installed: false,
      available: false,
      blend_sha256: beforeSha,
    });

    const source = contactQaPythonSource();
    expect(source).toContain('BVHTree.FromBMesh');
    expect(source).not.toContain('save_as_mainfile');

    const mockRun = await runBlenderContactQa(blend, {
      specPath: specFile,
      outPath: outFile,
      ledgerPath: ledgerDir,
      runner: async (opts) => {
        expect(opts.disableAutoexec).toBe(true);
        return {
          ok: true,
          code: 0,
          executable: '/mock/blender',
          stdout: '',
          stderr: '',
          data: {
            ok: true,
            unit_scale_mm: 1000,
            pairs: [
              { a: 'A', b: 'B', mode: 'touch', min_distance_mm: 0.1, overlap_triangle_pairs: 0, overlap_depth_mm: 0 },
            ],
          },
        };
      },
    });
    expect(mockRun.installed).toBe(true);
    if (mockRun.installed) {
      expect(mockRun.pass).toBe(true);
      expect(fs.existsSync(outFile)).toBe(true);
      expect(JSON.parse(fs.readFileSync(outFile, 'utf8')).pass).toBe(true);
    }
    expect(fs.readFileSync(blend, 'utf8')).toBe('immutable-assembly-bytes');
  });
});
