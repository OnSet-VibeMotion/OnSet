import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findOp, opScopes } from './ops/op';
import { hasFfmpeg, makeClip, Buffer as OutBuffer, run, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

async function runJson(args: string[]): Promise<{ code: number; body: any; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), err: err.text };
}

describe('mimic CLI-only registration and skill documentation', () => {
  it('keeps all mimic operations out of orchestrator, renderer, and compact MCP core', () => {
    for (const name of ['mimic_probe', 'mimic_extract_style', 'mimic_inspect', 'mimic_list']) {
      expect(opScopes(findOp(name)!)).toEqual(['cli']);
      expect(CompactCoreOps.has(name)).toBe(false);
      expect(describeToolCatalog('orchestrator').all.some((tool) => tool.name === name)).toBe(false);
      expect(describeTools('renderer').some((tool) => tool.name === name)).toBe(false);
    }
    const skill = fs.readFileSync(path.resolve(import.meta.dirname, '../../../skills/onset-cli/SKILL.md'), 'utf8');
    expect(skill).toContain('onset mimic probe');
    expect(skill).toContain('onset mimic extract-style');
    expect(skill.trimEnd().split('\n').length).toBeLessThan(200);
  });
});

describe.skipIf(!hasFfmpeg)('mimic CLI real video workflow', () => {
  it('runs probe, inspect, extract-style --install, and list with clean JSON envelopes', async () => {
    const root = tempDir();
    const video = path.join(root, 'reference.mp4');
    const probe = path.join(root, 'probe');
    const store = path.join(root, 'plugins');
    makeClip(video, 'color=c=0x102030:size=96x64:rate=6:duration=1');
    const probed = await runJson(['mimic', 'probe', video, '--out', probe, '--max-shots', '4']);
    expect(probed.code, probed.err).toBe(0);
    expect(probed.body.ok).toBe(true);
    expect(probed.body.op).toBe('mimic_probe');
    expect(probed.body.data.dna.source.frameCount).toBe(6);

    const inspected = await runJson(['mimic', 'inspect', probe]);
    expect(inspected.code).toBe(0);
    expect(inspected.body.data.schema_version).toBe(1);

    const compiled = await runJson([
      'mimic',
      'extract-style',
      probe,
      '--name',
      'cli-clean',
      '--title',
      'CLI Clean',
      '--install',
      '--plugins-dir',
      store,
    ]);
    expect(compiled.code, compiled.err).toBe(0);
    expect(compiled.body.data.styleKey).toBe('x-mimic-cli-clean/cli-clean');
    expect(fs.existsSync(path.join(compiled.body.data.pluginDir, 'onset-station.json'))).toBe(true);
    const listed = await runJson(['mimic', 'list', '--plugins-dir', store]);
    expect(listed.code).toBe(0);
    expect(listed.body.data.count).toBe(1);
    expect(listed.body.data.styles[0].styleKey).toBe('x-mimic-cli-clean/cli-clean');

    const rejected = await runJson([
      'mimic',
      'extract-style',
      probe,
      '--name',
      '../escape',
      '--out',
      path.join(root, 'escape'),
    ]);
    expect(rejected.code).toBe(1);
    expect(rejected.body.ok).toBe(false);
    expect(fs.existsSync(path.join(root, 'escape'))).toBe(false);
  }, 90_000);

  it('keeps the default plugin output after direct-video temporary probing is cleaned up', async () => {
    const root = tempDir();
    const video = path.join(root, 'direct.mp4');
    const plugin = path.join(`${video}.mimic`, 'compiled', 'mimic-direct-style');
    makeClip(video, 'color=c=0xe0e0e0:size=96x64:rate=6:duration=1');
    const result = await runJson(['mimic', 'extract-style', video, '--name', 'direct-style']);
    expect(result.code, result.err).toBe(0);
    expect(result.body.data.styleKey).toBe('x-mimic-direct-style/direct-style');
    expect(result.body.data.pluginDir).toBe(plugin);
    expect(fs.existsSync(path.join(plugin, 'onset-station.json'))).toBe(true);
    expect(fs.existsSync(path.join(plugin, 'styles/direct-style/style-dna.json'))).toBe(true);

    const probed = await runJson(['mimic', 'probe', video, '--max-shots', '4']);
    expect(probed.code, probed.err).toBe(0);
    expect(probed.body.data.outDir).toBe(`${video}.mimic`);
    expect(probed.body.data.dna.source.frameCount).toBe(6);
    expect(fs.existsSync(path.join(plugin, 'onset-station.json'))).toBe(true);
  }, 60_000);
});
