import fs from 'node:fs';
import path from 'node:path';
import * as projectinit from '@onset/engine/projectinit';
import { describe, expect, it } from 'vitest';
import { Buffer as OutBuf, run, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

async function runJson(root: string, args: string[]): Promise<{ code: number; json: any; err: string }> {
  const prev = process.cwd();
  process.chdir(root);
  try {
    const out = new OutBuf();
    const err = new OutBuf();
    const code = await run(args, out, err);
    return { code, json: out.text.trim() ? JSON.parse(out.text) : null, err: err.text };
  } finally {
    process.chdir(prev);
  }
}

const sampleBeats = {
  schema: 1,
  mode: 'one_take',
  title: 'PulseCLI One-Take',
  audio_mode: 'music_sfx',
  language: 'en',
  total_duration_seconds: 18,
  concepts: [
    { id: 'c1', one_liner: 'A glowing command bar morphs directly into the live workspace.' },
    { id: 'c2', one_liner: 'A halo cursor stitches five crisp UI beats on one horizontal plane.' },
    { id: 'c3', one_liner: 'One unbroken camera dives 12x into syntax-highlighted code before pulling back.' },
  ],
  selected_concept_id: 'c1',
  beats: [
    {
      id: 'beat-01',
      act: 'hook',
      duration_seconds: 1.8,
      hold_ms: 250,
      headline: 'Type once.',
      visual_direction: 'Command bar types and pulses',
      carry_anchor: 'command-bar',
    },
    {
      id: 'beat-02',
      act: 'reveal',
      duration_seconds: 5.2,
      hold_ms: 600,
      headline: 'Pixel-sharp zoom.',
      visual_direction: 'Camera dives 10x into code pane',
      carry_anchor: 'code-pane',
    },
    {
      id: 'beat-03',
      act: 'proof',
      duration_seconds: 6.0,
      hold_ms: 400,
      headline: 'Verified metrics.',
      visual_direction: 'Metric card morphs into full panel',
      carry_anchor: 'brand-lockup',
    },
    {
      id: 'beat-04',
      act: 'cta',
      duration_seconds: 5.0,
      hold_ms: 900,
      headline: 'Try PulseCLI',
      visual_direction: 'Pull back to calm rest',
    },
  ],
};

describe('launch one_take CLI & MCP budget (+0 B compact core)', () => {
  it('keeps launch_onetake_* outside CompactCoreOps while discoverable in full catalog', () => {
    for (const opName of ['launch_onetake_show', 'launch_onetake_set', 'launch_onetake_validate']) {
      expect(CompactCoreOps.has(opName)).toBe(false);
    }
    const compactNames = describeTools('orchestrator', '', { compact: true }).map((t) => t.name);
    expect(compactNames).not.toContain('launch_onetake_set');
    expect(compactNames).not.toContain('launch_onetake_show');
    expect(compactNames).not.toContain('launch_onetake_validate');

    const allNames = describeToolCatalog('orchestrator').all.map((t) => t.name);
    expect(allNames).toContain('launch_onetake_set');
    expect(allNames).toContain('launch_onetake_show');
    expect(allNames).toContain('launch_onetake_validate');
  });

  it('runs launch init --production-mode one_take and launch onetake set/show/validate end-to-end', async () => {
    const root = tempDir();
    projectinit.create({ target: root, canvas: 'landscape-16x9', delivery: 'launch', narration: 'solo' });

    const initRes = await runJson(root, [
      'launch',
      'init',
      '--production-mode',
      'one_take',
      '--duration-seconds',
      '18',
      '--json',
    ]);
    expect(initRes.code, initRes.err).toBe(0);
    expect(initRes.json.ok).toBe(true);
    expect(initRes.json.data.config.production_mode).toBe('one_take');

    const beatsFile = path.join(root, 'input-beats.json');
    fs.writeFileSync(beatsFile, JSON.stringify(sampleBeats));

    const setRes = await runJson(root, [
      'launch',
      'onetake',
      'set',
      '--beats-json',
      `@${beatsFile}`,
      '--sync-storyboard',
      '--json',
    ]);
    expect(setRes.code, setRes.err).toBe(0);
    expect(setRes.json.ok).toBe(true);
    expect(setRes.json.data.metrics.duration_cv).toBeGreaterThanOrEqual(0.25);
    expect(setRes.json.data.storyboard_path).toContain('storyboard.json');

    const valRes = await runJson(root, ['launch', 'onetake', 'validate', '--json']);
    expect(valRes.code, valRes.err).toBe(0);
    expect(valRes.json.data.ok).toBe(true);

    const showRes = await runJson(root, ['launch', 'onetake', 'show', '--json']);
    expect(showRes.code, showRes.err).toBe(0);
    expect(showRes.json.data.beatSheet.beats).toHaveLength(4);
  });
});
