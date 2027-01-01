import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GlbJsonChunkType, GlbMagic } from './image-to-3d-helpers';
import {
  assertCatalogRelativePath,
  assertSimReadyAssetId,
  cacheSimReadyGlb,
  loadSimReadyIndex,
  runSimReadyCatalog,
  searchSimReadyAssets,
  verifySimReadyGlb,
} from './simready-catalog';
import { builtinSimReadyIndex, SimReadyIndexFormat, SimReadyLicense, SimReadyWarehouseCount } from './simready-types';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-simready-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeValidGlb(): Buffer {
  let jsonBytes = Buffer.from('{"asset":{"version":"2.0"}}', 'utf8');
  const pad = (4 - (jsonBytes.byteLength % 4)) % 4;
  if (pad > 0) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(pad, 0x20)]);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(GlbMagic, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + jsonBytes.byteLength, 8);
  header.writeUInt32LE(jsonBytes.byteLength, 12);
  header.writeUInt32LE(GlbJsonChunkType, 16);
  return Buffer.concat([header, jsonBytes]);
}

describe('SimReady budget catalog', () => {
  it('keeps the 2595 warehouse count and filters the offline budget index', () => {
    const index = builtinSimReadyIndex();
    expect(SimReadyWarehouseCount).toBe(2595);
    expect(index.warehouseCount).toBe(2595);
    expect(index.license).toBe(SimReadyLicense);
    expect(index.assets.length).toBeGreaterThan(0);
    const lamps = searchSimReadyAssets(index.assets, {
      query: 'lamp',
      category: 'lighting',
      maxTriangles: 7000,
      maxMb: 8,
    });
    expect(lamps.map((hit) => hit.id)).toEqual(['sr-desk-lamp']);
    expect(
      searchSimReadyAssets(index.assets, { query: 'chair', category: 'furniture', maxTriangles: 20000 }).map(
        (hit) => hit.id,
      ),
    ).toEqual(['sr-office-task-chair']);
    expect(() => assertCatalogRelativePath('../secret.glb')).toThrow(/目录遍历/);
    expect(() => assertSimReadyAssetId('../evil')).toThrow(/asset id/);
  });

  it('rejects a traversed index path and verifies GLB magic plus SHA-256', () => {
    const root = tempDir();
    const indexPath = path.join(root, 'index.json');
    fs.writeFileSync(
      indexPath,
      JSON.stringify({
        format: SimReadyIndexFormat,
        assets: [
          {
            id: 'sr-bad',
            name: 'Bad',
            category: 'furniture',
            triangles: 10,
            bytes: 10,
            relativePath: '../secret.glb',
            tags: [],
          },
        ],
      }),
    );
    expect(() => loadSimReadyIndex(indexPath)).toThrow(/目录遍历|相对路径/);

    const glb = path.join(root, 'chair.glb');
    fs.writeFileSync(glb, makeValidGlb());
    const valid = verifySimReadyGlb(glb);
    expect(valid.valid).toBe(true);
    expect(valid.version).toBe(2);
    expect(verifySimReadyGlb(glb, 'a'.repeat(64)).valid).toBe(false);
    fs.writeFileSync(path.join(root, 'nope.glb'), 'not-a-glb');
    expect(verifySimReadyGlb(path.join(root, 'nope.glb')).valid).toBe(false);
  });

  it('caches inside the root, writes CC BY 4.0 attributions, and ingests into blender lib', () => {
    const root = tempDir();
    const glb = path.join(root, 'desk-lamp.glb');
    fs.writeFileSync(glb, makeValidGlb());
    const result = runSimReadyCatalog({
      query: 'desk lamp',
      category: 'lighting',
      maxTriangles: 7000,
      sourcePath: glb,
      cacheDir: path.join(root, 'cache'),
      assetId: 'sr-desk-lamp',
      attributionsPath: path.join(root, 'ATTRIBUTIONS.md'),
      ingest: true,
      libDir: root,
      name: 'Desk lamp',
    });
    expect(result.warehouseCount).toBe(2595);
    expect(result.matches.map((hit) => hit.id)).toEqual(['sr-desk-lamp']);
    expect(result.cache?.cachePath.endsWith(`${path.sep}sr-desk-lamp.glb`)).toBe(true);
    expect(fs.existsSync(result.cache!.cachePath)).toBe(true);
    const notice = fs.readFileSync(result.attributions!.markdownPath, 'utf8');
    expect(notice).toContain('CC BY 4.0');
    expect(notice).toContain('NVIDIA');
    expect(fs.readFileSync(result.attributions!.jsonPath, 'utf8')).toContain('CC BY 4.0');
    expect(result.libraryEntry).toMatchObject({ license: 'CC BY 4.0', category: 'lighting', name: 'Desk lamp' });
    expect(() =>
      runSimReadyCatalog({ sourcePath: glb, cacheDir: path.join(root, 'cache'), assetId: '../evil' }),
    ).toThrow(/asset id/);
  });

  it('rejects a dangling cache symlink and refuses to replace a cache when the hash mismatches', () => {
    const root = tempDir();
    const glb = path.join(root, 'lamp.glb');
    fs.writeFileSync(glb, makeValidGlb());
    const cache = path.join(root, 'cache');
    fs.mkdirSync(cache);
    const outside = path.join(root, 'outside', 'missing.glb');
    const link = path.join(cache, 'sr-desk-lamp.glb');
    fs.symlinkSync(outside, link);
    expect(() => cacheSimReadyGlb(glb, cache, 'sr-desk-lamp')).toThrow(/符号链接/);
    expect(fs.existsSync(outside)).toBe(false);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    fs.unlinkSync(link);

    const cached = runSimReadyCatalog({ sourcePath: glb, cacheDir: cache, assetId: 'sr-desk-lamp' });
    expect(cached.ok).toBe(true);
    const previous = fs.readFileSync(cached.cache!.cachePath);
    const failed = runSimReadyCatalog({
      sourcePath: glb,
      cacheDir: cache,
      assetId: 'sr-desk-lamp',
      expectedSha256: 'b'.repeat(64),
    });
    expect(failed.ok).toBe(false);
    expect(failed.verification?.valid).toBe(false);
    expect(failed.cache).toBeUndefined();
    expect(fs.readFileSync(cached.cache!.cachePath).equals(previous)).toBe(true);
  });
});
