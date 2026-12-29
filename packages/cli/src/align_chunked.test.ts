import fs from 'node:fs';
import path from 'node:path';
import * as align from '@onset/engine/align';
import * as procgroup from '@onset/engine/procgroup';
import { describe, expect, it, vi } from 'vitest';
import { alignRunOperation } from './align_run';
import { execute } from './cli';
import { Buffer, hasFfmpeg, setenv, tempDir, writeFrameFor } from './testutil';
import { describeTools } from './toolsmcp';

async function runSplit(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await execute(args, stdout, stderr);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

function makePcmWavFile(
  file: string,
  sampleRate: number,
  segments: Array<{ durationSec: number; active: boolean }>,
): void {
  const totalSamples = segments.reduce((acc, seg) => acc + Math.round(seg.durationSec * sampleRate), 0);
  const data = globalThis.Buffer.alloc(totalSamples * 2);
  let cursor = 0;
  for (const seg of segments) {
    const count = Math.round(seg.durationSec * sampleRate);
    if (seg.active) {
      for (let i = 0; i < count; i++) {
        data.writeInt16LE(
          Math.round(Math.sin((2 * Math.PI * 440 * (cursor + i)) / sampleRate) * 16000),
          (cursor + i) * 2,
        );
      }
    }
    cursor += count;
  }
  const header = globalThis.Buffer.alloc(44);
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
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, globalThis.Buffer.concat([header, data]));
}

function setupFunAsrFixture(root: string): { python: string } {
  const runtime = tempDir();
  const model = tempDir();
  const bin = path.join(runtime, 'bin');
  const windows = process.platform === 'win32';
  const python = windows ? path.join(runtime, 'tools/venv/funasr/Scripts/python.exe') : path.join(bin, 'funasr-python');
  fs.mkdirSync(path.dirname(python), { recursive: true });
  fs.writeFileSync(python, 'fixture', { mode: 0o755 });
  if (windows) {
    const init = path.resolve(path.dirname(python), '../Lib/site-packages/funasr/__init__.py');
    fs.mkdirSync(path.dirname(init), { recursive: true });
    fs.writeFileSync(init, 'fixture');
  }
  for (const name of ['am.mvn', 'config.yaml', 'configuration.json', 'model.pt', 'seg_dict', 'tokens.json']) {
    fs.writeFileSync(path.join(model, name), 'fixture');
  }
  fs.writeFileSync(path.join(root, 'onset.conf'), 'ALIGN_PROVIDER=funasr\n');
  writeFrameFor(root, 'size=320x240');
  setenv('ONSET_BIN_DIR', bin);
  setenv('ALIGN_MODEL', model);
  setenv('XDG_DATA_HOME', runtime);
  return { python };
}

function detectActiveRangeMs(wavPath: string): [number, number] {
  const buf = fs.readFileSync(wavPath);
  const info = align.parsePcm16Wav(buf)!;
  const { rmsDb, frameSamples, peakDb } = align.computeRmsFrames(buf, info, 10);
  const threshold = peakDb - 35;
  let first = -1;
  let last = -1;
  for (let i = 0; i < rmsDb.length; i++) {
    if (rmsDb[i] > threshold) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0) return [0, Math.round((info.totalSamples / info.sampleRate) * 1000)];
  const startMs = Math.round(((first * frameSamples) / info.sampleRate) * 1000);
  const endMs = Math.round((Math.min(info.totalSamples, (last + 1) * frameSamples) / info.sampleRate) * 1000);
  return [startMs, Math.max(startMs + 100, endMs)];
}

