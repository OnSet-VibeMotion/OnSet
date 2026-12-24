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
    for (const name of [
      'mimic_probe',
      'mimic_extract_style',
      'mimic_inspect',
      'mimic_list',
      'mimic_clone',
      'mimic_diff',
      'review_mimic_diff',
    ]) {
      expect(opScopes(findOp(name)!)).toEqual(['cli']);
      expect(CompactCoreOps.has(name)).toBe(false);
      expect(describeToolCatalog('orchestrator').all.some((tool) => tool.name === name)).toBe(false);
      expect(describeTools('renderer').some((tool) => tool.name === name)).toBe(false);
    }
    const skill = fs.readFileSync(path.resolve(import.meta.dirname, '../../../skills/onset-cli/SKILL.md'), 'utf8');
    expect(skill).toContain('onset mimic probe');
    expect(skill).toContain('onset mimic extract-style');
    expect(skill).toContain('onset mimic clone');
    expect(skill).toContain('onset mimic diff');
    expect(skill).toContain('onset review mimic-diff');
    expect(skill.trimEnd().split('\n').length).toBeLessThan(200);
  });

  it('uses registered script and Brand Kit parameters in examples and both diff operations', () => {
    const example = findOp('mimic_clone')?.examples?.[1] ?? '';
    expect(example).toContain('"script":"script.md"');
    expect(example).not.toContain('script_file');
    for (const name of ['mimic_diff', 'review_mimic_diff']) {
      expect(Object.keys(findOp(name)?.params ?? {})).toEqual(
        expect.arrayContaining(['brand_primary', 'brand_accent', 'brand_bg', 'brand_ink', 'brand_name', 'brand_font']),
      );
    }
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

  it('runs clone, strict diff, and review mimic-diff with JSON reports', async () => {
    const root = tempDir();
    const video = path.join(root, 'reference.mp4');
    const wrong = path.join(root, 'wrong.mp4');
    const probe = path.join(root, 'probe');
    makeClip(video, 'color=c=0x102030:size=96x64:rate=6:duration=1');
    makeClip(wrong, 'color=c=0xe0e0e0:size=96x64:rate=6:duration=1');
    expect((await runJson(['mimic', 'probe', video, '--out', probe])).code).toBe(0);

    const cloned = await runJson(['mimic', 'clone', probe, '--out', path.join(root, 'blueprint')]);
    expect(cloned.code, cloned.err).toBe(0);
    expect(cloned.body.op).toBe('mimic_clone');
    expect(cloned.body.data.plan.source_assets_copied).toBe(false);
    expect(fs.existsSync(cloned.body.data.cloneMDPath)).toBe(true);

    const same = await runJson(['mimic', 'diff', probe, video, '--strict', '--out', path.join(root, 'same-diff')]);
    expect(same.code, same.err).toBe(0);
    expect(same.body.data.passed).toBe(true);
    expect(fs.existsSync(same.body.data.reportPath)).toBe(true);

    const rejected = await runJson(['mimic', 'diff', video, wrong, '--strict', '--out', path.join(root, 'wrong-diff')]);
    expect(rejected.code).toBe(1);
    expect(rejected.body.ok).toBe(false);
    expect(rejected.body.error).toContain('shot 1');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'wrong-diff', 'mimic-diff.json'), 'utf8')).passed).toBe(false);

    const alias = await runJson(['review', 'mimic-diff', video, video, '--mode', 'remix', '--strict']);
    expect(alias.code, alias.err).toBe(0);
    expect(alias.body.op).toBe('review_mimic_diff');
    expect(alias.body.data.mode).toBe('remix');
    expect(alias.body.data.passed).toBe(true);

    const withoutBrand = await runJson([
      'mimic',
      'diff',
      video,
      wrong,
      '--mode',
      'remix',
      '--min-score',
      '0',
      '--strict',
    ]);
    expect(withoutBrand.code).toBe(1);
    for (const command of [
      ['mimic', 'diff'],
      ['review', 'mimic-diff'],
    ]) {
      const branded = await runJson([
        ...command,
        video,
        wrong,
        '--mode',
        'remix',
        '--min-score',
        '0',
        '--brand-bg',
        '#ffffff',
        '--brand-primary',
        '#ffffff',
        '--brand-accent',
        '#ffffff',
        '--strict',
      ]);
      expect(branded.code, branded.err).toBe(0);
      expect(branded.body.data.paletteAdherence.referenceMood).toBe('light');
      expect(branded.body.data.passed).toBe(true);
    }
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
