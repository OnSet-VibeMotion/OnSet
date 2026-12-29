import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setPolyHavenFetchForTesting } from './blender_ext_cmd';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, setenv, tempDir, writeExecutable } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = ['blender_extensions', 'blender_asset_search', 'blender_asset_fetch'];

afterEach(() => {
  setPolyHavenFetchForTesting(undefined);
});

async function runJson(args: string[]): Promise<{ code: number; body: any; out: string; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), out: out.text, err: err.text };
}

function fakeBlenderWithExtensions(root: string): string {
  const executable = path.join(root, 'fake-blender-ext.cjs');
  writeExecutable(
    executable,
    `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('Blender 4.4.0'); process.exit(0); }
if (args[0] === '--command' && args[1] === 'extension' && args[2] === 'list') {
  console.log('Repository: "blender_org"');
  console.log('  vrm_format (enabled): "VRM Add-on for Blender", 2.20.80');
  console.log('  camera_shakify (installed): "Camera Shakify", 0.5.0');
  process.exit(0);
}
process.exit(1);
`,
  );
  return executable;
}

describe('blender Wave 21A CLI-only registration and +0 B Compact MCP budget', () => {
  it('keeps all new ops out of MCP profiles with exact +0 B compact schema delta', () => {
    const ops = opNames.map((name) => findOp(name)!);
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      for (const name of opNames) removeOp(name);
      const after = JSON.stringify(describeToolCatalog('orchestrator').exposed);
      expect(Buffer.byteLength(after) - Buffer.byteLength(before)).toBe(0);
      expect(after).toBe(before);
    } finally {
      for (const op of ops) defineOp(op);
    }
    for (const op of ops) {
      expect(opScopes(op)).toEqual(['cli']);
      expect(CompactCoreOps.has(op.name)).toBe(false);
      expect(describeToolCatalog('orchestrator').all.some((tool) => tool.name === op.name)).toBe(false);
      expect(describeTools('renderer').some((tool) => tool.name === op.name)).toBe(false);
    }
  });
});

describe('blender extensions and Poly Haven CLI commands', () => {
  it('returns a graceful report when Blender is missing', async () => {
    const root = tempDir();
    setenv('BLENDER_EXE', path.join(root, 'does-not-exist'));
    setenv('PATH', '');
    const standardRe =
      /(?:^|[/\\])(?:Blender\.app[/\\]Contents[/\\]MacOS[/\\]Blender|usr[/\\](?:local[/\\])?bin[/\\]blender|snap[/\\]bin[/\\]blender|Blender Foundation[/\\].*blender\.exe)$/i;
    const origExists = fs.existsSync;
    const spy = vi.spyOn(fs, 'existsSync').mockImplementation((candidate) => {
      if (standardRe.test(String(candidate))) return false;
      return origExists(candidate);
    });
    try {
      const res = await runJson(['blender', 'extensions', '--project', root]);
      expect(res.code, res.err).toBe(0);
      expect(res.body.data).toMatchObject({ installed: false, detected: [] });
      expect(res.body.data.missingRecommended.length).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
    }
  });

  it.skipIf(process.platform === 'win32')('lists detected extensions and capability matrix', async () => {
    const root = tempDir();
    setenv('BLENDER_EXE', fakeBlenderWithExtensions(root));
    const res = await runJson(['blender', 'extensions']);
    expect(res.code, res.err).toBe(0);
    expect(res.body.data.detected.map((item: { catalogId: string }) => item.catalogId)).toEqual([
      'camera_shakify',
      'vrm',
    ]);
    expect(res.body.data.capabilities).toContain('spring-bone');
    expect(res.body.data.capabilities).toContain('handheld-camera');
  });

  it('searches and caches Poly Haven CC0 assets offline through injected fetch', async () => {
    const cacheDir = tempDir();
    const hdrBytes = Buffer.from('mock-hdr-content');
    const hdrMd5 = crypto.createHash('md5').update(hdrBytes).digest('hex');
    const hdrUrl = 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/studio_small_08_2k.hdr';
    let fetchCalls = 0;

    setPolyHavenFetchForTesting(async (input) => {
      fetchCalls++;
      if (input === 'https://api.polyhaven.com/assets?t=hdris') {
        return new Response(
          JSON.stringify({
            studio_small_08: { name: 'Studio Small 08', categories: ['studio'], tags: ['softbox'], download_count: 99 },
          }),
        );
      }
      if (input === 'https://api.polyhaven.com/files/studio_small_08') {
        return new Response(JSON.stringify({ hdri: { '2k': { hdr: { url: hdrUrl, md5: hdrMd5 } } } }));
      }
      if (input === hdrUrl) return new Response(hdrBytes);
      throw new Error(`unexpected fetch: ${input}`);
    });

    const searched = await runJson(['blender', 'asset', 'search', 'studio', '--type', 'hdri', '--limit', '5']);
    expect(searched.code, searched.err).toBe(0);
    expect(searched.body.data.items[0]).toMatchObject({ id: 'studio_small_08', license: 'CC0-1.0' });

    const fetched = await runJson([
      'blender',
      'asset',
      'fetch',
      'studio_small_08',
      '--type',
      'hdri',
      '--resolution',
      '2k',
      '--out',
      cacheDir,
    ]);
    expect(fetched.code, fetched.err).toBe(0);
    expect(fetched.body.data).toMatchObject({ ok: true, cached: false, license: 'CC0-1.0' });
    expect(fs.existsSync(fetched.body.data.manifestPath)).toBe(true);

    const callsBeforeHit = fetchCalls;
    const hit = await runJson([
      'blender',
      'asset',
      'fetch',
      'studio_small_08',
      '--type',
      'hdri',
      '--resolution',
      '2k',
      '--out',
      cacheDir,
    ]);
    expect(hit.code, hit.err).toBe(0);
    expect(hit.body.data.cached).toBe(true);
    expect(fetchCalls).toBe(callsBeforeHit);
  });

  it('prints help for blender extensions and blender asset subcommands', async () => {
    for (const argv of [
      ['blender', 'extensions', '--help'],
      ['blender', 'asset', '--help'],
      ['blender', 'asset', 'search', '--help'],
      ['blender', 'asset', 'fetch', '--help'],
    ]) {
      const out = new OutBuffer();
      const err = new OutBuffer();
      const code = await run(argv, out, err);
      expect(code, `${argv.join(' ')}: ${err.text}`).toBe(0);
      expect(out.text.trim().length).toBeGreaterThan(20);
    }
  });
});
