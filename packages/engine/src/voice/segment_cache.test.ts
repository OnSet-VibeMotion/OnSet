import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { restoreSegment, saveSegment, segmentCacheEntry } from './segment_cache';

it('reuses only the exact voice, reference bytes, text, and parameters', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-segment-cache-'));
  try {
    const ref = path.join(root, 'ref.wav');
    const args = ['--output_path', root, '--ref_text', '参考', '--temperature', '0.9'];
    fs.writeFileSync(ref, 'reference audio');
    const key = (text = '你好', voice = 'A', parameters = args) =>
      segmentCacheEntry(path.join(root, 'voice.wav'), text, voice, ref, parameters)!;
    const source = path.join(root, 'raw.wav');
    const dest = path.join(root, 'restored.wav');
    fs.writeFileSync(source, 'validated audio');
    const entry = key();
    saveSegment(entry, source);
    expect(restoreSegment(entry, dest)).toBe(true);
    expect(fs.readFileSync(dest, 'utf8')).toBe('validated audio');
    expect(restoreSegment(entry, dest)).toBe(false);
    expect(key('你好。')).not.toBe(entry);
    expect(key('你好', 'B')).not.toBe(entry);
    expect(key('你好', 'A', [...args.slice(0, -1), '0.8'])).not.toBe(entry);
    fs.writeFileSync(ref, 'changed');
    expect(key()).not.toBe(entry);
    fs.writeFileSync(path.join(entry, 'raw.wav'), 'corrupt');
    expect(restoreSegment(entry, dest + '.other')).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
