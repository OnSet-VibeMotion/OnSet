import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeChunkCacheKey,
  parseChunkIndexSelection,
  planSynthesisChunks,
  readCachedChunk,
  splitLongSentenceParts,
  writeCachedChunk,
} from './chunk_cache';
import { runVoice } from './runner';
import { synthesize } from './synthesis';
import { DefaultStitchFadeMs, encodePcm16Wav, parseStitchWav, stitchPcm16Wavs } from './wav_stitch';

function makeSineWav(sampleRate: number, channels: number, durationSec: number, freq = 440): Buffer {
  const totalSamples = Math.round(sampleRate * durationSec);
  const samples = new Int16Array(totalSamples * channels);
  for (let i = 0; i < totalSamples; i++) {
    const value = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 20000);
    for (let ch = 0; ch < channels; ch++) samples[i * channels + ch] = value;
  }
  return encodePcm16Wav(sampleRate, channels, samples);
}

vi.mock('./runner', () => ({ runVoice: vi.fn() }));
vi.mock('./design', () => ({ designStatus: () => ({ ready: true }) }));
vi.mock('../toolinstall', () => ({ modelReady: vi.fn(() => true), modelDir: () => '/prepared/model' }));
vi.mock('../mediaprobe', () => ({
  newToolchain: () => ({
    transcode: async (file: string, args: string[]) => {
      if (args.includes('-f') && args.includes('lavfi')) {
        const trim = args.find((a) => a.startsWith('atrim=end_sample=')) ?? '';
        const count = Number(trim.split('=')[1] ?? 0);
        fs.writeFileSync(file, encodePcm16Wav(48000, 2, new Int16Array(Math.max(1, count) * 2)));
        return;
      }
      fs.writeFileSync(file, makeSineWav(48000, 2, 0.25));
    },
    probe: (file: string) => {
      const parsed = parseStitchWav(fs.readFileSync(file));
      return {
        duration_seconds: parsed ? parsed.totalSamples / parsed.sampleRate : 0.25,
        audio: { sample_rate: parsed?.sampleRate ?? 48000, channels: parsed?.channels ?? 2 },
      };
    },
  }),
}));

