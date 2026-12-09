import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { newToolchain, probeBumperStreamLayout } from '../mediaprobe';
import { encodePngRgb } from '../mediaprobe/png_codec';
import {
  applyProjectBrandBumpers,
  BumperCacheDirEnv,
  BumperDurations,
  BumperSampleRate,
  BumperTruePeakCeilingDB,
  buildBumperHtml,
  bumperCacheDir,
  bumperCacheKey,
  bumperCachePath,
  bumperFrameCount,
  ensureBrandBumper,
  formatAspectHudLabel,
  matchingBumperReceipt,
  readBumperCache,
  shiftSrtTimestamps,
  stitchVideoWithBumpers,
  synthesizeBumperAudio,
} from './index';

const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

function tempDir(prefix = 'onset-bumper-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 生成用于单测的确定性非纯色 PNG 帧（带梯度，绕过无头浏览器以加速纯单测）。 */
function makeSyntheticPng(width: number, height: number, frameIdx: number): Buffer {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 3;
      rgb[off] = (x * 3 + frameIdx * 7) & 0xff;
      rgb[off + 1] = (y * 5 + frameIdx * 3) & 0xff;
      rgb[off + 2] = 0x40;
    }
  }
  return encodePngRgb({ width, height, rgb });
}

function makeTestVideo(
  dest: string,
  opts: { width: number; height: number; fps: number; duration: number; withAudio: boolean },
): void {
  const args = [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${opts.width}x${opts.height}:rate=${opts.fps}:duration=${opts.duration}`,
  ];
  if (opts.withAudio) {
    args.push(
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:sample_rate=48000:duration=${opts.duration}`,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-bf',
      '0',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-ac',
      '2',
    );
  } else {
    args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-bf', '0', '-an');
  }
  args.push('-movflags', '+faststart', dest);
  const ran = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (ran.status !== 0) throw new Error(`ffmpeg failed: ${ran.stderr}`);
}

