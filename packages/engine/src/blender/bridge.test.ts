import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { load } from '../scene';
import { exportGlbForStage, renderBlenderToScene } from './bridge';
import type { ExecFileFn } from './exec';
import { BlenderProcessError, type BlenderRunResult, type RunBlenderOptions } from './runner';
import { writeBlenderScene } from './scene_wrapper';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-blender-bridge-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function success(data: Record<string, unknown>): BlenderRunResult {
  return { ok: true, code: 0, data, stdout: '', stderr: '', executable: '/mock/blender' };
}

function blendFile(root: string): string {
  const file = path.join(root, 'shot.blend');
  fs.writeFileSync(file, 'blend');
  return file;
}

describe('Mode A: GLB to Three.js Cinema PBR stage', () => {
  it('writes a QA manifest and ready-to-paste Cinema PBR snippet', async () => {
    const root = tempDir();
    const out = path.join(root, 'product.glb');
    let invocation: RunBlenderOptions | undefined;
    const result = await exportGlbForStage({
      blend: blendFile(root),
      out,
      objects: ['Chair', 'Lamp'],
      maxTriangles: 5000,
      requirePass: true,
      runnerFn: async (opts) => {
        invocation = opts;
        fs.writeFileSync(out, 'glb-binary');
        return success({
          ok: true,
          pass: true,
          triangle_count: 1200,
          bounds: { min: [-1, -2, -3], max: [1, 2, 5] },
          uv_layers: ['UVMap'],
          materials: ['Ceramic'],
          missing_textures: [],
        });
      },
    });
    expect(invocation).toMatchObject({
      tool: 'export_glb_qa',
      requirePass: true,
      args: ['--out', out, '--objects', 'Chair', 'Lamp', '--max-triangles', '5000'],
    });
    expect(result.manifest).toMatchObject({
      triangleCount: 1200,
      hasUVs: true,
      hasMaterials: true,
      recommended: { scale: 0.25, groundOffset: 0.75, upAxis: 'Y' },
    });
    expect(JSON.parse(fs.readFileSync(result.manifestPath, 'utf8')).kind).toBe('onset-blender-glb-asset');
    const snippet = fs.readFileSync(result.snippetPath, 'utf8');
    expect(snippet).toContain('GLTFLoader');
    expect(snippet).toContain('createCinemaStage');
    expect(snippet).toContain('enforceScenePBR');
    expect(snippet).toContain('./product.glb');
    expect(snippet).toContain('asset.position.y += 0.75');
  });

  it('fails closed with code 3 on QA rejection and code 1 on a missing GLB', async () => {
    const root = tempDir();
    const blend = blendFile(root);
    await expect(
      exportGlbForStage({
        blend,
        out: path.join(root, 'bad.glb'),
        runnerFn: async () => success({ ok: true, pass: false, issues: ['missing textures'] }),
      }),
    ).rejects.toMatchObject({ code: 3 });
    await expect(
      exportGlbForStage({
        blend,
        out: path.join(root, 'missing.glb'),
        runnerFn: async () =>
          success({ ok: true, pass: true, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, triangle_count: 3 }),
      }),
    ).rejects.toMatchObject({ code: 1 });
  });

  it('preserves Blender protocol errors from the runner', async () => {
    const root = tempDir();
    await expect(
      exportGlbForStage({
        blend: blendFile(root),
        out: path.join(root, 'asset.glb'),
        runnerFn: async () => ({ ...success({ ok: false }), ok: false, code: 2, error: 'not installed' }),
      }),
    ).rejects.toBeInstanceOf(BlenderProcessError);
  });
});

