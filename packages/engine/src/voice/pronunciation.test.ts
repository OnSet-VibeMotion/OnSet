import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyPronunciation,
  DefaultPronunciationFile,
  discoverPronunciationDictionary,
  parsePronunciationDictionary,
} from './pronunciation';

const tempDirs: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-pron-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('pronunciation dictionary', () => {
  it('parses simple map, structured rule array, and wrapper object schemas', () => {
    const mapDict = parsePronunciationDictionary({
      Code2Video: 'code to video',
      光栅化: '光山化',
      normalize_mixed_pauses: true,
    });
    expect(mapDict.normalize_mixed_pauses).toBe(true);
    expect(mapDict.entries).toHaveLength(2);

    const arrDict = parsePronunciationDictionary([
      { display: 'Code2Video', spoken: 'code to video', case_sensitive: true, word_boundary: true },
    ]);
    expect(arrDict.entries[0]).toMatchObject({ display: 'Code2Video', case_sensitive: true, word_boundary: true });

    const wrapDict = parsePronunciationDictionary({
      normalize_mixed_pauses: true,
      entries: [{ display: 'AI', spoken: 'A I' }],
      dictionary: { 光栅化: '光山化' },
    });
    expect(wrapDict.entries).toHaveLength(2);

    expect(() => parsePronunciationDictionary({ bad: 123 })).toThrow(/字符串/);
    expect(() => parsePronunciationDictionary([{ display: '', spoken: 'x' }])).toThrow(/display/);
  });

  it('respects case sensitivity, ASCII word boundaries, and longest-match-first non-overlapping passes', () => {
    const dict = parsePronunciationDictionary([
      { display: 'Code2Video', spoken: 'code to video' },
      { display: 'Code2Video Pro', spoken: 'code to video pro' },
      { display: 'AI', spoken: 'A I', case_sensitive: true, word_boundary: true },
      { display: '光栅化', spoken: '光山化' },
    ]);

    const res = applyPronunciation(
      '使用Code2Video Pro和Code2Video渲染，跳过MyCode2VideoApp与training里的ai，保留AI光栅化。',
      dict,
    );
    expect(res.displayText).toContain('Code2Video Pro');
    expect(res.displayText).toContain('光栅化');
    expect(res.spokenText).toBe(
      '使用code to video pro和code to video渲染，跳过MyCode2VideoApp与training里的ai，保留A I光山化。',
    );
    expect(res.applied.find((item) => item.display === 'Code2Video Pro')?.count).toBe(1);
    expect(res.applied.find((item) => item.display === 'Code2Video')?.count).toBe(1);
    expect(res.applied.find((item) => item.display === 'AI')?.count).toBe(1);
    expect(res.applied.find((item) => item.display === '光栅化')?.count).toBe(1);
  });

  it('normalizes awkward wrapper punctuation and spaces around mixed CN/EN proper nouns only when enabled', () => {
    const input = '今天聊「Code2Video」、 以及、 「光栅化」 原理。';
    const disabled = parsePronunciationDictionary({ Code2Video: 'code to video', 光栅化: '光山化' });
    const unchanged = applyPronunciation(input, disabled);
    expect(unchanged.spokenText).toBe('今天聊「code to video」、 以及、 「光山化」 原理。');

    const enabled = parsePronunciationDictionary({
      normalize_mixed_pauses: true,
      dictionary: { Code2Video: 'code to video', 光栅化: '光山化' },
    });
    const cleaned = applyPronunciation(input, enabled);
    expect(cleaned.spokenText).toBe('今天聊code to video、以及、光山化原理。');
    expect(cleaned.displayText).toBe(input);
  });

  it('auto-discovers project root pronunciation.json and supports explicit override', () => {
    const root = makeTmp();
    expect(discoverPronunciationDictionary(root)).toBeNull();

    fs.writeFileSync(path.join(root, DefaultPronunciationFile), JSON.stringify({ 光栅化: '光山化' }));
    const auto = discoverPronunciationDictionary(root);
    expect(auto?.entries[0]).toMatchObject({ display: '光栅化', spoken: '光山化' });

    const custom = path.join(root, 'custom-dict.json');
    fs.writeFileSync(custom, JSON.stringify({ Code2Video: 'code to video' }));
    const explicit = discoverPronunciationDictionary(root, custom);
    expect(explicit?.entries[0]).toMatchObject({ display: 'Code2Video', spoken: 'code to video' });

    expect(() => discoverPronunciationDictionary(root, 'missing.json')).toThrow(/发音词典/);
  });
});
