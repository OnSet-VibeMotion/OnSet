import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { execute } from './cli';
import { Buffer as BufferOut } from './testutil';
import { CompactCoreOps, describeToolCatalog, describeTools, searchTools, toolCategory } from './toolsmcp';

const tempDirs: string[] = [];
afterEach(() => {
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

    const out2 = new BufferOut();
    const err2 = new BufferOut();
    expect(
      await execute(['review', 'film', '--rhythm', '--shot-durations', '1,2,3', '--safe-zones', 'bad'], out2, err2),
    ).toBe(1);
    expect(err2.text).toContain('safe_zones');
  });
});
