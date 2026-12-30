import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { allOps, opScopes } from './ops/op';
import { Buffer, hasFfmpeg, run, setenv, tempDir } from './testutil';
import { describeTools, prepareCall } from './toolsmcp';

describe('voice ops', () => {
  it('gives the orchestrator list, get, save and default, but no way to delete a voice', () => {
    const names = allOps()
      .filter((op) => op.name.startsWith('voice_') && opScopes(op).includes('orchestrator'))
      .map((op) => op.name);
    expect(names.sort()).toEqual([
      'voice_catalog',
      'voice_default',
      'voice_design',
      'voice_get',
      'voice_list',
      'voice_save',
      'voice_synthesize',
    ]);
    const verifyOp = allOps().find((op) => op.name === 'voice_verify_pronunciation');
    expect(verifyOp?.scopes).toEqual(['cli']);
  });

  it('voice_get without a default voice says how to get one', async () => {
    setenv('ONSET_VOICES_DIR', tempDir());
    const out = new Buffer();
    expect(await run(['voice', 'get'], out)).toBe(1);
    expect(out.text).toContain('voice_save()');
  });

  it('exposes creation parameters over MCP without raw commands or model paths', () => {
    const tools = describeTools('orchestrator');
    const op = tools.find((tool) => tool.name === 'voice_synthesize')!;
    expect(op).toBeDefined();
    expect(prepareCall(op, { text: '你好。', speed: 0.98, voice: 'speaker' })).toMatchObject({
      text: '你好。',
      speed: '0.98',
    });
    for (const key of ['command', 'args', 'model', 'ref_audio', 'ref_text'])
      expect(op.inputSchema.properties).not.toHaveProperty(key);
    expect(describeTools('renderer').some((tool) => tool.name === 'voice_synthesize')).toBe(false);
  });

  it('rejects files outside the project before running a provider', async () => {
    const root = tempDir();
    process.chdir(root);
    setenv('TTS_PROVIDER', 'edge');
    const out = new Buffer();
    expect(await run(['voice', 'synthesize', '--text', '你好', '--output', '../outside.wav'], out)).toBe(1);
    expect(out.text).toContain('项目目录内');
  });
});

