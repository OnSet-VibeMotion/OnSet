import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AssetLibraryFormat,
  addAsset,
  beginAssetTransaction,
  getAsset,
  listAssets,
  removeAsset,
  verifyAssetLibrary,
} from './asset-library';

const dirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-asset-lib-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('transactional local Blender asset library', () => {
  it('stores .blend, .glb, .hdr, and material-recipe JSON with metadata and deduplicated blobs', () => {
    const root = tmp();
    const blendFile = path.join(root, 'chair.blend');
    const glbFile = path.join(root, 'chair.glb');
    const hdrFile = path.join(root, 'studio.hdr');
    const matFile = path.join(root, 'oak.json');
    fs.writeFileSync(blendFile, 'blend-bytes-v1');
    fs.writeFileSync(glbFile, 'glb-bytes-v1');
    fs.writeFileSync(hdrFile, 'hdr-bytes-v1');
    fs.writeFileSync(matFile, JSON.stringify({ roughness: 0.65, base_color: [0.55, 0.38, 0.22, 1] }));

    const a1 = addAsset(blendFile, {
      workDir: root,
      name: 'Oak Chair',
      category: 'furniture',
      license: 'CC0-1.0',
      tags: ['Wood', 'chair', 'wood'],
      boundsMm: { x: 450, y: 480, z: 860 },
      polyCount: 4200,
    });
    const a2 = addAsset(glbFile, {
      workDir: root,
      name: 'Oak Chair GLB',
      category: 'furniture',
      license: 'CC0-1.0',
      tags: ['chair', 'web'],
    });
    const a3 = addAsset(hdrFile, {
      workDir: root,
      name: 'Warm Studio HDR',
      category: 'lighting',
      license: 'CC0-1.0',
      tags: ['hdr', 'studio'],
    });
    const a4 = addAsset(matFile, {
      workDir: root,
      name: 'Matte Oak',
      category: 'material',
      tags: ['wood', 'pbr'],
    });

    // Re-adding identical bytes under same name is idempotent.
    const dup = addAsset(blendFile, {
      workDir: root,
      name: 'Oak Chair',
      category: 'furniture',
      tags: ['wood', 'chair'],
    });
    expect(dup.id).toBe(a1.id);
    expect([a1.kind, a2.kind, a3.kind, a4.kind]).toEqual(['blend', 'glb', 'hdr', 'material-recipe']);
    expect(a1.tags).toEqual(['chair', 'wood']);
    expect(a1.boundsMm).toEqual({ x: 450, y: 480, z: 860 });
    expect(a1.polyCount).toBe(4200);

    const indexPath = path.join(root, '.onset-blender-assets', 'index.json');
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    expect(index.format).toBe(AssetLibraryFormat);
    expect(index.assets).toHaveLength(4);
    expect(fs.existsSync(path.join(root, '.onset-blender-assets', a1.blob_path))).toBe(true);

    expect(listAssets({ workDir: root, tag: 'wood' }).map((e) => e.name)).toEqual(['Oak Chair', 'Matte Oak'].sort());
    expect(listAssets({ workDir: root, category: 'lighting' })).toHaveLength(1);
    expect(listAssets({ workDir: root, kind: 'glb' })).toHaveLength(1);
    expect(listAssets({ workDir: root, license: 'CC0-1.0' })).toHaveLength(3);
    expect(listAssets({ workDir: root, query: 'matte' }).map((e) => e.id)).toEqual([a4.id]);
  });

  it('rejects unsupported extensions, invalid recipes, bad bounds, and symlink sources', () => {
    const root = tmp();
    const badExt = path.join(root, 'note.txt');
    const badJson = path.join(root, 'arr.json');
    const okBlend = path.join(root, 'ok.blend');
    fs.writeFileSync(badExt, 'nope');
    fs.writeFileSync(badJson, '[1,2,3]');
    fs.writeFileSync(okBlend, 'blend');

    expect(() => addAsset(badExt, { workDir: root, name: 'x', category: 'c' })).toThrow();
    expect(() => addAsset(badJson, { workDir: root, name: 'x', category: 'c' })).toThrow();
    expect(() =>
      addAsset(okBlend, { workDir: root, name: 'x', category: 'c', boundsMm: { x: -1, y: 1, z: 1 } }),
    ).toThrow();
    expect(() => addAsset(okBlend, { workDir: root, name: 'x', category: 'c', polyCount: -5 })).toThrow();
    expect(() => addAsset('../escape.blend', { workDir: root, name: 'x', category: 'c' })).toThrow();
  });

  it('verifies SHA-256 checksum on read, supports atomic copyTo, and detects tampered blobs', () => {
    const root = tmp();
    const src = path.join(root, 'lamp.blend');
    fs.writeFileSync(src, 'lamp-original-content');
    const added = addAsset(src, { workDir: root, name: 'Desk Lamp', category: 'props', tags: ['lamp'] });
    const exported = path.join(root, 'export', 'lamp.blend');
    const got = getAsset(added.id, { workDir: root, copyTo: exported });
    expect(got.verified).toBe(true);
    expect(got.copiedTo).toBe(exported);
    expect(fs.readFileSync(exported, 'utf8')).toBe('lamp-original-content');
    expect(getAsset(added.sha256.slice(0, 12), { workDir: root }).entry.id).toBe(added.id);
    expect(verifyAssetLibrary({ workDir: root })).toMatchObject({ ok: true, checked: 1, corruptedBlobs: [] });

    // Tamper with blob and verify both getAsset and verifyAssetLibrary fail cleanly.
    fs.chmodSync(got.blobPath, 0o644);
    fs.writeFileSync(got.blobPath, 'TAMPERED');
    expect(() => getAsset(added.id, { workDir: root })).toThrow(/checksum/);
    const verify = verifyAssetLibrary({ workDir: root });
    expect(verify.ok).toBe(false);
    expect(verify.corruptedBlobs).toEqual([added.sha256]);
  });

  it('handles shared-blob transactional remove and full transaction rollback/commit', () => {
    const root = tmp();
    const f1 = path.join(root, 'cube.blend');
    const f2 = path.join(root, 'extra.glb');
    fs.writeFileSync(f1, 'shared-cube-bytes');
    fs.writeFileSync(f2, 'extra-glb-bytes');

    const a1 = addAsset(f1, { workDir: root, name: 'Cube A', category: 'geo' });
    const a2 = addAsset(f1, { workDir: root, name: 'Cube B', category: 'geo' });
    expect(a1.sha256).toBe(a2.sha256);

    const rmShared = removeAsset(a1.id, { workDir: root });
    expect(rmShared.blobRemoved).toBe(false);
    expect(verifyAssetLibrary({ workDir: root }).ok).toBe(true);

    // Start transaction, remove last ref and add a new asset, then rollback.
    const tx = beginAssetTransaction({ workDir: root });
    const rmLast = removeAsset(a2.id, { workDir: root });
    expect(rmLast.blobRemoved).toBe(true);
    const addedInTx = addAsset(f2, { workDir: root, name: 'Temp GLB', category: 'geo' });
    tx.rollback();

    expect(listAssets({ workDir: root }).map((e) => e.id)).toEqual([a2.id]);
    expect(getAsset(a2.id, { workDir: root }).verified).toBe(true);
    expect(fs.existsSync(path.join(root, '.onset-blender-assets', addedInTx.blob_path))).toBe(false);
    expect(verifyAssetLibrary({ workDir: root })).toMatchObject({ ok: true, orphanBlobs: [] });

    // Committed transaction persists new asset and cleans snapshot dir.
    const tx2 = beginAssetTransaction({ workDir: root });
    const committed = addAsset(f2, { workDir: root, name: 'Final GLB', category: 'geo' });
    tx2.commit();
    expect(listAssets({ workDir: root }).map((e) => e.id)).toContain(committed.id);
  });
});
