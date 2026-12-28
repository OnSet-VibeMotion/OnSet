import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addFinding,
  ContinuityRubricSchema,
  formatFindingId,
  listFindings,
  loadFindingsLedger,
  parseFindingId,
  recordContinuityCheck,
  recordUnverifiedGap,
  settleFinding,
  tallyFindings,
  validateContinuityJudgement,
} from './findings-ledger';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-findings-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('findings closure ledger & 4-dim continuity rubric', () => {
  it('formats and parses canonical source:shot:key[@place] IDs strictly', () => {
    expect(formatFindingId('qc', 'S1', 'flicker')).toBe('qc:S1:flicker');
    expect(formatFindingId('tile', 'S2', 'edge', [100, 200])).toBe('tile:S2:edge@100_200');
    expect(formatFindingId('edit', null, 'reading_back')).toBe('edit:-:reading_back');
    expect(parseFindingId('tile:S2:edge@100_200')).toEqual({
      source: 'tile',
      shot: 'S2',
      key: 'edge',
      place: '100_200',
    });
    expect(parseFindingId('edit:-:reading_back')).toEqual({ source: 'edit', shot: null, key: 'reading_back' });
    expect(() => formatFindingId('bad:src', 'S1', 'k')).toThrow();
    expect(() => formatFindingId('src', 'bad:shot', 'k')).toThrow();
    expect(() => formatFindingId('src', 'S1', 'a@b', 'p')).toThrow();
  });

  it('tracks open -> settle -> reopen transitions with append-only history', () => {
    const dir = tempDir();
    const added = addFinding(dir, {
      source: 'qc',
      shot: 'S1',
      key: 'flicker',
      text: 'Lamp flickers at frame 12',
      version: 'v1',
      frames: [12, 18],
      now: '2026-12-28T01:00:00.000Z',
    });
    expect(added.state).toBe('open');
    expect(added.history).toEqual([]);

    const noted = settleFinding(dir, {
      id: added.id,
      state: 'note',
      by: 'judge-1',
      why: 'Visible exposure jump',
      note: 'Clamp lamp keyframe curve',
      now: '2026-12-28T01:05:00.000Z',
    });
    expect(noted.state).toBe('note');
    expect(noted.history).toHaveLength(1);
    expect(noted.history[0]?.state).toBe('open');

    // Re-adding on the same version keeps the settlement intact.
    const sameVer = addFinding(dir, {
      source: 'qc',
      shot: 'S1',
      key: 'flicker',
      text: 'Lamp flickers at frame 12 (updated wording)',
      version: 'v1',
    });
    expect(sameVer.state).toBe('note');
    expect(sameVer.history).toHaveLength(1);

    // Re-finding on a new version appends prior settlement and reopens.
    const reopened = addFinding(dir, {
      source: 'qc',
      shot: 'S1',
      key: 'flicker',
      text: 'Still flickers in v2',
      version: 'v2',
    });
    expect(reopened.state).toBe('open');
    expect(reopened.history).toHaveLength(2);
    expect(reopened.history[1]?.state).toBe('note');

    const repaired = settleFinding(dir, {
      id: reopened.id,
      state: 'repair',
      by: 'rule',
      why: 'Queued for curve repair',
      after: 'cured',
      after_version: 'v3',
    });
    expect(repaired.state).toBe('repair');
    expect(repaired.history).toHaveLength(3);
  });

  it('refuses to overwrite a corrupted findings.json', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'findings.json'), '{not valid json');
    expect(() => loadFindingsLedger(dir)).toThrow();
    expect(() => addFinding(dir, { source: 'qc', shot: 'S1', key: 'k', text: 'x' })).toThrow();
    expect(fs.readFileSync(path.join(dir, 'findings.json'), 'utf8')).toBe('{not valid json');
  });

  it('records unverified gaps explicitly so skipped/unmeasured is never counted as pass', () => {
    const dir = tempDir();
    const gap = recordUnverifiedGap(dir, {
      check: 'tile',
      shot: 'S3',
      key: 'r0_c1',
      why: 'tile crop timed out',
      of: 'tile:S3:r0_c1',
    });
    expect(gap).toMatchObject({ source: 'unverified', state: 'left', after: 'unverified' });
    const tally = tallyFindings(loadFindingsLedger(dir));
    expect(tally.unverified_count).toBe(1);
    expect(tally.open_count).toBe(0);
    expect(tally.all_verified_and_closed).toBe(false);
    expect(listFindings(dir, { source: 'unverified' })).toHaveLength(1);
  });

  it('enforces 4-dimensional cross-cut continuity rubric schema', () => {
    const dir = tempDir();
    expect(ContinuityRubricSchema.required).toEqual([
      'same_film',
      'same_time_and_weather',
      'palette_consistent',
      'same_level_of_detail',
      'reason',
    ]);
    const ok = recordContinuityCheck(dir, {
      fromShot: 'S1',
      toShot: 'S2',
      judgement: {
        same_film: 'yes',
        same_time_and_weather: 'yes',
        palette_consistent: 'yes',
        same_level_of_detail: 'yes',
        reason: 'Matching lighting and finish.',
      },
    });
    expect(ok.pass).toBe(true);
    expect(ok.finding).toBeUndefined();

    const fail = recordContinuityCheck(dir, {
      fromShot: 'S2',
      toShot: 'S3',
      judgement: {
        same_film: 'yes',
        same_time_and_weather: 'no',
        palette_consistent: 'no',
        same_level_of_detail: 'yes',
        reason: 'S3 shifts from dusk to noon with higher saturation.',
      },
    });
    expect(fail.pass).toBe(false);
    expect(fail.failed_dimensions).toEqual(['same_time_and_weather', 'palette_consistent']);
    expect(fail.finding?.id).toBe('cont:S3:from_S2');

    expect(() =>
      validateContinuityJudgement({
        same_film: 'yes',
        same_time_and_weather: 'yes',
        palette_consistent: 'yes',
        same_level_of_detail: 'yes',
        reason: 'ok',
        extra: true,
      }),
    ).toThrow('unknown field');
  });
});
