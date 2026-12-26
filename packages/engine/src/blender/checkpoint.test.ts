import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listCheckpoints, pruneCheckpoints, restoreCheckpoint, saveCheckpoint } from './checkpoint';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-blender-checkpoint-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('transactional Blender checkpoints', () => {
  it('saves immutable hashed copies, lists the ledger, and restores atomically', () => {
    const work = tempDir();
    const blend = path.join(work, 'scene.blend');
    fs.writeFileSync(blend, 'original\0blend');
    const saved = saveCheckpoint(blend, { workDir: work, label: 'before lighting' });
    expect(saved.id).toBe(saved.sha256.slice(0, 16));
    expect(saved.bytes).toBe(14);
    const object = path.join(work, '.onset-blender-checkpoints', 'objects', `${saved.sha256}.blend`);
    expect(fs.readFileSync(object)).toEqual(Buffer.from('original\0blend'));
    expect(fs.statSync(object).mode & 0o222).toBe(0);
    expect(listCheckpoints({ workDir: work })).toEqual([saved]);
    expect(saveCheckpoint(blend, { workDir: work, label: 'deduplicated' })).toEqual(saved);
    fs.writeFileSync(blend, 'changed');
    const restored = restoreCheckpoint(saved.id, blend, { workDir: work });
    expect(restored).toMatchObject({ ok: true, verified: true, sha256: saved.sha256 });
    expect(fs.readFileSync(blend)).toEqual(Buffer.from('original\0blend'));
    expect(
      JSON.parse(fs.readFileSync(path.join(work, '.onset-blender-checkpoints/manifest.json'), 'utf8')),
    ).toMatchObject({
      version: 1,
      checkpoints: [{ id: saved.id, label: 'before lighting' }],
    });
  });

  it('restores by full digest and prunes oldest entries and unreferenced objects', () => {
    const work = tempDir();
    const blend = path.join(work, 'scene.blend');
    fs.writeFileSync(blend, 'one');
    const first = saveCheckpoint(blend, { workDir: work });
    fs.writeFileSync(blend, 'two');
    const second = saveCheckpoint(blend, { workDir: work });
    const removed = pruneCheckpoints({ workDir: work, keep: 1 });
    expect(removed.map((item) => item.id)).toEqual([first.id]);
    expect(listCheckpoints({ workDir: work }).map((item) => item.id)).toEqual([second.id]);
    const objects = path.join(work, '.onset-blender-checkpoints', 'objects');
    expect(fs.existsSync(path.join(objects, `${first.sha256}.blend`))).toBe(false);
    expect(fs.existsSync(path.join(objects, `${second.sha256}.blend`))).toBe(true);
    restoreCheckpoint(second.sha256, blend, { workDir: work });
    expect(fs.readFileSync(blend, 'utf8')).toBe('two');
    expect(pruneCheckpoints({ workDir: work, keep: 0 })).toHaveLength(1);
    expect(listCheckpoints({ workDir: work })).toEqual([]);
  });

  it('rejects traversal and symlink target escapes without touching external content', () => {
    const root = tempDir();
    const work = path.join(root, 'work');
    const outside = path.join(root, 'outside');
    fs.mkdirSync(work);
    fs.mkdirSync(outside);
    const blend = path.join(work, 'scene.blend');
    const external = path.join(outside, 'external.blend');
    fs.writeFileSync(blend, 'safe');
    fs.writeFileSync(external, 'external');
    const saved = saveCheckpoint(blend, { workDir: work });
    expect(() => restoreCheckpoint(saved.id, '../escape.blend', { workDir: work })).toThrow('目录遍历');
    expect(() => restoreCheckpoint(saved.id, external, { workDir: work })).toThrow('workDir');
    if (process.platform !== 'win32') {
      const link = path.join(work, 'linked.blend');
      fs.symlinkSync(external, link);
      expect(() => restoreCheckpoint(saved.id, link, { workDir: work })).toThrow('符号链接');
      const linkedDir = path.join(work, 'linked-dir');
      fs.symlinkSync(outside, linkedDir);
      expect(() => restoreCheckpoint(saved.id, path.join(linkedDir, 'nested/other.blend'), { workDir: work })).toThrow(
        '越出',
      );
      expect(fs.existsSync(path.join(outside, 'nested'))).toBe(false);
    }
    expect(fs.readFileSync(external, 'utf8')).toBe('external');
  });

  it('rejects corrupt snapshots and checkpoint-store symlink redirection', () => {
    const work = tempDir();
    const blend = path.join(work, 'scene.blend');
    fs.writeFileSync(blend, 'version one');
    const saved = saveCheckpoint(blend, { workDir: work });
    const root = path.join(work, '.onset-blender-checkpoints');
    const object = path.join(root, 'objects', `${saved.sha256}.blend`);
    fs.chmodSync(object, 0o644);
    fs.writeFileSync(object, 'corrupt');
    fs.writeFileSync(blend, 'current');
    expect(() => restoreCheckpoint(saved.id, blend, { workDir: work })).toThrow('损坏');
    expect(fs.readFileSync(blend, 'utf8')).toBe('current');
    fs.rmSync(root, { recursive: true, force: true });
    if (process.platform !== 'win32') {
      const outside = tempDir();
      fs.symlinkSync(outside, root);
      expect(() => listCheckpoints({ workDir: work })).toThrow('符号链接');
      expect(fs.existsSync(path.join(outside, 'manifest.json'))).toBe(false);
    }
  });

  it('keeps empty and missing stores total', () => {
    const work = path.join(tempDir(), 'not-created');
    expect(listCheckpoints({ workDir: work })).toEqual([]);
    expect(pruneCheckpoints({ workDir: work, keep: 0 })).toEqual([]);
  });
});
