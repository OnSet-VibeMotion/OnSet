import { describe, expect, it } from 'vitest';
import * as voicecheck from '../voicecheck';
import {
  applyPronunciationToScript,
  build,
  DefaultChunkTargetSeconds,
  findQuietSplitPoints,
  mergeChunkAlignments,
  parsePcm16Wav,
  parseScript,
  partitionTextForChunks,
  shouldAutoChunk,
  slicePcm16Wav,
  tokenize,
} from './index';

function buildSineWithSilencesWav(
  sampleRate: number,
  segments: Array<{ durationSec: number; active: boolean; freq?: number }>,
): Buffer {
  const totalSamples = segments.reduce((acc, seg) => acc + Math.round(seg.durationSec * sampleRate), 0);
  const data = Buffer.alloc(totalSamples * 2);
  let cursor = 0;
  for (const seg of segments) {
    const count = Math.round(seg.durationSec * sampleRate);
    if (seg.active) {
      const freq = seg.freq ?? 440;
      for (let i = 0; i < count; i++) {
        const amp = Math.round(Math.sin((2 * Math.PI * freq * (cursor + i)) / sampleRate) * 18000);
        data.writeInt16LE(amp, (cursor + i) * 2);
      }
    }
    cursor += count;
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

describe('pure-Node PCM silence split and chunked alignment', () => {
  it('parses PCM16 WAV headers and rejects non-WAV bytes', () => {
    const wav = buildSineWithSilencesWav(16000, [{ durationSec: 1.5, active: true }]);
    const info = parsePcm16Wav(wav);
    expect(info).toMatchObject({ sampleRate: 16000, channels: 1, bitsPerSample: 16, totalSamples: 24000 });
    expect(parsePcm16Wav(Buffer.from('not a wav file at all'))).toBeNull();
  });

  it('splits 54s audio inside silence valleys within 15–28s with zero sample loss', () => {
    const wav = buildSineWithSilencesWav(16000, [
      { durationSec: 21.0, active: true },
      { durationSec: 0.6, active: false }, // valley centered at 21.3s
      { durationSec: 19.0, active: true },
      { durationSec: 0.6, active: false }, // valley centered at 40.9s
      { durationSec: 12.8, active: true },
    ]);
    const info = parsePcm16Wav(wav)!;
    const slices = findQuietSplitPoints(wav, info, { targetSeconds: DefaultChunkTargetSeconds });
    expect(slices.length).toBeGreaterThanOrEqual(2);
    expect(slices[0]!.startSample).toBe(0);
    expect(slices.at(-1)!.endSample).toBe(info.totalSamples);
    for (let i = 1; i < slices.length; i++) {
      expect(slices[i]!.startSample).toBe(slices[i - 1]!.endSample);
    }
    // 第一切点必须落在 21.0..21.6s 静音谷值内（远离语音）。
    expect(slices[0]!.endSeconds).toBeGreaterThanOrEqual(21.0);
    expect(slices[0]!.endSeconds).toBeLessThanOrEqual(21.6);
    expect(slices[0]!.splitSilenceMs).toBeGreaterThanOrEqual(500);
    expect(slices[0]!.durationSeconds).toBeGreaterThanOrEqual(15);
    expect(slices[0]!.durationSeconds).toBeLessThanOrEqual(28);

    // 验证按采样切片保留完全一致的 PCM 字节与采样数。
    const part = slicePcm16Wav(wav, info, slices[0]!.startSample, slices[0]!.endSample);
    const partInfo = parsePcm16Wav(part)!;
    expect(partInfo.totalSamples).toBe(slices[0]!.endSample - slices[0]!.startSample);
    expect(part.subarray(44)).toEqual(
      wav.subarray(
        info.dataOffset + slices[0]!.startSample * info.blockAlign,
        info.dataOffset + slices[0]!.endSample * info.blockAlign,
      ),
    );
  });

  it('falls back to lowest-RMS point on continuous speech without throwing', () => {
    const wav = buildSineWithSilencesWav(16000, [{ durationSec: 50, active: true }]);
    const info = parsePcm16Wav(wav)!;
    const slices = findQuietSplitPoints(wav, info, { targetSeconds: 22 });
    expect(slices.length).toBeGreaterThanOrEqual(2);
    expect(slices[0]!.durationSeconds).toBeGreaterThanOrEqual(15);
    expect(slices[0]!.durationSeconds).toBeLessThanOrEqual(28);
    expect(slices.at(-1)!.endSample).toBe(info.totalSamples);
  });

  it('controls auto-chunk trigger according to mode and threshold', () => {
    expect(shouldAutoChunk(30, 'auto', 22, 45)).toBe(false);
    expect(shouldAutoChunk(46, 'auto', 22, 45)).toBe(true);
    expect(shouldAutoChunk(30, 'on', 22, 45)).toBe(true);
    expect(shouldAutoChunk(120, 'off', 22, 45)).toBe(false);
  });

  it('partitions script sentences proportionally to speech duration without losing tokens', () => {
    const wav = buildSineWithSilencesWav(16000, [
      { durationSec: 20, active: true },
      { durationSec: 0.6, active: false },
      { durationSec: 20, active: true },
    ]);
    const info = parsePcm16Wav(wav)!;
    const slices = findQuietSplitPoints(wav, info, { targetSeconds: 22 });
    const text = '第一句讲背景。第二句讲目标。第三句讲方案。第四句讲效果。';
    const partitioned = partitionTextForChunks(text, slices);
    expect(partitioned.slices).toHaveLength(2);
    const mergedTokens = tokenize(partitioned.texts.join('\n')).map((t) => t.norm);
    const origTokens = tokenize(text).map((t) => t.norm);
    expect(mergedTokens).toEqual(origTokens);
  });

  it('merges chunk timestamps by exact sample offset, deduplicates boundary overlap, and passes voicecheck', () => {
    const merged = mergeChunkAlignments([
      {
        chunkIndex: 0,
        startSample: 0,
        endSample: 20000,
        sampleRate: 16000,
        items: [
          { text: '你', start: 0.0, end: 0.5 },
          { text: '好', start: 0.5, end: 1.0 },
        ],
      },
      {
        chunkIndex: 1,
        startSample: 19920, // 1.245s（模拟微小边界重叠）
        endSample: 40000,
        sampleRate: 16000,
        items: [
          { text: '好', start: -0.26, end: 0.0 }, // 去重：与上一段结尾「好」在 0.08s 窗内
          { text: '世', start: 0.0, end: 0.5 },
          { text: '界', start: 0.5, end: 1.0 },
        ],
      },
    ]);
    expect(merged.deduplicated).toBe(1);
    expect(merged.items.map((i) => i.text)).toEqual(['你', '好', '世', '界']);
    expect(merged.items[2]!.start).toBeCloseTo(1.245, 3);
    expect(merged.items[3]!.end).toBeCloseTo(2.245, 3);

    // 端到端喂给 align.build + voicecheck.check，验证中位起点偏差 ≈ 0ms。
    const script = parseScript('你好。世界。');
    const built = build(
      script,
      merged.items.map((item) => ({ ...item, segment: 0 })),
      { fps: 30 },
    );
    expect(built.report.ok).toBe(true);
    const speech = [
      { start: 0.0, end: 1.0 },
      { start: 1.245, end: 2.245 },
    ];
    const cues = built.cues.map((c) => ({
      index: c.index,
      start_seconds: c.startMs / 1000,
      end_seconds: c.endMs / 1000,
      text: c.text,
    }));
    const check = voicecheck.check(cues, speech, -35);
    expect(check.ok).toBe(true);
    expect(Math.abs(check.median_start_delta ?? 1)).toBeLessThanOrEqual(0.01);
  });

  it('applies pronunciation dict only to spoken side while keeping display captions and phrase indices intact', () => {
    const raw = parseScript('使用 @{prod}Code2Video@{/prod} 实现光栅化，跳过 MyCode2VideoApp。');
    const applied = applyPronunciationToScript(raw, [
      { display: 'Code2Video', spoken: 'code to video' },
      { display: '光栅化', spoken: '光山化' },
    ]);
    expect(applied.alignText()).toBe('使用 code to video 实现光山化，跳过 MyCode2VideoApp。\n');
    expect(applied.displayText(applied.phrases[0]!.startPiece, applied.phrases[0]!.endPiece)).toBe('Code2Video');
    expect(applied.pieces.length).toBe(raw.pieces.length);
  });
});
