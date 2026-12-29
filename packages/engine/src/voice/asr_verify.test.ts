import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadAsrEvidence, loadSynthesisReportChunks, verifyPronunciation } from './asr_verify';
import { parsePronunciationDictionary } from './pronunciation';

const tempDirs: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-asr-verify-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('ASR pronunciation spot-check', () => {
  const dict = parsePronunciationDictionary({
    Code2Video: 'code to video',
    光栅化: '光山化',
  });

  const chunks = [
    { chunk_index: 1, displayText: '今天我们介绍Code2Video。', startSeconds: 0, endSeconds: 3 },
    { chunk_index: 2, displayText: '第一步是讲光栅化原理。效果非常清晰。', startSeconds: 3.65, endSeconds: 7.5 },
  ];

  it('passes when ASR transcript contains either expected spoken form or display term', () => {
    const report = verifyPronunciation({
      chunks,
      dictionary: dict,
      asrItems: [
        { text: 'code', start: 1.0, end: 1.3 },
        { text: 'to', start: 1.3, end: 1.5 },
        { text: 'video', start: 1.5, end: 1.9 },
        { text: '光', start: 4.5, end: 4.7 },
        { text: '栅', start: 4.7, end: 4.9 },
        { text: '化', start: 4.9, end: 5.1 },
      ],
    });
    expect(report.ok).toBe(true);
    expect(report.checked_occurrences).toBe(2);
    expect(report.matched_occurrences).toBe(2);
    expect(report.flagged_count).toBe(0);
  });

  it('flags missing or misread proper nouns with chunk index, sentence index, timestamp, and re-synth hint', () => {
    const report = verifyPronunciation({
      chunks,
      dictionary: dict,
      asrItems: [
        { text: 'code', start: 1.0, end: 1.3 },
        { text: 'two', start: 1.3, end: 1.5 },
        { text: 'vid', start: 1.5, end: 1.9 },
        { text: '光', start: 4.5, end: 4.7 },
        { text: '山', start: 4.7, end: 4.9 },
        { text: '化', start: 4.9, end: 5.1 },
      ],
    });
    expect(report.ok).toBe(false);
    expect(report.flagged_count).toBe(1);
    expect(report.flagged_chunks).toEqual([1]);
    expect(report.flags[0]).toMatchObject({
      term: 'Code2Video',
      expected_spoken: 'code to video',
      chunk_index: 1,
      sentence_index: 1,
      start_seconds: 0,
      end_seconds: 3,
      reason: 'term_missing_or_mismatched',
    });
    expect(report.flags[0]!.suggestion).toContain('--re-synth-chunk 1');
  });

  it('flags align-report irregular replacement/omission entries and loads FunASR/SRT/report files', () => {
    const dir = makeTmp();
    const reportPath = path.join(dir, 'report.json');
    fs.writeFileSync(
      reportPath,
      JSON.stringify({
        schema: 1,
        segments: [
          { text: '今天介绍Code2Video。', start_seconds: 0, duration_seconds: 3 },
          { text: '这里讲光栅化。', spoken_text: '这里讲光山化。', start_seconds: 3.65, duration_seconds: 3.0 },
        ],
      }),
    );
    const loadedChunks = loadSynthesisReportChunks(reportPath);
    expect(loadedChunks[1]).toMatchObject({ chunk_index: 2, spokenText: '这里讲光山化。', endSeconds: 6.65 });

    const alignReportFile = path.join(dir, 'align-report.json');
    fs.writeFileSync(
      alignReportFile,
      JSON.stringify({
        irregular: [{ label: 'replacement', script: '光栅', heard: '光渣', start_ms: 4200, end_ms: 4600 }],
      }),
    );
    const loadedIrr = loadAsrEvidence(alignReportFile);
    expect(loadedIrr.irregular).toHaveLength(1);

    const flagged = verifyPronunciation({
      chunks: loadedChunks,
      dictionary: dict,
      alignIrregular: loadedIrr.irregular,
    });
    expect(flagged.ok).toBe(false);
    expect(flagged.flags[0]).toMatchObject({
      term: '光栅化',
      chunk_index: 2,
      sentence_index: 2,
      start_seconds: 4.2,
      end_seconds: 4.6,
      reason: 'alignment_irregular',
      observed_asr: '光渣',
    });

    const funasrFile = path.join(dir, 'funasr.json');
    fs.writeFileSync(
      funasrFile,
      JSON.stringify([
        {
          text: '光 山 化',
          timestamp: [
            [4200, 4400],
            [4400, 4600],
            [4600, 4800],
          ],
        },
      ]),
    );
    expect(loadAsrEvidence(funasrFile).items).toHaveLength(3);

    const srtFile = path.join(dir, 'voice.srt');
    fs.writeFileSync(srtFile, '1\n00:00:04,000 --> 00:00:06,000\n光山化\n');
    expect(loadAsrEvidence(srtFile).items[0]).toMatchObject({ text: '光山化', start: 4, end: 6 });
  });
});
