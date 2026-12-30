import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { Buffer, hasFfmpeg, setenv, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';

async function runSplit(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await execute(args, stdout, stderr);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

function writeMockEdgeTts(binDir: string, sampleWav: string, logFile: string, failPatternFile: string): void {
  const script = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const txtFile = args[args.indexOf('-f') + 1];
const mediaOut = args[args.indexOf('--write-media') + 1];
const srtOut = args[args.indexOf('--write-subtitles') + 1];
const txt = fs.readFileSync(txtFile, 'utf8');
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(txt) + '\\n');
const failPat = fs.existsSync(${JSON.stringify(failPatternFile)}) ? fs.readFileSync(${JSON.stringify(failPatternFile)}, 'utf8').trim() : '';
if (failPat && txt.includes(failPat)) {
  process.stderr.write('simulated drop on ' + failPat + '\\n');
  process.exit(1);
}
fs.copyFileSync(${JSON.stringify(sampleWav)}, mediaOut);
fs.writeFileSync(srtOut, '1\\n00:00:00,000 --> 00:00:00,500\\nok\\n');
`;
  fs.writeFileSync(path.join(binDir, 'edge-tts'), script, { mode: 0o755 });
}

describe('Wave 22B: voice chunk cache, pronunciation dict, and ASR spot-check CLI', () => {
  it('keeps zero MCP schema delta for voice_synthesize and hides voice_verify_pronunciation from MCP', () => {
    for (const compact of [true, false]) {
      const synth = describeTools('orchestrator', '', { compact }).find((t) => t.name === 'voice_synthesize')!;
      expect(synth).toBeDefined();
      for (const flag of ['chunk_chars', 'cache_dir', 'no_cache', 're_synth_chunk', 'verify_asr', 'asr']) {
        expect(synth.inputSchema.properties).not.toHaveProperty(flag);
      }
      expect(
        describeToolCatalog('orchestrator', '', { compact }).all.some((t) => t.name === 'voice_verify_pronunciation'),
      ).toBe(false);
    }
    expect(describeTools('renderer').some((t) => t.name === 'voice_verify_pronunciation')).toBe(false);
  });

  it.skipIf(!hasFfmpeg || process.platform === 'win32')(
    'supports auto-discovered pronunciation.json, resume cache, --re-synth-chunk, and verify-pronunciation',
    async () => {
      const root = tempDir();
      const bin = tempDir();
      const sampleWav = path.join(root, 'sample.wav');
      const logFile = path.join(root, 'tts-calls.jsonl');
      const failFile = path.join(root, 'fail-pattern.txt');
      expect(
        spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=0.6', sampleWav]).status,
      ).toBe(0);
      writeMockEdgeTts(bin, sampleWav, logFile, failFile);
      setenv('ONSET_BIN_DIR', bin);
      setenv('TTS_PROVIDER', 'edge');
      process.chdir(root);

      fs.writeFileSync(
        path.join(root, 'pronunciation.json'),
        JSON.stringify({ Code2Video: 'code to video', 光栅化: '光山化' }),
      );
      const scriptText = '欢迎使用Code2Video。\n第二段讲解光栅化。\n第三段完成总结。';

      // 1. 第 3 段模拟中断失败，前 2 段缓存落盘且发送给 TTS 的是朗读文本。
      fs.writeFileSync(failFile, '第三段');
      const firstRes = await runSplit([
        'voice',
        'synthesize',
        '--text',
        scriptText,
        '--voice',
        'zh-CN-YunxiNeural',
        '--output',
        'production/audio/v1.wav',
      ]);
      expect(firstRes.code).toBe(1);
      const firstCalls = fs
        .readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string);
      expect(firstCalls).toHaveLength(3);
      expect(firstCalls[0]).toBe('欢迎使用code to video。');
      expect(firstCalls[1]).toBe('第二段讲解光山化。');

      // 2. 恢复运行：命中前 2 段缓存，仅合成第 3 段；报告保留原文 display text。
      fs.unlinkSync(failFile);
      fs.writeFileSync(logFile, '');
      const resumedRes = await runSplit([
        'voice',
        'synthesize',
        '--text',
        scriptText,
        '--voice',
        'zh-CN-YunxiNeural',
        '--output',
        'production/audio/v2.wav',
        '--json',
      ]);
      expect(resumedRes.code, resumedRes.stderr + resumedRes.stdout).toBe(0);
      const resumedData = JSON.parse(resumedRes.stdout).data as {
        chunks_total: number;
        chunks_cached: number;
        chunks_synthesized: number;
        report: string;
      };
      expect(resumedData).toMatchObject({ chunks_total: 3, chunks_cached: 2, chunks_synthesized: 1 });
      const report = JSON.parse(fs.readFileSync(resumedData.report, 'utf8'));
      expect(report.segments.map((s: { text: string }) => s.text)).toEqual([
        '欢迎使用Code2Video。',
        '第二段讲解光栅化。',
        '第三段完成总结。',
      ]);
      expect(report.segments[0].spoken_text).toBe('欢迎使用code to video。');

      // 3. --re-synth-chunk 2 + 显式 --pronunciation custom.json：仅重合成第 2 块。
      fs.writeFileSync(
        path.join(root, 'custom.json'),
        JSON.stringify({ Code2Video: 'code to video', 光栅化: '光山化' }),
      );
      fs.writeFileSync(logFile, '');
      const asrFile = path.join(root, 'asr.json');
      fs.writeFileSync(
        asrFile,
        JSON.stringify([
          { text: 'code', start: 0.1, end: 0.2 },
          { text: 'to', start: 0.2, end: 0.3 },
          { text: 'video', start: 0.3, end: 0.5 },
          // 第 2 段故意模拟误读（光渣化）。
          { text: '光', start: 1.3, end: 1.45 },
          { text: '渣', start: 1.45, end: 1.6 },
          { text: '化', start: 1.6, end: 1.75 },
        ]),
      );
      const patchRes = await runSplit([
        'voice',
        'synthesize',
        '--text',
        scriptText,
        '--voice',
        'zh-CN-YunxiNeural',
        '--pronunciation',
        'custom.json',
        '--re-synth-chunk',
        '2',
        '--verify-asr',
        '--asr',
        'asr.json',
        '--output',
        'production/audio/v3.wav',
        '--json',
      ]);
      expect(patchRes.code, patchRes.stderr + patchRes.stdout).toBe(0);
      const patchCalls = fs
        .readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string);
      expect(patchCalls).toEqual(['第二段讲解光山化。']);
      const patchData = JSON.parse(patchRes.stdout).data as {
        chunks_cached: number;
        chunks_synthesized: number;
        asr_verification: { report: { ok: boolean; flagged_chunks: number[] } };
      };
      expect(patchData.chunks_cached).toBe(2);
      expect(patchData.chunks_synthesized).toBe(1);
      expect(patchData.asr_verification.report.ok).toBe(false);
      expect(patchData.asr_verification.report.flagged_chunks).toEqual([2]);

      // 4. 独立子命令 onset voice verify-pronunciation --strict 应返回退出码 1 并定位块 2。
      const verifyRes = await runSplit([
        'voice',
        'verify-pronunciation',
        '--project-root',
        root,
        '--report',
        'production/audio/v3.tts/report.json',
        '--asr',
        'asr.json',
        '--strict',
        '--json',
      ]);
      expect(verifyRes.code).toBe(1);
      expect(verifyRes.stdout + verifyRes.stderr).toContain('涉及分块：2');
    },
  );
});