describe('Wave 22B: chunked alignment and pronunciation separation CLI', () => {
  it('adds zero new MCP schema parameters to align_run (+0 B compact & full)', () => {
    for (const compact of [true, false]) {
      const tool = describeTools('orchestrator', '', { compact }).find((t) => t.name === 'align_run')!;
      expect(tool).toBeDefined();
      for (const cliOnlyParam of ['chunk', 'chunk_seconds', 'pronunciation']) {
        expect(tool.inputSchema.properties).not.toHaveProperty(cliOnlyParam);
      }
    }
  });

  it.skipIf(!hasFfmpeg)(
    'auto-chunks 48s PCM WAV via silence valleys, honors --chunk off, and separates display vs spoken text',
    async () => {
      const root = tempDir();
      const { python } = setupFunAsrFixture(root);
      const audioPath = path.join(root, 'production/audio/voice.wav');
      makePcmWavFile(audioPath, 16000, [
        { durationSec: 23.4, active: true },
        { durationSec: 0.8, active: false },
        { durationSec: 23.8, active: true },
      ]);
      fs.writeFileSync(
        path.join(root, 'production/script-final.md'),
        '今天我们聊聊 @{brand}Code2Video@{/brand} 怎么用。第二段继续演示光栅化流程。',
      );
      fs.writeFileSync(
        path.join(root, 'pronunciation.json'),
        JSON.stringify({ Code2Video: 'code to video', 光栅化: '光山化' }),
      );

      const actualStart = procgroup.start;
      const seenTexts: string[] = [];
      const mock = vi.spyOn(procgroup, 'start').mockImplementation(async (file, args, options, ...rest) => {
        if (file !== python) return actualStart(file, args, options, ...rest);
        const chunkWav = args[2]!;
        const textFile = args[3]!;
        const outJson = args[4]!;
        const text = fs.readFileSync(textFile, 'utf8').trim();
        seenTexts.push(text);
        const tokens = align.tokenize(text).map((t) => t.text);
        const [startMs, endMs] = detectActiveRangeMs(chunkWav);
        const span = Math.max(10, endMs - startMs);
        const timestamp = tokens.map((_, idx) => [
          Math.round(startMs + (idx * span) / tokens.length),
          Math.round(startMs + ((idx + 1) * span) / tokens.length),
        ]);
        fs.writeFileSync(outJson, JSON.stringify([{ text: tokens.join(' '), timestamp }]));
        return { wait: async () => {} } as Awaited<ReturnType<typeof procgroup.start>>;
      });

      try {
        // 1. 默认 --chunk auto（>45s）：自动按静音谷值切为 2 块，并把 spoken 发音发给对齐模型。
        const resAuto = await runSplit(['align', 'run', '--project-root', root, '--publish', '--json']);
        expect(resAuto.code, resAuto.stderr + resAuto.stdout).toBe(0);
        const autoData = JSON.parse(resAuto.stdout).data as {
          chunks: number;
          chunk_source: string;
          match_rate: number;
          paths: { audio_check: string };
        };
        expect(autoData.chunks).toBe(2);
        expect(autoData.chunk_source).toBe('pcm-silence');
        expect(autoData.match_rate).toBe(1);
        expect(seenTexts.join(' ')).toContain('code to video');
        expect(seenTexts.join(' ')).toContain('光山化');
        expect(seenTexts.join(' ')).not.toContain('Code2Video');

        // 验证字幕与短语时间轴保留原始显示文本。
        const srt = fs.readFileSync(path.join(root, 'production/audio/voice.srt'), 'utf8');
        expect(srt).toContain('Code2Video');
        expect(srt).toContain('光栅化');
        expect(srt).not.toContain('光山化');
        const phrases = JSON.parse(fs.readFileSync(path.join(root, 'production/phrase-timeline.json'), 'utf8'));
        expect(phrases.phrases[0].source_text).toBe('Code2Video');
        const audioCheck = JSON.parse(fs.readFileSync(autoData.paths.audio_check, 'utf8'));
        expect(audioCheck.ok).toBe(true);
        expect(Math.abs(audioCheck.median_start_delta ?? 1)).toBeLessThanOrEqual(0.05);

        // 2. --chunk off：强制走传统单次整片对齐（仅调用模型 1 次）。
        seenTexts.length = 0;
        const resOff = await runSplit(['align', 'run', '--project-root', root, '--chunk', 'off', '--json']);
        expect(resOff.code, resOff.stderr + resOff.stdout).toBe(0);
        expect(seenTexts).toHaveLength(1);

        // 3. 验证直接调用 alignRunOperation 也兼容空 chunk 参数。
        const opRes = await alignRunOperation().run(
          { project_root: root, chunk: 'off' },
          { out: new Buffer(), err: new Buffer(), signal: new AbortController().signal, unsafe: false },
        );
        expect((opRes as { data?: { reused: boolean } } | undefined)?.data?.reused).toBe(true);
      } finally {
        mock.mockRestore();
      }
    },
  );
});