const mockedRunVoice = vi.mocked(runVoice);
let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-chunk-cache-'));
  mockedRunVoice.mockReset();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('chunking, resumable cache, and anti-click PCM stitching', () => {
  it('splits long Breeze paragraphs on sentence/clause boundaries without losing any characters', () => {
    const longPara = '这是第一句很长的测试讲解内容，包含很多技术细节。'.repeat(12);
    const parts = splitLongSentenceParts(longPara, 120);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.join('')).toBe(longPara);
    expect(parts.every((p) => [...p].length <= 120)).toBe(true);

    const chunks = planSynthesisChunks('breeze', longPara, {
      paragraphPauseMs: 0,
      chapterPauseMs: 0,
      ssml: false,
    });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map((c) => c.displayText).join('')).toBe(longPara);
    expect(chunks[0]!.index).toBe(1);
    expect(chunks.at(-1)!.index).toBe(chunks.length);
  });

  it('produces deterministic SHA-256 cache keys and invalidates on any synthesis parameter change', () => {
    const base = { provider: 'breeze', model: 'repo@abc', voice: '老周', spokenText: '你好。', instruction: '平静' };
    const k1 = computeChunkCacheKey(base);
    const k2 = computeChunkCacheKey({ ...base });
    expect(k1).toBe(k2);
    expect(computeChunkCacheKey({ ...base, spokenText: '您好。' })).not.toBe(k1);
    expect(computeChunkCacheKey({ ...base, voice: '小明' })).not.toBe(k1);
    expect(computeChunkCacheKey({ ...base, instruction: '激动' })).not.toBe(k1);
    expect(computeChunkCacheKey({ ...base, refAudioSha256: 'deadbeef' })).not.toBe(k1);
  });

  it('resumes interrupted synthesis from atomic cache, handles targeted re-synth, and detects corruption', async () => {
    const cacheDir = path.join(root, 'cache');
    const text = '第一段。\n第二段。\n第三段。\n第四段。';
    let calls = 0;
    let failOnThird = true;
    mockedRunVoice.mockImplementation(async (_cmd, args) => {
      calls++;
      const out = args[args.indexOf('--write-media') + 1]!;
      const txtFile = args[args.indexOf('-f') + 1]!;
      const txt = fs.readFileSync(txtFile, 'utf8');
      if (failOnThird && txt.includes('第三段')) throw new Error('network dropped mid-run');
      fs.writeFileSync(out, makeSineWav(48000, 2, 0.25));
      return '{}';
    });

    // 首次合成在第 3 段失败，前 2 段已原子落盘到缓存。
    await expect(
      synthesize({
        provider: 'edge',
        text,
        voice: 'zh-CN-YunxiNeural',
        output: path.join(root, 'take1.wav'),
        cacheDir,
        env: {},
      }),
    ).rejects.toThrow('network dropped');
    expect(calls).toBe(3);

    // 续传：前 2 段直接命中缓存，只合成第 3、4 段。
    failOnThird = false;
    calls = 0;
    const resumed = await synthesize({
      provider: 'edge',
      text,
      voice: 'zh-CN-YunxiNeural',
      output: path.join(root, 'take2.wav'),
      cacheDir,
      env: {},
    });
    expect(calls).toBe(2);
    expect(resumed.chunks_total).toBe(4);
    expect(resumed.chunks_cached).toBe(2);
    expect(resumed.chunks_synthesized).toBe(2);
    const report2 = JSON.parse(fs.readFileSync(resumed.report, 'utf8'));
    expect(report2.segments.map((s: { cached?: boolean }) => Boolean(s.cached))).toEqual([true, true, false, false]);

    // 定向重合成第 2 块：其余 1/3/4 全部走缓存。
    calls = 0;
    const patched = await synthesize({
      provider: 'edge',
      text,
      voice: 'zh-CN-YunxiNeural',
      output: path.join(root, 'take3.wav'),
      cacheDir,
      reSynthChunks: [2],
      env: {},
    });
    expect(calls).toBe(1);
    expect(patched.chunks_cached).toBe(3);
    expect(patched.chunks_synthesized).toBe(1);

    // noCache=true 忽略读取缓存并全量重合成 4 段。
    calls = 0;
    await synthesize({
      provider: 'edge',
      text,
      voice: 'zh-CN-YunxiNeural',
      output: path.join(root, 'take4.wav'),
      cacheDir,
      noCache: true,
      env: {},
    });
    expect(calls).toBe(4);

    // 缓存文件被篡改时校验 SHA-256 失败并返回 null。
    const tmpWav = path.join(root, 'unit.wav');
    fs.writeFileSync(tmpWav, makeSineWav(48000, 2, 0.2));
    writeCachedChunk(cacheDir, 'unit-key', tmpWav, { duration_seconds: 0.2 });
    expect(readCachedChunk(cacheDir, 'unit-key')).not.toBeNull();
    fs.writeFileSync(path.join(cacheDir, 'unit-key.wav'), 'corrupted');
    expect(readCachedChunk(cacheDir, 'unit-key')).toBeNull();

    expect([...parseChunkIndexSelection(['2, 4', 2])]).toEqual([2, 4]);
    expect(() => parseChunkIndexSelection(['0'])).toThrow(/无效的分块编号/);
  });

  it('stitches 48kHz stereo PCM16 WAVs with 18ms anti-click boundary fade and optional crossfade', () => {
    const a = path.join(root, 'a.wav');
    const b = path.join(root, 'b.wav');
    fs.writeFileSync(a, makeSineWav(48000, 2, 0.5, 440));
    fs.writeFileSync(b, makeSineWav(48000, 2, 0.5, 520));

    // 带段间 200ms 停顿 + 默认 18ms 余弦淡出/淡入。
    const out1 = path.join(root, 'stitched.wav');
    const res1 = stitchPcm16Wavs(
      [
        { wavPath: a, pauseAfterMs: 200 },
        { wavPath: b, pauseAfterMs: 0 },
      ],
      out1,
      { fadeMs: DefaultStitchFadeMs },
    );
    expect(res1.sampleRate).toBe(48000);
    expect(res1.channels).toBe(2);
    expect(res1.durationSeconds).toBeCloseTo(1.2, 4);
    const parsed1 = parseStitchWav(fs.readFileSync(out1))!;
    const aEndSample = Math.round(0.5 * 48000) - 1;
    const bStartSample = Math.round(0.7 * 48000);
    expect(Math.abs(parsed1.samples[aEndSample * 2]!)).toBeLessThan(100);
    expect(Math.abs(parsed1.samples[bStartSample * 2]!)).toBeLessThan(100);

    // 零停顿交叉淡化（20ms 重叠）。
    const out2 = path.join(root, 'crossfaded.wav');
    const res2 = stitchPcm16Wavs(
      [
        { wavPath: a, pauseAfterMs: 0 },
        { wavPath: b, pauseAfterMs: 0 },
      ],
      out2,
      { crossfadeMs: 20 },
    );
    expect(res2.durationSeconds).toBeCloseTo(0.98, 4);
    expect(res2.segmentStartsSeconds).toEqual([0, 0.48]);
  });
});
