import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { Buffer, tempDir } from './testutil';
import { describeTools } from './toolsmcp';
import { CompactCoreOps, toolCategory } from './toolsmcp_policy';

async function runCli(args: string[]) {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await execute(args, stdout, stderr);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

describe('shot editorial CLI operations', () => {
  it('stays outside compact MCP core and unavailable to renderers', () => {
    const renderer = describeTools('renderer').map((tool) => tool.name);
    for (const op of ['shot_plan_lint', 'shot_safe_zone', 'shot_retime']) {
      expect(CompactCoreOps.has(op)).toBe(false);
      expect(toolCategory(op).id).toBe('motion_effect');
      expect(renderer).not.toContain(op);
    }
  });

  it('runs plan-lint with structured findings and configurable score gate', async () => {
    const dir = tempDir();
    const plan = path.join(dir, 'plan.json');
    fs.writeFileSync(
      plan,
      JSON.stringify({
        aspectRatio: '9:16',
        durationSec: 4,
        shots: [
          { id: 'a', startSec: 0, endSec: 2, text: 'Opening hook', transition: 'cut' },
          { id: 'b', startSec: 2, endSec: 4, caption: 'Readable proof' },
        ],
      }),
    );
    const good = await runCli(['shot', 'plan-lint', plan, '--min-score', '90', '--json']);
    expect(good.code, good.stderr).toBe(0);
    expect(JSON.parse(good.stdout).data).toMatchObject({ pass: true, score: 100, fixCount: 0 });
    fs.writeFileSync(plan, JSON.stringify({ shots: [{ id: 'bad', startSec: 0, endSec: 1 }] }));
    const bad = await runCli(['shot', 'plan-lint', plan, '--json']);
    expect(bad.code, bad.stderr).toBe(0);
    expect(JSON.parse(bad.stdout).data).toMatchObject({ pass: false, fixCount: 1 });
  });

  it('runs safe-zone platform checks with normalized JSON boxes', async () => {
    const dir = tempDir();
    const boxes = path.join(dir, 'boxes.json');
    fs.writeFileSync(
      boxes,
      JSON.stringify({ boxes: [{ id: 'cta', kind: 'cta', x: 0.81, y: 0.4, width: 0.1, height: 0.1 }] }),
    );
    const result = await runCli([
      'shot',
      'safe-zone',
      boxes,
      '--platform',
      'tiktok',
      '--width',
      '1080',
      '--height',
      '1920',
      '--json',
    ]);
    expect(result.code, result.stderr).toBe(0);
    const data = JSON.parse(result.stdout).data;
    expect(data.pass).toBe(false);
    expect(data.violations[0]).toMatchObject({ boxId: 'cta', zone: 'right-actions' });
    expect(data.safeRect.width).toBe(864);
  });

  it('retimes phrase anchors from SRT and writes the optional JSON output', async () => {
    const dir = tempDir();
    const anchors = path.join(dir, 'anchors.json');
    const words = path.join(dir, 'words.srt');
    const output = path.join(dir, 'retimed.json');
    fs.writeFileSync(anchors, JSON.stringify([{ id: 'shot-a', anchorText: 'Now build', fallbackSec: 0 }]));
    fs.writeFileSync(words, '1\n00:00:01,000 --> 00:00:02,000\nNow build\n');
    const result = await runCli(['shot', 'retime', anchors, '--words', words, '--out', output, '--json']);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).data).toMatchObject({
      valid: true,
      matchedCount: 1,
      fallbackCount: 0,
      out: output,
    });
    expect(JSON.parse(fs.readFileSync(output, 'utf8')).cues).toEqual([{ id: 'shot-a', startSec: 1, endSec: 2 }]);
  });
});
