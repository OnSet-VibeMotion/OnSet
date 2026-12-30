import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { audioStream, type Toolchain, videoStream } from '../mediaprobe';
import { assembleBlenderShots, planBlenderAssembly, resolveAssembleInputs } from './multishot-assemble';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-multishot-assemble-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function mockToolchain(
  probeOverrides: Record<
    string,
    { width: number; height: number; fps: number; codec?: string; hasAudio?: boolean }
  > = {},
): Toolchain {
  return {
    probe: (file: string) => {
      const cfg = probeOverrides[path.basename(file)] ?? { width: 1920, height: 1080, fps: 30, codec: 'h264' };
      return {
        path: file,
        duration_seconds: 2,
        video: videoStream({
          codec: cfg.codec ?? 'h264',
          width_px: cfg.width,
          height_px: cfg.height,
          pixel_format: 'yuv420p',
          fps_num: cfg.fps,
          fps_den: 1,
          duration_seconds: 2,
        }),
        audio: cfg.hasAudio
          ? audioStream({ codec: 'aac', sample_rate: 48000, channels: 2, duration_seconds: 2 })
          : null,
      };
    },
    countFrames: () => 120,
  } as unknown as Toolchain;
}

describe('multi-shot Blender assembly & cues.json subtitle orchestration', () => {
  it('discovers ordered shots from flat mp4 dirs, scene subdirs, and manifest JSON', () => {
    const flatDir = tempDir();
    fs.writeFileSync(path.join(flatDir, '02-mid.mp4'), 'b');
    fs.writeFileSync(path.join(flatDir, '01-open.mp4'), 'a');
    fs.writeFileSync(path.join(flatDir, '.hidden.mp4'), 'x');
    expect(resolveAssembleInputs(flatDir).shots.map((s) => s.id)).toEqual(['01-open', '02-mid']);

    const sceneRoot = tempDir();
    fs.mkdirSync(path.join(sceneRoot, 'shot-a'), { recursive: true });
    fs.writeFileSync(path.join(sceneRoot, 'shot-a', 'blender.mp4'), 'a');
    fs.mkdirSync(path.join(sceneRoot, 'shot-b'), { recursive: true });
    fs.writeFileSync(path.join(sceneRoot, 'shot-b', 'custom.mp4'), 'b');
    fs.writeFileSync(path.join(sceneRoot, 'shot-b', 'scene.json'), JSON.stringify({ output: 'custom.mp4' }));
    fs.mkdirSync(path.join(sceneRoot, 'shot-c'), { recursive: true });
    fs.writeFileSync(path.join(sceneRoot, 'shot-c', 'plate.mp4'), 'c');
    fs.writeFileSync(
      path.join(sceneRoot, 'shot-c', 'render-manifest.json'),
      JSON.stringify({ video: path.join(sceneRoot, 'shot-c', 'plate.mp4') }),
    );
    expect(resolveAssembleInputs(sceneRoot).shots.map((s) => path.basename(s.path))).toEqual([
      'blender.mp4',
      'custom.mp4',
      'plate.mp4',
    ]);

    const manifestPath = path.join(sceneRoot, 'shots.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        canvas: '1080x1920',
        fps: 30,
        shots: [{ id: 'intro', video: 'shot-b/custom.mp4' }, 'shot-a/blender.mp4'],
      }),
    );
    const resolved = resolveAssembleInputs(manifestPath);
    expect(resolved.sourceKind).toBe('manifest');
    expect(resolved.shots.map((s) => s.id)).toEqual(['intro', 'blender']);
  });

  it('plans offline dry-run with cues.json subtitles and honors noSubtitles override', () => {
    const root = tempDir();
    const s1 = path.join(root, 'shot-01.mp4');
    const cues = path.join(root, 'cues.json');
    fs.writeFileSync(s1, 'mp4');
    fs.writeFileSync(cues, JSON.stringify({ cues: [{ start: 0, end: 1.5, text: '片场多镜头合成' }] }));
    const manifest = path.join(root, 'manifest.json');
    fs.writeFileSync(
      manifest,
      JSON.stringify({ canvas: '1080x1920', fps: 30, shots: ['shot-01.mp4'], subtitles: 'cues.json' }),
    );

    const planned = planBlenderAssembly({ input: manifest, out: path.join(root, 'film.mp4') });
    expect(planned.stages).toEqual(['concat', 'subtitles-ass']);
    expect(planned.cue_count).toBe(1);
    expect(planned.subtitle_layout?.aspect).toBe('portrait');

    const muted = planBlenderAssembly({
      input: manifest,
      out: path.join(root, 'film.mp4'),
      noSubtitles: true,
    });
    expect(muted.stages).toEqual(['concat']);
    expect(muted.cue_count).toBe(0);
    expect(muted.subtitles).toBeUndefined();
  });

  it('chains concat -> audio-mix -> subtitles-ass -> brand-bumper in exact order', async () => {
    const root = tempDir();
    const shot1 = path.join(root, '01.mp4');
    const shot2 = path.join(root, '02.mp4');
    const voice = path.join(root, 'voice.wav');
    const cues = path.join(root, 'cues.json');
    const out = path.join(root, 'final.mp4');
    fs.writeFileSync(shot1, 's1');
    fs.writeFileSync(shot2, 's2');
    fs.writeFileSync(voice, 'wav');
    fs.writeFileSync(cues, JSON.stringify([{ start: 0.2, end: 1.8, text: 'Blender 5.3 OptiX' }]));

    const manifest = path.join(root, 'shots.json');
    fs.writeFileSync(manifest, JSON.stringify({ width: 1920, height: 1080, fps: 30, shots: ['01.mp4', '02.mp4'] }));

    const order: string[] = [];
    const result = await assembleBlenderShots({
      input: manifest,
      out,
      subtitles: cues,
      voice,
      brandIntro: true,
      brandOutro: true,
      toolchain: mockToolchain({ '02.mp4': { width: 1920, height: 1080, fps: 30, codec: 'hevc' } }),
      concatRunner: {
        normalize: vi.fn(async (_src, dest) => {
          order.push('normalize');
          fs.writeFileSync(dest, 'norm');
        }),
        concat: vi.fn(async (paths, dest) => {
          order.push(`concat:${paths.length}`);
          fs.writeFileSync(dest, 'concat');
        }),
      },
      mixProgramFn: vi.fn(async (_tc, opts) => {
        order.push('audio-mix');
        const cand = path.join(opts.directory, 'candidate.mp4');
        fs.writeFileSync(cand, 'mixed');
        return { ok: true, problems: [], hints: [] } as unknown as Awaited<
          ReturnType<NonNullable<Parameters<typeof assembleBlenderShots>[0]['mixProgramFn']>>
        >;
      }),
      burnSubtitlesFn: vi.fn(async (args) => {
        order.push(`subtitles-ass:${args.hasAudio}`);
        expect(fs.readFileSync(args.assPath, 'utf8')).toContain('Blender 5.3 OptiX');
        fs.writeFileSync(args.outputVideo, 'subtitled');
      }),
      stitchBumpersFn: vi.fn(async (opts) => {
        order.push('brand-bumper');
        fs.writeFileSync(opts.dest, 'branded');
        return {
          dest: opts.dest,
          brandIntro: true,
          brandOutro: true,
          introFrames: 50,
          outroFrames: 74,
          mainFrames: 120,
          totalFrames: 244,
          introDurationSeconds: 1.67,
          outroDurationSeconds: 2.47,
          hasAudio: true,
          cacheHits: {},
        };
      }),
    });

    expect(order).toEqual(['normalize', 'concat:2', 'audio-mix', 'subtitles-ass:true', 'brand-bumper']);
    expect(result.dry_run).toBe(false);
    if (!result.dry_run) {
      expect(result.normalized_shots).toEqual(['02']);
      expect(result.cue_count).toBe(1);
      expect(result.has_audio).toBe(true);
      expect(fs.existsSync(result.ass_path!)).toBe(true);
      expect(fs.existsSync(result.manifest_path)).toBe(true);
      expect(fs.readFileSync(out, 'utf8')).toBe('branded');
    }
  });

  it('fails fast on concat.analyze blocking resolution mismatch without invoking concat', async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, '01.mp4'), 'a');
    const concatFn = vi.fn();
    await expect(
      assembleBlenderShots({
        input: root,
        out: path.join(root, 'out.mp4'),
        width: 1920,
        height: 1080,
        fps: 30,
        toolchain: mockToolchain({ '01.mp4': { width: 1280, height: 720, fps: 30 } }),
        concatRunner: { normalize: vi.fn(), concat: concatFn },
      }),
    ).rejects.toThrow(/分辨率/);
    expect(concatFn).not.toHaveBeenCalled();
  });
});