describe.skipIf(!hasFfmpeg)('voice ops with real ffmpeg', () => {
  it.skipIf(process.platform === 'win32')(
    'runs a provider through the operation and publishes real 48kHz stereo audio without overwriting it',
    async () => {
      const root = tempDir();
      const bin = tempDir();
      const original = path.join(root, 'original.wav');
      expect(
        spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=200:duration=1', original]).status,
      ).toBe(0);
      fs.writeFileSync(
        path.join(bin, 'edge-tts'),
        `#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);fs.copyFileSync(${JSON.stringify(original)},args[args.indexOf('--write-media')+1]);fs.writeFileSync(args[args.indexOf('--write-subtitles')+1],'1\\n00:00:00,000 --> 00:00:01,000\\n你好\\n');`,
        { mode: 0o755 },
      );
      setenv('ONSET_BIN_DIR', bin);
      setenv('TTS_PROVIDER', 'edge');
      process.chdir(root);
      const out = new Buffer();
      const args = ['voice', 'synthesize', '--text', '你好', '--voice', 'zh-CN-YunxiNeural'];
      expect(await run(args, out), out.text).toBe(0);
      const audio = path.join(root, 'production/audio/voice.wav');
      const probe = JSON.parse(
        spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', audio], { encoding: 'utf8' }).stdout,
      );
      expect(probe.streams[0]).toMatchObject({ codec_name: 'pcm_s16le', sample_rate: '48000', channels: 2 });
      const before = fs.readFileSync(audio);
      expect(await run(args, new Buffer())).toBe(1);
      expect(fs.readFileSync(audio)).toEqual(before);
      expect(fs.existsSync(path.join(root, 'production/audio/voice.tts/001/raw.srt'))).toBe(true);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'decodes and joins Tencent responses using measured segment durations',
    async () => {
      const root = tempDir();
      const bin = tempDir();
      const original = path.join(root, 'original.wav');
      expect(
        spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=200:duration=1', original]).status,
      ).toBe(0);
      fs.writeFileSync(
        path.join(bin, 'tccli'),
        `#!${process.execPath}\nconst fs=require('node:fs');process.stdout.write(JSON.stringify({Response:{Audio:fs.readFileSync(${JSON.stringify(original)}).toString('base64'),Subtitles:[]}}));`,
        { mode: 0o755 },
      );
      setenv('ONSET_BIN_DIR', bin);
      setenv('TTS_PROVIDER', 'tencent');
      process.chdir(root);
      const out = new Buffer();
      expect(await run(['voice', 'synthesize', '--text', '甲'.repeat(301), '--voice', '101001'], out), out.text).toBe(
        0,
      );
      const report = JSON.parse(fs.readFileSync(path.join(root, 'production/audio/voice.tts/report.json'), 'utf8'));
      expect(report.duration_seconds).toBeCloseTo(3, 3);
      expect(report.segments.map((s: { start_seconds: number }) => s.start_seconds)).toEqual([0, 1, 2]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'inserts exact 48kHz stereo silence between paragraphs and chapters in real WAV output',
    async () => {
      const root = tempDir();
      const bin = tempDir();
      const original = path.join(root, 'original.wav');
      expect(
        spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=200:duration=1', original]).status,
      ).toBe(0);
      fs.writeFileSync(
        path.join(bin, 'edge-tts'),
        `#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);fs.copyFileSync(${JSON.stringify(original)},args[args.indexOf('--write-media')+1]);fs.writeFileSync(args[args.indexOf('--write-subtitles')+1],'1\\n00:00:00,000 --> 00:00:01,000\\n你好\\n');`,
        { mode: 0o755 },
      );
      setenv('ONSET_BIN_DIR', bin);
      setenv('TTS_PROVIDER', 'edge');
      process.chdir(root);
      const out = new Buffer();
      expect(
        await run(
          [
            'voice',
            'synthesize',
            '--text',
            '第一段。\n第二段。\n\n第三段。',
            '--voice',
            'zh-CN-YunxiNeural',
            '--paragraph-pause-ms',
            '500',
            '--chapter-pause-ms',
            '1000',
          ],
          out,
        ),
        out.text,
      ).toBe(0);
      const report = JSON.parse(fs.readFileSync(path.join(root, 'production/audio/voice.tts/report.json'), 'utf8'));
      expect(report.paragraph_pause_ms).toBe(500);
      expect(report.chapter_pause_ms).toBe(1000);
      expect(report.duration_seconds).toBeCloseTo(4.5, 2);
      expect(
        report.segments.map((s: { start_seconds: number; pause_after_ms?: number }) => [
          s.start_seconds,
          s.pause_after_ms ?? 0,
        ]),
      ).toEqual([
        [0, 500],
        [1.5, 1000],
        [3.5, 0],
      ]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'applies default 1300ms chapter pause when chapter_pause_ms is omitted and respects explicit 0',
    async () => {
      const root = tempDir();
      const bin = tempDir();
      const original = path.join(root, 'original.wav');
      expect(
        spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=200:duration=1', original]).status,
      ).toBe(0);
      fs.writeFileSync(
        path.join(bin, 'edge-tts'),
        `#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);fs.copyFileSync(${JSON.stringify(original)},args[args.indexOf('--write-media')+1]);fs.writeFileSync(args[args.indexOf('--write-subtitles')+1],'1\\n00:00:00,000 --> 00:00:01,000\\n你好\\n');`,
        { mode: 0o755 },
      );
      setenv('ONSET_BIN_DIR', bin);
      setenv('TTS_PROVIDER', 'edge');
      process.chdir(root);

      // 1. 省略 paragraph_pause_ms 与 chapter_pause_ms：默认 650ms / 1300ms。
      const out1 = new Buffer();
      expect(
        await run(
          [
            'voice',
            'synthesize',
            '--text',
            '第一段。\n第二段。\n\n第三段。',
            '--voice',
            'zh-CN-YunxiNeural',
            '--output',
            'production/audio/default-pauses.wav',
          ],
          out1,
        ),
        out1.text,
      ).toBe(0);
      const report1 = JSON.parse(
        fs.readFileSync(path.join(root, 'production/audio/default-pauses.tts/report.json'), 'utf8'),
      );
      expect(report1.paragraph_pause_ms).toBe(650);
      expect(report1.chapter_pause_ms).toBe(1300);
      expect(report1.duration_seconds).toBeCloseTo(4.95, 2);
      expect(
        report1.segments.map((s: { start_seconds: number; pause_after_ms?: number }) => [
          s.start_seconds,
          s.pause_after_ms ?? 0,
        ]),
      ).toEqual([
        [0, 650],
        [1.65, 1300],
        [3.95, 0],
      ]);

      // 2. 经 MCP normalizeToolParams 省略 chapter_pause_ms 同样保留默认 1300ms。
      const mcpOp = allOps().find((op) => op.name === 'voice_synthesize')!;
      const mcpArgs = prepareCall(describeTools('orchestrator').find((tool) => tool.name === 'voice_synthesize')!, {
        project_root: root,
        text: '第一段。\n第二段。\n\n第三段。',
        voice: 'zh-CN-YunxiNeural',
        output: 'production/audio/mcp-default.wav',
      });
      const mcpOut = new Buffer();
      await mcpOp.run(mcpArgs, { out: mcpOut, err: mcpOut, unsafe: false, signal: new AbortController().signal });
      const mcpReport = JSON.parse(
        fs.readFileSync(path.join(root, 'production/audio/mcp-default.tts/report.json'), 'utf8'),
      );
      expect(mcpReport.paragraph_pause_ms).toBe(650);
      expect(mcpReport.chapter_pause_ms).toBe(1300);

      // 3. paragraph_pause_ms=0 且省略 chapter_pause_ms：跟随关闭（0 / 0）。
      const out2 = new Buffer();
      expect(
        await run(
          [
            'voice',
            'synthesize',
            '--text',
            '第一段。\n第二段。\n\n第三段。',
            '--voice',
            'zh-CN-YunxiNeural',
            '--paragraph-pause-ms',
            '0',
            '--output',
            'production/audio/no-pauses.wav',
          ],
          out2,
        ),
        out2.text,
      ).toBe(0);
      const report2 = JSON.parse(
        fs.readFileSync(path.join(root, 'production/audio/no-pauses.tts/report.json'), 'utf8'),
      );
      expect(report2.paragraph_pause_ms).toBe(0);
      expect(report2.chapter_pause_ms).toBe(0);

      // 4. 显式传入 chapter_pause_ms=0 时保留 650ms / 0ms。
      const out3 = new Buffer();
      expect(
        await run(
          [
            'voice',
            'synthesize',
            '--text',
            '第一段。\n第二段。\n\n第三段。',
            '--voice',
            'zh-CN-YunxiNeural',
            '--chapter-pause-ms',
            '0',
            '--output',
            'production/audio/zero-chapter.wav',
          ],
          out3,
        ),
        out3.text,
      ).toBe(0);
      const report3 = JSON.parse(
        fs.readFileSync(path.join(root, 'production/audio/zero-chapter.tts/report.json'), 'utf8'),
      );
      expect(report3.paragraph_pause_ms).toBe(650);
      expect(report3.chapter_pause_ms).toBe(0);
    },
  );

  it('saves a project clip into the user library and hands back what Breeze needs to clone it', async () => {
    const library = tempDir();
    setenv('ONSET_VOICES_DIR', library);
    const project = tempDir();
    fs.mkdirSync(path.join(project, 'production', 'audio'), { recursive: true });
    const clip = path.join(project, 'production', 'audio', 'try-2.wav');
    expect(
      spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=200:duration=5', clip]).status,
    ).toBe(0);
    fs.writeFileSync(
      path.join(project, 'production', 'audio', 'try-text.txt'),
      '今天我们来聊聊，它为什么改变了整个行业。\n',
    );
    process.chdir(project);

    const saved = new Buffer();
    expect(
      await run(
        [
          'voice',
          'save',
          '沉稳男声',
          '--audio',
          'production/audio/try-2.wav',
          '--text-file',
          'production/audio/try-text.txt',
        ],
        saved,
      ),
      saved.text,
    ).toBe(0);
    expect(saved.text).toContain('是默认音色');

    const got = new Buffer();
    expect(await run(['voice', 'get'], got), got.text).toBe(0);
    expect(got.text).toContain(path.join(library, '沉稳男声', 'reference.wav'));
    expect(got.text).toContain('文字稿：今天我们来聊聊，它为什么改变了整个行业。');

    const both = new Buffer();
    expect(await run(['voice', 'save', 'x', '--audio', 'production/audio/try-2.wav'], both)).toBe(1);
    expect(both.text).toContain('text 与 text_file 要给且只给一个');
  });
});
