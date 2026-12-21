import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as sceneqa from '@onset/engine/sceneqa';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execute } from './cli';
import { Buffer as BufferOut } from './testutil';
import { CompactCoreOps, describeToolCatalog, describeTools, searchTools, toolCategory } from './toolsmcp';

const tempDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('review_film CLI & MCP integration', () => {
  it('keeps review_film outside CompactCoreOps (+0 B eager MCP budget) under validate category', () => {
    expect(CompactCoreOps.has('review_film')).toBe(false);
    expect(toolCategory('review_film').id).toBe('validate');

    const eagerNames = describeTools('orchestrator').map((t) => t.name);
    expect(eagerNames).not.toContain('review_film');

    const catalog = describeToolCatalog('orchestrator');
    expect(catalog.routedNames.has('review_film')).toBe(true);

    const search = searchTools(catalog, { query: 'review_film' });
    expect(search.isError).toBe(false);
    expect(search.text).toContain('continuity');
    expect(search.text).toContain('legibility');
    expect(search.text).toContain('tool_call');
  });

  it('evaluates shot cadence via onset review film --rhythm --shot-durations --json', async () => {
    const outPass = new BufferOut();
    const errPass = new BufferOut();
    const codePass = await execute(
      ['review', 'film', '--rhythm', '--shot-durations', '0.9,2.8,1.1,3.2', '--json'],
      outPass,
      errPass,
    );
    expect(codePass).toBe(0);
    const parsedPass = JSON.parse(outPass.text);
    expect(parsedPass.ok).toBe(true);
    expect(parsedPass.data.ok).toBe(true);
    expect(parsedPass.data.rhythm.cadence.uniform_slideshow).toBe(false);
    expect(parsedPass.data.rhythm.cadence.cv).toBeGreaterThan(0.25);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-review-film-'));
    tempDirs.push(tmp);
    const reportPath = path.join(tmp, 'film-qa.json');

    const outFail = new BufferOut();
    const errFail = new BufferOut();
    const codeFail = await execute(
      ['review', 'film', '--rhythm', '--shot-durations', '2.0,2.0,2.0,2.0', '--report-json', reportPath, '--json'],
      outFail,
      errFail,
    );
    expect(codeFail).toBe(0);
    const parsedFail = JSON.parse(outFail.text);
    expect(parsedFail.ok).toBe(true);
    expect(parsedFail.data.ok).toBe(false);
    expect(parsedFail.data.rhythm.cadence.uniform_slideshow).toBe(true);
    expect(fs.existsSync(reportPath)).toBe(true);
    const written = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    expect(written.ok).toBe(false);

    const outStrict = new BufferOut();
    const errStrict = new BufferOut();
    const codeStrict = await execute(
      ['review', 'film', '--rhythm', '--shot-durations', '2.0,2.0,2.0,2.0', '--strict', '--json'],
      outStrict,
      errStrict,
    );
    expect(codeStrict).toBe(1);
    const parsedStrict = JSON.parse(outStrict.text);
    expect(parsedStrict.ok).toBe(false);
  });

  it('rejects missing inputs or invalid safe-zones cleanly', async () => {
    const out1 = new BufferOut();
    const err1 = new BufferOut();
    expect(await execute(['review', 'film', '--continuity'], out1, err1)).toBe(1);
    expect(err1.text).toContain('HTML 镜头目录');

    const outRhythmEmpty = new BufferOut();
    const errRhythmEmpty = new BufferOut();
    expect(await execute(['review', 'film', '--rhythm', '--strict'], outRhythmEmpty, errRhythmEmpty)).toBe(1);
    expect(errRhythmEmpty.text).toContain('请至少提供');

    const out2 = new BufferOut();
    const err2 = new BufferOut();
    expect(
      await execute(['review', 'film', '--rhythm', '--shot-durations', '1,2,3', '--safe-zones', 'bad'], out2, err2),
    ).toBe(1);
    expect(err2.text).toContain('safe_zones');
  });

  it('preserves explicit zero thresholds instead of substituting defaults', async () => {
    const out = new BufferOut();
    const err = new BufferOut();
    const code = await execute(
      ['review', 'film', '--rhythm', '--shot-durations', '2,2,2', '--min-cadence-cv', '0', '--strict', '--json'],
      out,
      err,
    );
    expect(code).toBe(0);
    const parsed = JSON.parse(out.text);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.ok).toBe(true);
    expect(parsed.data.rhythm.cadence.min_cv_threshold).toBe(0);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-review-zero-'));
    tempDirs.push(tmp);
    const contSpy = vi.spyOn(sceneqa, 'probeContinuity').mockResolvedValue({
      report: sceneqa.analyzeContinuity([], { minCarryScore: 0 }),
      samples: [],
      tracks: [],
    });
    const legSpy = vi.spyOn(sceneqa, 'probeLegibility').mockResolvedValue({
      report: sceneqa.analyzeLegibility([], { minEmHeightPx: 0, minAspectSquash: 0 }),
      samples: [],
    });
    const out2 = new BufferOut();
    const err2 = new BufferOut();
    const code2 = await execute(
      [
        'review',
        'film',
        '--scene',
        tmp,
        '--continuity',
        '--legibility',
        '--min-carry-score',
        '0',
        '--min-em-px',
        '0',
        '--min-aspect-squash',
        '0',
        '--json',
      ],
      out2,
      err2,
    );
    expect(code2).toBe(0);
    expect(contSpy.mock.calls[0]?.[0].minCarryScore).toBe(0);
    expect(legSpy.mock.calls[0]?.[0].minEmHeightPx).toBe(0);
    expect(legSpy.mock.calls[0]?.[0].minAspectSquash).toBe(0);
  });

  it('samples HTML scene tracks & beat durations for standalone --rhythm without emitting continuity', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-review-rhythm-html-'));
    tempDirs.push(tmp);
    // Linear (mushy, t80 = 0.80) motion + uniform beat durations, with continuity ok=false
    const linearTrack: sceneqa.ElementMotionTrack = {
      id: '#card',
      kind: 'box',
      samples: [0, 0.2, 0.4, 0.6, 0.8, 1.0].map((t) => ({
        t,
        x: 200 + t * 500,
        y: 300,
        width: 200,
        height: 120,
        opacity: 1,
      })),
    };
    const fakeContReport = {
      ...sceneqa.analyzeContinuity([]),
      ok: false,
      carry_score: 0,
      beat_durations_seconds: [1.0, 1.0, 1.0],
    };
    const spy = vi.spyOn(sceneqa, 'probeContinuity').mockResolvedValue({
      report: fakeContReport,
      samples: [],
      tracks: [linearTrack],
    });

    const out = new BufferOut();
    const err = new BufferOut();
    const code = await execute(['review', 'film', '--scene', tmp, '--rhythm', '--strict', '--json'], out, err);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(code).toBe(1);
    const parsed = JSON.parse(out.text);
    expect(parsed.ok).toBe(false);

    // Non-strict run exposes structured rhythm evaluation without continuity payload
    const out2 = new BufferOut();
    const err2 = new BufferOut();
    const code2 = await execute(['review', 'film', '--scene', tmp, '--rhythm', '--json'], out2, err2);
    expect(code2).toBe(0);
    const parsed2 = JSON.parse(out2.text);
    expect(parsed2.data.continuity).toBeUndefined();
    expect(parsed2.data.rhythm.motion_snap.evaluated).toBe(true);
    expect(parsed2.data.rhythm.motion_snap.ok).toBe(false);
    expect(parsed2.data.rhythm.cadence.evaluated).toBe(true);
    expect(parsed2.data.rhythm.cadence.uniform_slideshow).toBe(true);

    // When rhythm passes, continuity.ok=false must NOT fail standalone --rhythm --strict
    const snappyTrack: sceneqa.ElementMotionTrack = {
      id: '#card',
      kind: 'box',
      samples: [0, 0.1, 0.2, 0.4, 0.6, 0.8, 1.0].map((t) => ({
        t,
        x: 200 + (1 - (1 - t) ** 4) * 500,
        y: 300,
        width: 200,
        height: 120,
        opacity: 1,
      })),
    };
    spy.mockResolvedValue({
      report: { ...fakeContReport, beat_durations_seconds: [0.8, 2.6, 1.1] },
      samples: [],
      tracks: [snappyTrack],
    });
    const out3 = new BufferOut();
    const err3 = new BufferOut();
    const code3 = await execute(['review', 'film', '--scene', tmp, '--rhythm', '--strict', '--json'], out3, err3);
    expect(code3).toBe(0);
    expect(JSON.parse(out3.text).data.continuity).toBeUndefined();
  });
});
