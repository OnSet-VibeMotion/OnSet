import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ActivityNotFoundError,
  ActivityPathError,
  activityDir,
  computeUnifiedDiff,
  getActivityDiff,
  listActivities,
  MAX_SNAPSHOT_BYTES,
  recordActivity,
  rollbackActivity,
} from './index';

const temps: string[] = [];

function makeProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-activity-'));
  temps.push(dir);
  return dir;
}

function writeRel(root: string, rel: string, content: string | Buffer): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

afterEach(() => {
  while (temps.length > 0) {
    fs.rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe('activity ledger & storage safety', () => {
  it('records content-addressed blobs under .onset/activity and lists newest-first with limit', () => {
    const root = makeProject();
    writeRel(root, 'scenes/scene-001/prompt.md', 'line 1\nline 2\n');

    const first = recordActivity(root, {
      actor: 'orchestrator',
      action: 'create_prompt',
      summary: '创建镜头 1 提示词',
      files: ['scenes/scene-001/prompt.md'],
    });

    expect(first.files).toHaveLength(1);
    expect(first.files[0]).toMatchObject({
      path: 'scenes/scene-001/prompt.md',
      status: 'added',
      linesAdded: 2,
      linesRemoved: 0,
    });
    expect(first.files[0].afterSha).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.existsSync(path.join(activityDir(root), 'manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(activityDir(root), 'blobs', first.files[0].afterSha!))).toBe(true);

    writeRel(root, 'scenes/scene-001/prompt.md', 'line 1\nline 2 updated\nline 3\n');
    const second = recordActivity(root, {
      actor: 'renderer',
      action: 'edit_prompt',
      summary: '微调镜头 1 提示词',
      files: ['scenes/scene-001/prompt.md'],
    });

    expect(second.files[0]).toMatchObject({
      path: 'scenes/scene-001/prompt.md',
      status: 'modified',
      beforeSha: first.files[0].afterSha,
      linesAdded: 2,
      linesRemoved: 1,
    });

    const all = listActivities(root);
    expect(all.map((e) => e.id)).toEqual([second.id, first.id]);
    expect(all[0].canRollback).toBe(true);

    const limited = listActivities(root, { limit: 1 });
    expect(limited).toHaveLength(1);
    expect(limited[0].id).toBe(second.id);
  });

  it('rejects escaping paths, absolute paths, ledger self-paths, and outside symlinks', () => {
    const root = makeProject();
    const outside = makeProject();
    writeRel(outside, 'secret.txt', 'top secret');

    expect(() =>
      recordActivity(root, {
        actor: 'agent',
        action: 'edit',
        summary: 'traversal',
        files: ['../secret.txt'],
      }),
    ).toThrow(ActivityPathError);

    expect(() =>
      recordActivity(root, {
        actor: 'agent',
        action: 'edit',
        summary: 'abs',
        files: [path.join(outside, 'secret.txt')],
      }),
    ).toThrow(ActivityPathError);

    expect(() =>
      recordActivity(root, {
        actor: 'agent',
        action: 'edit',
        summary: 'self',
        files: ['.onset/activity/manifest.json'],
      }),
    ).toThrow(ActivityPathError);

    if (process.platform !== 'win32') {
      fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'escape-file.txt'));
      expect(() =>
        recordActivity(root, {
          actor: 'agent',
          action: 'edit',
          summary: 'symlink file',
          files: ['escape-file.txt'],
        }),
      ).toThrow(ActivityPathError);

      fs.symlinkSync(outside, path.join(root, 'escape-dir'));
      expect(() =>
        recordActivity(root, {
          actor: 'agent',
          action: 'edit',
          summary: 'symlink parent',
          files: ['escape-dir/secret.txt'],
        }),
      ).toThrow(ActivityPathError);
    }
  });

  it('marks binary and oversized files safely without crashing or storing blobs', () => {
    const root = makeProject();
    writeRel(root, 'assets/clip.bin', Buffer.from([0x00, 0x01, 0x02, 0xff]));
    writeRel(root, 'assets/huge.txt', Buffer.alloc(MAX_SNAPSHOT_BYTES + 16, 0x61));

    const entry = recordActivity(root, {
      actor: 'agent',
      action: 'asset_sync',
      summary: '同步媒体与超大文本',
      files: ['assets/clip.bin', 'assets/huge.txt'],
    });

    expect(entry.files[0]).toMatchObject({
      path: 'assets/clip.bin',
      binary: true,
      skippedReason: 'binary',
      linesAdded: 0,
      linesRemoved: 0,
    });
    expect(entry.files[0].afterSha).toBeUndefined();

    expect(entry.files[1]).toMatchObject({
      path: 'assets/huge.txt',
      oversized: true,
      skippedReason: 'oversized',
      linesAdded: 0,
      linesRemoved: 0,
    });
    expect(entry.files[1].afterSha).toBeUndefined();

    const listed = listActivities(root);
    expect(listed[0].canRollback).toBe(false);

    const diff = getActivityDiff(root, entry.id);
    expect(diff.files[0].binary).toBe(true);
    expect(diff.files[0].hunks).toEqual([]);
    expect(diff.files[1].oversized).toBe(true);
    expect(diff.files[1].hunks).toEqual([]);
  });
});

describe('pure-TS bounded unified diff', () => {
  it('computes unified hunks for added, modified, and deleted text files', () => {
    const added = computeUnifiedDiff(null, 'alpha\nbeta\n', 'new.txt');
    expect(added.status).toBe('added');
    expect(added.linesAdded).toBe(2);
    expect(added.linesRemoved).toBe(0);
    expect(added.unified).toContain('--- /dev/null');
    expect(added.unified).toContain('+++ b/new.txt');
    expect(added.hunks[0].lines.map((l) => `${l.prefix}${l.content}`)).toEqual(['+alpha', '+beta']);

    const modified = computeUnifiedDiff('a\nb\nc\nd\ne\nf\ng\n', 'a\nb\nC\nd\ne\nf\ng\nh\n', 'edit.txt', {
      contextLines: 1,
    });
    expect(modified.status).toBe('modified');
    expect(modified.linesAdded).toBe(2);
    expect(modified.linesRemoved).toBe(1);
    expect(modified.hunks.length).toBe(2);
    expect(modified.hunks[0].lines.map((l) => `${l.prefix}${l.content}`)).toEqual([' b', '-c', '+C', ' d']);
    expect(modified.hunks[1].lines.map((l) => `${l.prefix}${l.content}`)).toEqual([' g', '+h']);

    const deleted = computeUnifiedDiff('old1\nold2\n', null, 'gone.txt');
    expect(deleted.status).toBe('deleted');
    expect(deleted.linesAdded).toBe(0);
    expect(deleted.linesRemoved).toBe(2);
    expect(deleted.unified).toContain('--- a/gone.txt');
    expect(deleted.unified).toContain('+++ /dev/null');
  });

  it('truncates huge diffs cleanly at maxLines while preserving accurate line counts', () => {
    const before = Array.from({ length: 800 }, (_, i) => `old-line-${i}`).join('\n') + '\n';
    const after = Array.from({ length: 800 }, (_, i) => `new-line-${i}`).join('\n') + '\n';

    const res = computeUnifiedDiff(before, after, 'big.html', { maxLines: 25 });
    expect(res.truncated).toBe(true);
    expect(res.linesAdded).toBe(800);
    expect(res.linesRemoved).toBe(800);
    const totalEmitted = res.hunks.reduce((sum, h) => sum + h.lines.length, 0);
    expect(totalEmitted).toBe(25);
    expect(res.unified).toContain('... (diff truncated)');
  });
});

describe('atomic rollback, conflict detection, and reversibility', () => {
  it('rolls back added, modified, and deleted files and records an auditable reversible rollback entry', () => {
    const root = makeProject();
    writeRel(root, 'keep.md', 'v1\n');
    writeRel(root, 'remove-me.md', 'goodbye\n');

    const step = recordActivity(root, {
      actor: 'orchestrator',
      action: 'batch_edit',
      summary: '批量更新脚本与分镜',
      files: [
        { path: 'added.md', status: 'added', beforeContent: null, afterContent: 'brand new\n' },
        { path: 'keep.md', status: 'modified', beforeContent: 'v1\n', afterContent: 'v2\n' },
        { path: 'remove-me.md', status: 'deleted', beforeContent: 'goodbye\n', afterContent: null },
      ],
    });
    writeRel(root, 'added.md', 'brand new\n');
    writeRel(root, 'keep.md', 'v2\n');
    fs.rmSync(path.join(root, 'remove-me.md'));

    const rb = rollbackActivity(root, step.id);
    expect(rb.ok).toBe(true);
    expect(rb.conflict).toBe(false);
    expect(rb.conflictedFiles).toEqual([]);
    expect(rb.rollbackEntry?.action).toBe('rollback');
    expect(rb.rollbackEntry?.revertedEntryId).toBe(step.id);

    expect(fs.existsSync(path.join(root, 'added.md'))).toBe(false);
    expect(fs.readFileSync(path.join(root, 'keep.md'), 'utf8')).toBe('v1\n');
    expect(fs.readFileSync(path.join(root, 'remove-me.md'), 'utf8')).toBe('goodbye\n');

    const listAfterRollback = listActivities(root);
    const origItem = listAfterRollback.find((e) => e.id === step.id)!;
    const rbItem = listAfterRollback.find((e) => e.id === rb.rollbackEntry!.id)!;
    expect(origItem.revertedBy).toBe(rb.rollbackEntry!.id);
    expect(origItem.canRollback).toBe(false);
    expect(rbItem.canRollback).toBe(true);

    // 撤回「撤回条目」本身：应当精确恢复回 v2 与 added.md，并删掉 remove-me.md。
    const redo = rollbackActivity(root, rb.rollbackEntry!.id);
    expect(redo.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, 'added.md'), 'utf8')).toBe('brand new\n');
    expect(fs.readFileSync(path.join(root, 'keep.md'), 'utf8')).toBe('v2\n');
    expect(fs.existsSync(path.join(root, 'remove-me.md'))).toBe(false);
  });

  it('detects external modifications and blocks rollback until force: true is passed', () => {
    const root = makeProject();
    writeRel(root, 'scene.json', '{"v":1}\n');
    const step = recordActivity(root, {
      actor: 'renderer',
      action: 'update_scene',
      summary: '更新镜头参数',
      files: [{ path: 'scene.json', status: 'modified', beforeContent: '{"v":1}\n', afterContent: '{"v":2}\n' }],
    });
    writeRel(root, 'scene.json', '{"v":2}\n');

    // 外部改动
    writeRel(root, 'scene.json', '{"v":999}\n');

    const conflictRes = rollbackActivity(root, step.id);
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.conflict).toBe(true);
    expect(conflictRes.conflictedFiles).toEqual(['scene.json']);
    expect(fs.readFileSync(path.join(root, 'scene.json'), 'utf8')).toBe('{"v":999}\n');
    expect(listActivities(root)).toHaveLength(1);

    const forcedRes = rollbackActivity(root, step.id, { force: true });
    expect(forcedRes.ok).toBe(true);
    expect(forcedRes.conflict).toBe(false);
    expect(fs.readFileSync(path.join(root, 'scene.json'), 'utf8')).toBe('{"v":1}\n');
    expect(listActivities(root)).toHaveLength(2);

    expect(() => getActivityDiff(root, 'missing-id')).toThrow(ActivityNotFoundError);
    expect(() => rollbackActivity(root, 'missing-id')).toThrow(ActivityNotFoundError);
  });
});
