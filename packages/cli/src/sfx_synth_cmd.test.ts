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

describe('offline sfx synth and verify CLI', () => {
  it('keeps new operations on demand only and outside renderer tools', () => {
    const renderer = describeTools('renderer').map((tool) => tool.name);
    for (const op of ['sfx_synth', 'sfx_verify']) {
      expect(CompactCoreOps.has(op)).toBe(false);
      expect(toolCategory(op).id).toBe('sfx');
      expect(renderer).not.toContain(op);
    }
  });

  it('synthesizes a looping WAV with provenance and verifies it end-to-end', async () => {
    const dir = tempDir();
    const wav = path.join(dir, 'ocean.wav');
    const synth = await runCli([
      'sfx',
      'synth',
      '--preset',
      'ocean-wave',
      '--out',
      wav,
      '--duration',
      '0.2',
      '--seed',
      '9',
      '--loop',
      '--provenance',
      '--wave-height',
      '4',
      '--wind-speed',
      '15',
      '--json',
    ]);
    expect(synth.code, synth.stderr).toBe(0);
    const synthData = JSON.parse(synth.stdout).data;
    expect(synthData).toMatchObject({
      out: wav,
      preset: 'ocean-wave',
      seed: 9,
      duration_seconds: 0.2,
      sample_rate: 48_000,
      bit_depth: 16,
    });
    expect(fs.existsSync(wav)).toBe(true);
    const provenance = JSON.parse(fs.readFileSync(synthData.provenance_path, 'utf8'));
    expect(provenance).toMatchObject({ license: 'MIT', preset: 'ocean-wave', sha256: synthData.sha256 });
    expect(provenance.params).toMatchObject({ loop: true, waveHeight: 4, windSpeed: 15 });

    const verify = await runCli([
      'sfx',
      'verify',
      wav,
      '--loop',
      '--min-duration',
      '0.2',
      '--expected-duration',
      '0.2',
      '--json',
    ]);
    expect(verify.code, verify.stderr).toBe(0);
    const verifyData = JSON.parse(verify.stdout).data;
    expect(verifyData.pass).toBe(true);
    expect(verifyData.files[0].loop.pass).toBe(true);
  });

  it('reports verification failures as data and catches duplicate variants', async () => {
    const dir = tempDir();
    const wav = path.join(dir, 'coin.wav');
    const synth = await runCli(['sfx', 'synth', '--preset', 'chip-coin', '--out', wav, '--duration', '0.2', '--json']);
    expect(synth.code, synth.stderr).toBe(0);
    const short = await runCli(['sfx', 'verify', wav, '--min-duration', '0.3', '--json']);
    expect(short.code, short.stderr).toBe(0);
    expect(JSON.parse(short.stdout).data.pass).toBe(false);
    expect(JSON.parse(short.stdout).data.files[0].violations[0].code).toBe('min-duration');

    const duplicate = await runCli(['sfx', 'verify', wav, wav, '--json']);
    expect(duplicate.code, duplicate.stderr).toBe(0);
    expect(JSON.parse(duplicate.stdout).data).toMatchObject({ pass: false, repetition: { pass: false } });
  });

  it('validates preset names and required output through normal CLI errors', async () => {
    const bad = await runCli(['sfx', 'synth', '--preset', 'unknown', '--out', 'bad.wav', '--json']);
    expect(bad.code).toBe(1);
    expect(JSON.parse(bad.stdout).ok).toBe(false);
    expect(JSON.parse(bad.stdout).error).toContain('不支持');
  });
});