describe('brandbumper audio synthesis (Scheme C)', () => {
  it('is 100% deterministic (byte-identical across runs) with valid 48kHz stereo RIFF/WAVE header', () => {
    for (const kind of ['intro', 'outro'] as const) {
      const a = synthesizeBumperAudio(kind, 30);
      const b = synthesizeBumperAudio(kind, 30);
      expect(sha256(a.wav)).toBe(sha256(b.wav));
      expect(a.wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(a.wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
      expect(a.sampleRate).toBe(BumperSampleRate);
      expect(a.channels).toBe(2);
      expect(a.metrics.sample_rate).toBe(48_000);
      expect(a.metrics.channels).toBe(2);
      expect(a.metrics.bit_depth).toBe(16);
      // Non-silent, gentle cinema loudness, and strictly under true-peak ceiling
      expect(a.metrics.rms_db).toBeGreaterThan(-30);
      expect(a.metrics.rms_db).toBeLessThan(-14);
      expect(a.metrics.true_peak_dbtp).toBeLessThanOrEqual(BumperTruePeakCeilingDB + 0.05);
      expect(a.metrics.dc_offset).toBeLessThan(0.002);
      // Anti-click: exact zero first and last stereo samples
      expect(a.wav.readInt16LE(44)).toBe(0);
      expect(a.wav.readInt16LE(46)).toBe(0);
      expect(a.wav.readInt16LE(a.wav.length - 4)).toBe(0);
      expect(a.wav.readInt16LE(a.wav.length - 2)).toBe(0);
      // Exact sample count alignment to frame count
      const expectedSamples = Math.round((bumperFrameCount(kind, 30) / 30) * 48_000);
      expect(a.totalSamples).toBe(expectedSamples);
    }
  });

  it('produces distinct waveforms for intro and outro', () => {
    const intro = synthesizeBumperAudio('intro', 24);
    const outro = synthesizeBumperAudio('outro', 24);
    expect(sha256(intro.wav)).not.toBe(sha256(outro.wav));
    expect(outro.metrics.duration_seconds).toBeGreaterThan(intro.metrics.duration_seconds);
  });
});

describe('brandbumper template & cache key', () => {
  it('generates offline self-contained Scheme C HTML without Math.random or remote URLs', () => {
    const html169 = buildBumperHtml({ kind: 'intro', widthPx: 1920, heightPx: 1080, fps: 30 });
    const html916 = buildBumperHtml({ kind: 'outro', widthPx: 1080, heightPx: 1920, fps: 24 });
    for (const html of [html169, html916]) {
      expect(html).not.toContain('Math.random');
      expect(html).not.toContain('http://');
      expect(html).not.toContain('https://');
      expect(html).not.toContain('@import');
      expect(html).toContain('window.__renderBumperFrame');
    }
    expect(html169).toContain('16:9  ONSET');
    expect(html169).toContain('O N S E T   ·   S T U D I O');
    expect(html916).toContain('9:16  ONSET');
    expect(html916).toContain('A  V I D E O  M A D E  W I T H');
    expect(formatAspectHudLabel(1080, 1080)).toBe('1:1  ONSET');
    expect(formatAspectHudLabel(1440, 1080)).toBe('4:3  ONSET');
  });

  it('produces stable content-addressed cache keys differentiating kind/size/fps/audio', () => {
    const k1 = bumperCacheKey({ kind: 'intro', widthPx: 1920, heightPx: 1080, fps: 30, audio: true });
    const k2 = bumperCacheKey({ kind: 'intro', widthPx: 1920, heightPx: 1080, fps: 30, audio: true });
    const kOutro = bumperCacheKey({ kind: 'outro', widthPx: 1920, heightPx: 1080, fps: 30, audio: true });
    const kPortrait = bumperCacheKey({ kind: 'intro', widthPx: 1080, heightPx: 1920, fps: 30, audio: true });
    const kFps = bumperCacheKey({ kind: 'intro', widthPx: 1920, heightPx: 1080, fps: 24, audio: true });
    const kSilent = bumperCacheKey({ kind: 'intro', widthPx: 1920, heightPx: 1080, fps: 30, audio: false });
    expect(k1).toBe(k2);
    expect(new Set([k1, kOutro, kPortrait, kFps, kSilent]).size).toBe(5);
    const dir = tempDir();
    const env = { [BumperCacheDirEnv]: dir };
    expect(bumperCacheDir(env)).toBe(path.resolve(dir));
    expect(bumperCachePath(env, { kind: 'intro', widthPx: 1920, heightPx: 1080, fps: 30 })).toContain(k1.slice(0, 16));
    expect(readBumperCache(env, { kind: 'intro', widthPx: 1920, heightPx: 1080, fps: 30 })).toBeNull();
  });

  it('shifts SRT timestamps cleanly by intro offset', () => {
    const srt = '1\n00:00:00,500 --> 00:00:02,000\n第一句字幕\n\n2\n00:00:02,250 --> 00:00:04,100\n第二句字幕\n';
    const shifted = shiftSrtTimestamps(srt, 1.65);
    expect(shifted).toContain('00:00:02,150 --> 00:00:03,650');
    expect(shifted).toContain('00:00:03,900 --> 00:00:05,750');
    expect(shiftSrtTimestamps(srt, 0)).toBe(srt);
  });
});

describe('brandbumper cache & FFmpeg stitching', () => {
  it.skipIf(!hasFfmpeg)(
    'caches rendered bumpers, hits cache on repeat, and derives silent variant without re-render',
    async () => {
      const cacheDir = tempDir('onset-bumper-cache-');
      const env = { ...(process.env as Record<string, string>), [BumperCacheDirEnv]: cacheDir };
      const toolchain = newToolchain(env);
      let renderCalls = 0;
      const renderFrames = async (
        spec: { widthPx: number; heightPx: number },
        totalFrames: number,
        writePng: (png: Buffer) => Promise<void>,
      ) => {
        renderCalls++;
        const png = makeSyntheticPng(spec.widthPx, spec.heightPx, 1);
        for (let i = 0; i < totalFrames; i++) await writePng(png);
      };

      const first = await ensureBrandBumper({
        spec: { kind: 'intro', widthPx: 320, heightPx: 180, fps: 24, audio: true },
        env,
        toolchain,
        renderFrames,
      });
      expect(first.cacheHit).toBe(false);
      expect(renderCalls).toBe(1);
      expect(fs.existsSync(first.path)).toBe(true);

      const second = await ensureBrandBumper({
        spec: { kind: 'intro', widthPx: 320, heightPx: 180, fps: 24, audio: true },
        env,
        toolchain,
        renderFrames,
      });
      expect(second.cacheHit).toBe(true);
      expect(second.path).toBe(first.path);
      expect(renderCalls).toBe(1);

      // Silent variant is derived via stream-copy without calling renderFrames again!
      const silent = await ensureBrandBumper({
        spec: { kind: 'intro', widthPx: 320, heightPx: 180, fps: 24, audio: false },
        env,
        toolchain,
        renderFrames,
      });
      expect(renderCalls).toBe(1);
      const silentProbe = toolchain.probe(silent.path);
      expect(silentProbe.audio).toBeNull();
      expect(toolchain.countFrames(silent.path)).toBe(bumperFrameCount('intro', 24));
    },
  );

  it.skipIf(!hasFfmpeg)(
    'stitches none / intro-only / outro-only / both cleanly for both audio and silent videos',
    async () => {
      const work = tempDir('onset-bumper-stitch-');
      const cacheDir = path.join(work, 'cache');
      const env = { ...(process.env as Record<string, string>), [BumperCacheDirEnv]: cacheDir };
      const toolchain = newToolchain(env);
      const fps = 24;
      const mainAudio = path.join(work, 'main-av.mp4');
      const mainSilent = path.join(work, 'main-silent.mp4');
      makeTestVideo(mainAudio, { width: 320, height: 180, fps, duration: 1, withAudio: true });
      makeTestVideo(mainSilent, { width: 320, height: 180, fps, duration: 1, withAudio: false });

      const renderFrames = async (
        spec: { widthPx: number; heightPx: number },
        totalFrames: number,
        writePng: (png: Buffer) => Promise<void>,
      ) => {
        const png = makeSyntheticPng(spec.widthPx, spec.heightPx, 2);
        for (let i = 0; i < totalFrames; i++) await writePng(png);
      };

      const introFrames = bumperFrameCount('intro', fps);
      const outroFrames = bumperFrameCount('outro', fps);
      const mainFrames = toolchain.countFrames(mainAudio);

      // 1. Neither
      const outNone = path.join(work, 'out-none.mp4');
      const resNone = await stitchVideoWithBumpers({
        mainVideo: mainAudio,
        dest: outNone,
        brandIntro: false,
        brandOutro: false,
        env,
        toolchain,
        renderFrames,
      });
      expect(resNone.totalFrames).toBe(mainFrames);
      expect(toolchain.countFrames(outNone)).toBe(mainFrames);

      // 2. Intro only on audio video
      const outIntro = path.join(work, 'out-intro.mp4');
      const resIntro = await stitchVideoWithBumpers({
        mainVideo: mainAudio,
        dest: outIntro,
        brandIntro: true,
        brandOutro: false,
        env,
        toolchain,
        renderFrames,
      });
      expect(resIntro.introFrames).toBe(introFrames);
      expect(resIntro.outroFrames).toBe(0);
      expect(toolchain.countFrames(outIntro)).toBe(introFrames + mainFrames);
      expect(toolchain.probe(outIntro).audio).not.toBeNull();

      // 3. Outro only on audio video
      const outOutro = path.join(work, 'out-outro.mp4');
      const resOutro = await stitchVideoWithBumpers({
        mainVideo: mainAudio,
        dest: outOutro,
        brandIntro: false,
        brandOutro: true,
        env,
        toolchain,
        renderFrames,
      });
      expect(resOutro.introFrames).toBe(0);
      expect(resOutro.outroFrames).toBe(outroFrames);
      expect(toolchain.countFrames(outOutro)).toBe(mainFrames + outroFrames);

      // 4. Both on silent video -> produces continuous stereo audio with bumper cinema sound!
      const outBothSilentSrc = path.join(work, 'out-both-from-silent.mp4');
      const resBoth = await stitchVideoWithBumpers({
        mainVideo: mainSilent,
        dest: outBothSilentSrc,
        brandIntro: true,
        brandOutro: true,
        env,
        toolchain,
        renderFrames,
      });
      expect(resBoth.cacheHits).toEqual({ intro: true, outro: true });
      expect(toolchain.countFrames(outBothSilentSrc)).toBe(introFrames + mainFrames + outroFrames);
      const layout = await probeBumperStreamLayout(toolchain, outBothSilentSrc);
      expect(layout.hasAudio).toBe(true);
      expect(layout.sampleRate).toBe(48_000);
      expect(layout.channels).toBe(2);
      expect(Math.abs(layout.durationSeconds - (1 + BumperDurations.intro + BumperDurations.outro))).toBeLessThan(0.12);

      // 5. Idempotent project toggle cycle (ON -> Outro-only -> OFF restores exact original bytes)
      const proj = tempDir('onset-bumper-proj-');
      const finalPath = path.join(proj, 'final.mp4');
      fs.copyFileSync(mainAudio, finalPath);
      const origSha = sha256(fs.readFileSync(finalPath));

      await applyProjectBrandBumpers({
        root: proj,
        targetRel: 'final.mp4',
        brandIntro: true,
        brandOutro: true,
        env,
        toolchain,
        renderFrames,
      });
      expect(toolchain.countFrames(finalPath)).toBe(introFrames + mainFrames + outroFrames);
      expect(matchingBumperReceipt(proj, finalPath)).toMatchObject({ brand_intro: true, brand_outro: true });

      await applyProjectBrandBumpers({
        root: proj,
        targetRel: 'final.mp4',
        brandIntro: false,
        brandOutro: true,
        env,
        toolchain,
        renderFrames,
      });
      expect(toolchain.countFrames(finalPath)).toBe(mainFrames + outroFrames);

      await applyProjectBrandBumpers({
        root: proj,
        targetRel: 'final.mp4',
        brandIntro: false,
        brandOutro: false,
        env,
        toolchain,
        renderFrames,
      });
      expect(sha256(fs.readFileSync(finalPath))).toBe(origSha);
      expect(matchingBumperReceipt(proj, finalPath)).toBeNull();
    },
  );

  it.skipIf(!hasFfmpeg)(
    'isolates receipts per target, normalizes ./ paths, rejects traversal/symlinks and incompatible codecs',
    async () => {
      const work = tempDir('onset-bumper-reg-');
      const cacheDir = path.join(work, 'cache');
      const env = { ...(process.env as Record<string, string>), [BumperCacheDirEnv]: cacheDir };
      const toolchain = newToolchain(env);
      const fps = 24;
      const renderFrames = async (
        spec: { widthPx: number; heightPx: number },
        totalFrames: number,
        writePng: (png: Buffer) => Promise<void>,
      ) => {
        const png = makeSyntheticPng(spec.widthPx, spec.heightPx, 3);
        for (let i = 0; i < totalFrames; i++) await writePng(png);
      };

      const proj = path.join(work, 'proj');
      fs.mkdirSync(path.join(proj, 'production', 'audio'), { recursive: true });
      const candidatePath = path.join(proj, 'production', 'audio', 'candidate.mp4');
      const finalPath = path.join(proj, 'final.mp4');
      const silentPath = path.join(proj, 'production', 'silent-master.mp4');
      makeTestVideo(candidatePath, { width: 320, height: 180, fps, duration: 1, withAudio: true });
      makeTestVideo(finalPath, { width: 320, height: 180, fps, duration: 1, withAudio: true });
      makeTestVideo(silentPath, { width: 320, height: 180, fps, duration: 1, withAudio: false });

      const origCandidateSha = sha256(fs.readFileSync(candidatePath));
      const origFinalSha = sha256(fs.readFileSync(finalPath));
      const mainFrames = toolchain.countFrames(candidatePath);
      const introFrames = bumperFrameCount('intro', fps);
      const outroFrames = bumperFrameCount('outro', fps);

      await applyProjectBrandBumpers({
        root: proj,
        targetRel: 'production/audio/candidate.mp4',
        brandIntro: true,
        brandOutro: false,
        env,
        toolchain,
        renderFrames,
      });
      expect(toolchain.countFrames(candidatePath)).toBe(introFrames + mainFrames);

      await applyProjectBrandBumpers({
        root: proj,
        targetRel: 'final.mp4',
        brandIntro: false,
        brandOutro: true,
        env,
        toolchain,
        renderFrames,
      });
      expect(toolchain.countFrames(finalPath)).toBe(mainFrames + outroFrames);
      const copyOfFinal = path.join(proj, 'production', 'final-copy.mp4');
      fs.copyFileSync(finalPath, copyOfFinal);
      expect(matchingBumperReceipt(proj, candidatePath)?.target).toBe('production/audio/candidate.mp4');
      expect(matchingBumperReceipt(proj, copyOfFinal)?.target).toBe('final.mp4');

      await applyProjectBrandBumpers({
        root: proj,
        targetRel: 'production/audio/candidate.mp4',
        brandIntro: false,
        brandOutro: false,
        env,
        toolchain,
        renderFrames,
      });
      expect(sha256(fs.readFileSync(candidatePath))).toBe(origCandidateSha);
      expect(matchingBumperReceipt(proj, finalPath)?.target).toBe('final.mp4');

      await applyProjectBrandBumpers({
        root: proj,
        targetRel: 'final.mp4',
        brandIntro: false,
        brandOutro: false,
        env,
        toolchain,
        renderFrames,
      });
      expect(sha256(fs.readFileSync(finalPath))).toBe(origFinalSha);

      await applyProjectBrandBumpers({
        root: proj,
        targetRel: './production/silent-master.mp4',
        brandIntro: true,
        brandOutro: false,
        env,
        toolchain,
        renderFrames,
      });
      expect(toolchain.probe(silentPath).audio).toBeNull();
      expect(matchingBumperReceipt(proj, silentPath)?.target).toBe('production/silent-master.mp4');

      const outside = path.join(work, 'outside.mp4');
      makeTestVideo(outside, { width: 320, height: 180, fps, duration: 1, withAudio: true });
      const outsideSha = sha256(fs.readFileSync(outside));
      await expect(
        applyProjectBrandBumpers({
          root: proj,
          targetRel: '../outside.mp4',
          brandIntro: true,
          brandOutro: false,
          env,
          toolchain,
          renderFrames,
        }),
      ).rejects.toThrow();
      await expect(
        applyProjectBrandBumpers({
          root: proj,
          targetRel: outside,
          brandIntro: true,
          brandOutro: false,
          env,
          toolchain,
          renderFrames,
        }),
      ).rejects.toThrow();
      expect(sha256(fs.readFileSync(outside))).toBe(outsideSha);

      const mpeg4 = path.join(proj, 'legacy-mpeg4.mp4');
      const r = spawnSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=320x180:rate=24:duration=1',
          '-c:v',
          'mpeg4',
          '-an',
          mpeg4,
        ],
        { encoding: 'utf8' },
      );
      expect(r.status).toBe(0);
      const mpeg4Sha = sha256(fs.readFileSync(mpeg4));
      await expect(
        applyProjectBrandBumpers({
          root: proj,
          targetRel: 'legacy-mpeg4.mp4',
          brandIntro: true,
          brandOutro: false,
          env,
          toolchain,
          renderFrames,
        }),
      ).rejects.toThrow(/h264\/yuv420p/);
      expect(sha256(fs.readFileSync(mpeg4))).toBe(mpeg4Sha);
    },
  );
});