describe('Mode B: offline frames to HyperFrames scene', () => {
  it('encodes exact frames and writes safe-area scene metadata and deterministic plate playback', async () => {
    const root = tempDir();
    const blend = blendFile(root);
    const out = path.join(root, 'frames');
    const sceneDir = path.join(root, 'scenes', 'blender-shot');
    let ffmpegArgs: readonly string[] = [];
    const runnerFn = vi.fn(async (opts: RunBlenderOptions) => {
      const outDir = String(opts.args![opts.args!.indexOf('--out') + 1]);
      fs.mkdirSync(outDir, { recursive: true });
      const outputs = [1, 2].map((frame) => {
        const filename = path.join(outDir, `frame-${String(frame).padStart(6, '0')}.png`);
        fs.writeFileSync(filename, 'png');
        return { frame, path: filename, sec_per_image: 0.25 };
      });
      return success({ ok: true, outputs });
    });
    const execFileFn: ExecFileFn = async (file, args) => {
      expect(file).toBe('ffmpeg');
      ffmpegArgs = args;
      fs.mkdirSync(path.dirname(args.at(-1)!), { recursive: true });
      fs.writeFileSync(args.at(-1)!, 'mp4');
      return { stdout: '', stderr: '' };
    };
    const result = await renderBlenderToScene({
      blend,
      out,
      projectDir: root,
      width: 1920,
      height: 1080,
      fps: 30,
      frames: '1-2',
      engine: 'BLENDER_EEVEE',
      preset: 'preview',
      samples: 8,
      safeArea: '0.05,0.25,0.1,0.2',
      toScene: sceneDir,
      runnerFn,
      execFileFn,
    });
    expect(runnerFn.mock.calls[0]![0].args).toEqual([
      '--out',
      out,
      '--engine',
      'BLENDER_EEVEE',
      '--preset',
      'preview',
      '--res',
      '1920',
      '1080',
      '--frames',
      '1-2',
      '--samples',
      '8',
      '--safe-area',
      '0.05,0.25,0.1,0.2',
    ]);
    expect(ffmpegArgs.some((arg) => arg.endsWith('frame-%06d.png'))).toBe(true);
    expect(ffmpegArgs).toContain('libx264');
    expect(ffmpegArgs[ffmpegArgs.indexOf('-framerate') + 1]).toBe('30');
    expect(result.scene?.videoPath).toBe(path.join(fs.realpathSync(sceneDir), 'blender.mp4'));
    const html = fs.readFileSync(result.scene!.indexPath, 'utf8');
    expect(html).toContain('window.ONSET_SCENE');
    expect(html).toContain('window.__blenderSeek');
    expect(html).toContain("addEventListener('hf-seek'");
    expect(html).toContain('id="hud"');
    expect(html).toContain('Blender / BLENDER_EEVEE');
    const metadata = JSON.parse(fs.readFileSync(result.scene!.metadataPath, 'utf8'));
    expect(metadata).toMatchObject({ scene_id: 'blender-shot', frames: 2, fps: 30, duration_seconds: 2 / 30 });
    expect(metadata.handoff.scene_global).toBe('window.ONSET_SCENE');
    expect(metadata.safe_area.main_content.right_px).toBe(480);
    const loaded = load(sceneDir);
    expect(loaded).toMatchObject({ id: 'blender-shot', output: 'blender.mp4', duration_seconds: 2 / 30 });
  });

  it('keeps an alpha PNG sequence as the delivered output without invoking FFmpeg', async () => {
    const root = tempDir();
    const out = path.join(root, 'frames');
    const exec = vi.fn<ExecFileFn>();
    const result = await renderBlenderToScene({
      blend: blendFile(root),
      out,
      width: 64,
      height: 48,
      transparent: true,
      alphaFormat: 'png',
      runnerFn: async () => {
        fs.mkdirSync(out, { recursive: true });
        const frame = path.join(out, 'frame-000001.png');
        fs.writeFileSync(frame, 'png');
        return success({ ok: true, outputs: [{ frame: 1, path: frame }] });
      },
      execFileFn: exec,
    });
    expect(exec).not.toHaveBeenCalled();
    expect(result.videoPath).toBe(out);
    expect(JSON.parse(fs.readFileSync(result.manifestPath, 'utf8')).video).toBe(out);
  });

  it('waits for the video seek before HyperFrames captures a frame', async () => {
    const root = tempDir();
    const scene = writeBlenderScene({
      sceneDir: root,
      sourceBlend: 'shot.blend',
      engine: 'CYCLES',
      fps: 30,
      frameCount: 60,
      width: 64,
      height: 48,
      videoPath: path.join(root, 'blender.mp4'),
      transparent: false,
    });
    const source = /<script>([\s\S]*?)<\/script>/.exec(fs.readFileSync(scene.indexPath, 'utf8'))![1]!;
    const videoListeners = new Map<string, Set<() => void>>();
    const windowListeners = new Map<string, (event: any) => void>();
    let currentTime = 0;
    const video = {
      readyState: 2,
      seeking: false,
      get currentTime() {
        return currentTime;
      },
      set currentTime(value: number) {
        currentTime = value;
        this.seeking = true;
      },
      pause() {},
      addEventListener(name: string, fn: () => void) {
        const listeners = videoListeners.get(name) ?? new Set<() => void>();
        listeners.add(fn);
        videoListeners.set(name, listeners);
      },
      removeEventListener(name: string, fn: () => void) {
        videoListeners.get(name)?.delete(fn);
      },
    };
    const label = { textContent: '' };
    const windowObject: Record<string, any> = {
      addEventListener: (name: string, fn: (event: any) => void) => windowListeners.set(name, fn),
    };
    vm.runInNewContext(source, {
      window: windowObject,
      document: { getElementById: (id: string) => (id === 'plate' ? video : label) },
    });
    const pending: Promise<number>[] = [];
    windowListeners.get('hf-seek')!({
      detail: { time: 0.5, waitUntil: (promise: Promise<number>) => pending.push(promise) },
    });
    expect(pending).toHaveLength(1);
    expect(video.seeking).toBe(true);
    video.seeking = false;
    for (const listener of videoListeners.get('seeked')!) listener();
    await expect(pending[0]).resolves.toBe(0.5);
    expect(label.textContent).toBe('FRAME 000015');
    expect(videoListeners.get('seeked')!.size).toBe(0);
  });

  it('rejects scene path escape before starting Blender', async () => {
    const root = tempDir();
    const runnerFn = vi.fn();
    await expect(
      renderBlenderToScene({
        blend: blendFile(root),
        out: path.join(root, 'frames'),
        projectDir: root,
        width: 64,
        height: 48,
        toScene: `${root}-outside`,
        runnerFn,
      }),
    ).rejects.toThrow('项目目录内');
    expect(runnerFn).not.toHaveBeenCalled();
  });

  it('rejects non-contiguous frames before invoking FFmpeg', async () => {
    const root = tempDir();
    const out = path.join(root, 'frames');
    const exec = vi.fn<ExecFileFn>();
    await expect(
      renderBlenderToScene({
        blend: blendFile(root),
        out,
        width: 64,
        height: 48,
        frames: '1,3',
        runnerFn: async () => {
          fs.mkdirSync(out, { recursive: true });
          for (const frame of [1, 3]) fs.writeFileSync(path.join(out, `frame-00000${frame}.png`), 'png');
          return success({
            ok: true,
            outputs: [1, 3].map((frame) => ({ frame, path: path.join(out, `frame-00000${frame}.png`) })),
          });
        },
        execFileFn: exec,
      }),
    ).rejects.toThrow('连续帧');
    expect(exec).not.toHaveBeenCalled();
  });
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const hasFfprobe = spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
describe.skipIf(!hasFfmpeg || !hasFfprobe)('real FFmpeg PNG sequence integration', () => {
  it('creates a frame-exact MP4 and loadable HyperFrames scene without Blender installed', () => {
    const root = tempDir();
    const out = path.join(root, 'frames');
    fs.mkdirSync(out, { recursive: true });
    const made = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=64x48:rate=3:duration=1',
        '-start_number',
        '1',
        path.join(out, 'frame-%06d.png'),
      ],
      { encoding: 'utf8' },
    );
    expect(made.status, made.stderr).toBe(0);
    return renderBlenderToScene({
      blend: blendFile(root),
      out,
      projectDir: root,
      width: 64,
      height: 48,
      fps: 3,
      frames: '1-3',
      toScene: path.join(root, 'scene'),
      runnerFn: async () =>
        success({
          ok: true,
          outputs: [1, 2, 3].map((frame) => ({ frame, path: path.join(out, `frame-00000${frame}.png`) })),
        }),
    }).then((result) => {
      const probe = spawnSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-count_frames',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=nb_read_frames,r_frame_rate,width,height',
          '-of',
          'json',
          result.videoPath,
        ],
        { encoding: 'utf8' },
      );
      expect(probe.status, probe.stderr).toBe(0);
      expect(JSON.parse(probe.stdout).streams[0]).toMatchObject({
        nb_read_frames: '3',
        r_frame_rate: '3/1',
        width: 64,
        height: 48,
      });
      expect(fs.existsSync(result.scene!.indexPath)).toBe(true);
    });
  }, 30_000);
});
