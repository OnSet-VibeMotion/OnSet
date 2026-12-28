import { Buffer as NodeBuffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer, run, tempDir } from './testutil';
import { describeToolCatalog } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const opNames = ['review_findings_list', 'review_findings_add', 'review_findings_settle'];

async function runJson(args: string[]) {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await run([...args, '--json'], stdout, stderr);
  return { code, body: JSON.parse(stdout.text), stderr: stderr.text };
}

describe('review findings CLI registration, +0 B MCP budget, and lifecycle', () => {
  it('keeps findings ops CLI-only with exact +0 B compact MCP core delta', () => {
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

  it('runs add, list, settle, unverified gap, and continuity validation end-to-end', async () => {
    const dir = tempDir();
    const ledger = path.join(dir, 'findings.json');

    const added = await runJson([
      'review',
      'findings',
      'add',
      '--ledger',
      ledger,
      '--source',
      'qc',
      '--shot',
      'S1',
      '--key',
      'flicker',
      '--text',
      'Lamp flickers',
      '--frames',
      '10:20',
      '--version',
      'v1',
    ]);
    expect(added.code, added.stderr).toBe(0);
    expect(added.body.data.item).toMatchObject({ id: 'qc:S1:flicker', state: 'open' });

    const gap = await runJson([
      'review',
      'findings',
      'add',
      '--ledger',
      ledger,
      '--source',
      'tile',
      '--shot',
      'S2',
      '--key',
      'r0_c1',
      '--text',
      'Tile timed out',
      '--unverified',
      '--why',
      'timeout',
    ]);
    expect(gap.code, gap.stderr).toBe(0);
    expect(gap.body.data.item).toMatchObject({ source: 'unverified', state: 'left', after: 'unverified' });

    const contJson = JSON.stringify({
      same_film: 'yes',
      same_time_and_weather: 'no',
      palette_consistent: 'yes',
      same_level_of_detail: 'yes',
      reason: 'Time of day jumps',
    });
    const contAdded = await runJson([
      'review',
      'findings',
      'add',
      '--ledger',
      ledger,
      '--source',
      'cont',
      '--shot',
      'S3',
      '--key',
      'from_S2',
      '--text',
      'Weather shift',
      '--continuity-json',
      contJson,
    ]);
    expect(contAdded.code, contAdded.stderr).toBe(0);
    expect(contAdded.body.data.item.continuity.same_time_and_weather).toBe('no');

    const settled = await runJson([
      'review',
      'findings',
      'settle',
      'qc:S1:flicker',
      '--ledger',
      ledger,
      '--state',
      'explained',
      '--by',
      'rule',
      '--why',
      'intentional strobe',
    ]);
    expect(settled.code, settled.stderr).toBe(0);
    expect(settled.body.data.item.state).toBe('explained');
    expect(settled.body.data.item.history).toHaveLength(1);

    const listed = await runJson(['review', 'findings', 'list', ledger, '--state', 'explained']);
    expect(listed.code, listed.stderr).toBe(0);
    expect(listed.body.data.items).toHaveLength(1);
    expect(listed.body.data.tally.unverified_count).toBe(1);
    expect(listed.body.data.tally.all_verified_and_closed).toBe(false);

    const badState = await runJson([
      'review',
      'findings',
      'settle',
      'qc:S1:flicker',
      '--ledger',
      ledger,
      '--state',
      'bogus',
      '--by',
      'rule',
      '--why',
      'x',
    ]);
    expect(badState.code).toBe(1);
  });

  it('ships nano-craft SKILL.md under 200 lines with all 4 references and renders --help', async () => {
    const out = new Buffer();
    const err = new Buffer();
    expect(await run(['review', 'findings', '--help'], out, err)).toBe(0);
    expect(out.text).toContain('list');
    expect(out.text).toContain('add');
    expect(out.text).toContain('settle');

    const skillDir = path.join(repoRoot, 'assets', 'shared', '.agents', 'skills', 'nano-craft');
    const skillText = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
    expect(skillText.split('\n').length).toBeLessThan(200);
    for (const ref of ['threejs-capture.md', 'blender-lock.md', 'audio-parity.md', 'lookdev-sheet.md']) {
      expect(fs.existsSync(path.join(skillDir, 'references', ref))).toBe(true);
    }
  });
});
