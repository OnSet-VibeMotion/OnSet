/**
 * concat.json 拼接回执、--strict-seams / --fail-on-degraded 与 review 揭露 smoothSeams 掩盖断层的端到端 CLI 测试。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as concat from '@onset/engine/concat';
import type * as mediaprobe from '@onset/engine/mediaprobe';
import type * as scene from '@onset/engine/scene';
import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { inspectConcatSeams } from './concat_receipt';
import { Buffer, hasFfmpeg, makeSceneDir, run, tempDir } from './testutil';

function makeUnjoinedProject(): { root: string; scenes: string; master: string } {
  const root = tempDir();
  const scenes = path.join(root, 'scenes');
  makeSceneDir(scenes, 'scene-001', 1, 'color=c=red:size=320x240:rate=30:duration=1');
  const second = makeSceneDir(scenes, 'scene-002', 1, 'color=c=blue:size=320x240:rate=30:duration=1');
  const json = JSON.parse(fs.readFileSync(path.join(second, 'scene.json'), 'utf8'));
  json.timing = {
    fps: 30,
    start_frame: 30,
    end_frame_exclusive: 60,
    plan: 'a'.repeat(64),
    phrases: '',
    chapter: 'c',
    enter: { peer: 'scene-001', device: 'match', bridge: '红色铺满画面' },
  };
  fs.writeFileSync(path.join(second, 'scene.json'), JSON.stringify(json));
  return { root, scenes, master: path.join(root, 'production', 'silent-master.mp4') };
}

describe('inspectConcatSeams unrounded threshold', () => {
  it('compares raw unrounded frameDifference against threshold before rounding for output', () => {
    const root = tempDir();
    const aPath = path.join(root, 'a.mp4');
    const bPath = path.join(root, 'b.mp4');
    fs.writeFileSync(aPath, 'a');
    fs.writeFileSync(bPath, 'b');
    const fakeTc = {
      countFrames: () => 30,
      frameDifferenceBetween: () => 19.999674,
    } as unknown as mediaprobe.Toolchain;
    const mkScene = (id: string, enterDevice = ''): scene.Scene =>
      ({
        id,
        directory: path.join(root, id),
        duration_seconds: 1,
        output: 'out.mp4',
        transcript: 't.srt',
        text: 't',
        renderer: '',
        film_style: '',
        plugin_skills: [],
        components: [],
        motion_effects: [],
        timing: enterDevice
          ? {
              fps: 30,
              start_frame: 30,
              end_frame_exclusive: 60,
              plan: 'a'.repeat(64),
              phrases: '',
              chapter: 'c',
              look: { background: '', surface: '', ink: '', accent: '', accent_2: '' },
              enter: {
                peer: 's1',
                device: enterDevice,
                bridge: 'b',
                cross_chapter: false,
                style_shift: '',
                peer_film_style: '',
              },
              exit: { peer: '', device: '', bridge: '', cross_chapter: false, style_shift: '', peer_film_style: '' },
            }
          : null,
        renderWorkers: 0,
        retryNote: '',
        examNote: '',
        fresh: false,
      }) as unknown as scene.Scene;

    const analysis = inspectConcatSeams({
      scenes: [mkScene('s1'), mkScene('s2', 'match')],
      inputs: [
        { id: 's1', path: aPath },
        { id: 's2', path: bPath },
      ],
      toolchain: fakeTc,
      fps: 30,
      smoothSeams: true,
      rootDir: root,
      scenesDir: path.join(root, 'scenes'),
      outPath: path.join(root, 'production', 'silent-master.mp4'),
    });
    expect(analysis.degraded).toBe(false);
    expect(analysis.smoothed).toEqual([]);
  });
});

describe.skipIf(!hasFfmpeg)('concat receipt, strict-seams gate & review unmasking', () => {
  it('writes SHA-256-bound concat.json with warnings and exposes degraded fields in --json output', async () => {
    const { root, scenes, master } = makeUnjoinedProject();
    const out = new Buffer();
    const err = new Buffer();
    const code = await execute(
      ['concat', scenes, '--out', master, '--canvas', '320x240', '--fps', '30', '--json'],
      out,
      err,
    );
    expect(code, err.text).toBe(0);

    const payload = JSON.parse(out.text);
    expect(payload.ok).toBe(true);
    expect(payload.data.degraded).toBe(true);
    expect(payload.data.degraded_ratio).toBe(1);
    expect(payload.data.seams_checked).toBe(false);
    expect(payload.data.warnings.length).toBeGreaterThanOrEqual(2);
    expect(payload.data.smoothed).toHaveLength(1);
    expect(payload.data.smoothed[0]).toMatchObject({
      from: 'scene-001',
      to: 'scene-002',
      device: 'match',
      fallback_mode: 'moving_dissolve_fallback',
      transition_engine: 'ffmpeg_moving_bridge',
      transition_primitive: 'match_cut_fallback',
      cinema_compliant: false,
      degraded: true,
    });
    expect(payload.data.smoothed[0].raw_difference).toBeGreaterThan(40);

    const receiptPath = path.join(root, 'production', 'concat.json');
    expect(payload.data.report_path).toBe(receiptPath);
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    expect(receipt.ok).toBe(true);
    expect(receipt.video_sha256).toBe(concat.hashVideoSha256Sync(master));
    expect(receipt.degraded).toBe(true);
    expect(receipt.seams_checked).toBe(false);
    expect(receipt.unverified_handoffs).toHaveLength(1);
    expect(receipt.unverified_handoffs[0].reason).toBe('seams_skipped');

    // review 读取 concat.json，识破 smoothSeams 将切点压成 ~0 差异的掩盖，必须判不合格！
    const reviewDir = path.join(root, 'production', 'review-silent');
    const revOut = new Buffer();
    const revErr = new Buffer();
    const revCode = await run(
      ['review', master, '--silent', '--scenes', scenes, '--fps', '30', '--out', reviewDir, '--thumb-width', '64'],
      revOut,
      revErr,
    );
    expect(revCode, `stdout: ${revOut.text}\nstderr: ${revErr.text}`).toBe(1);
    expect(revErr.text).toContain('moving_dissolve_fallback）掩盖真实断层');
    const reviewJson = JSON.parse(fs.readFileSync(path.join(reviewDir, 'review.json'), 'utf8'));
    expect(reviewJson.ok).toBe(false);
    expect(reviewJson.seam_degraded_count).toBe(1);
    expect(reviewJson.seams_skipped_count).toBe(1);
    expect(reviewJson.cuts[0]).toMatchObject({
      from: 'scene-001',
      to: 'scene-002',
      fallback_mode: 'moving_dissolve_fallback',
      transition_engine: 'ffmpeg_moving_bridge',
      transition_primitive: 'match_cut_fallback',
      cinema_compliant: false,
      degraded: true,
    });
    expect(reviewJson.cuts[0].raw_difference).toBeGreaterThan(40);
  });

  it('fails non-zero with --strict-seams and --fail-on-degraded alias, and passes once seams are verified', async () => {
    const { root, scenes, master } = makeUnjoinedProject();
    const customReport = path.join(root, 'production', 'custom-concat.json');

    // --strict-seams 阻断并仍落盘 ok=false 的回执
    let out = new Buffer();
    let err = new Buffer();
    expect(
      await run(
        [
          'concat',
          scenes,
          '--out',
          master,
          '--canvas',
          '320x240',
          '--fps',
          '30',
          '--report-json',
          customReport,
          '--strict-seams',
        ],
        out,
        err,
      ),
    ).toBe(1);
    expect(err.text).toContain('--strict-seams');
    expect(JSON.parse(fs.readFileSync(customReport, 'utf8')).ok).toBe(false);

    // --fail-on-degraded CLI 别名同样阻断
    out = new Buffer();
    err = new Buffer();
    expect(
      await run(
        ['concat', scenes, '--out', master, '--canvas', '320x240', '--fps', '30', '--fail-on-degraded'],
        out,
        err,
      ),
    ).toBe(1);
    expect(err.text).toContain('--strict-seams');

    // 把第二镜换成红色并运行 scene seams（joined），此时 --strict-seams 应干净通过
    makeSceneDir(scenes, 'scene-002', 1, 'color=c=red:size=320x240:rate=30:duration=1');
    const secondJson = JSON.parse(fs.readFileSync(path.join(scenes, 'scene-002', 'scene.json'), 'utf8'));
    secondJson.timing = {
      fps: 30,
      start_frame: 30,
      end_frame_exclusive: 60,
      plan: 'a'.repeat(64),
      phrases: '',
      chapter: 'c',
      enter: { peer: 'scene-001', device: 'match', bridge: '红色铺满画面' },
    };
    fs.writeFileSync(path.join(scenes, 'scene-002', 'scene.json'), JSON.stringify(secondJson));
    fs.writeFileSync(path.join(root, 'frame.md'), '---\ncanvas:\n  width_px: 320\n  height_px: 240\n  fps: 30\n---\n');
    fs.writeFileSync(path.join(root, 'onset.conf'), 'ORCHESTRATOR=codex\nRENDERER=codex\n');

    out = new Buffer();
    err = new Buffer();
    expect(await run(['scene', 'seams', scenes], out, err), err.text).toBe(0);

    out = new Buffer();
    err = new Buffer();
    expect(
      await execute(
        ['concat', scenes, '--out', master, '--canvas', '320x240', '--fps', '30', '--strict-seams', '--json'],
        out,
        err,
      ),
      err.text,
    ).toBe(0);
    const cleanPayload = JSON.parse(out.text);
    expect(cleanPayload.ok).toBe(true);
    expect(cleanPayload.data.degraded).toBe(false);
    expect(cleanPayload.data.seams_checked).toBe(true);
    expect(cleanPayload.data.warnings).toEqual([]);

    // 1) 重渲染后产物摘要变化：旧 seams-report.json 的 joined 记录必须失效，--smooth-seams=false --strict-seams 必须拦截
    makeSceneDir(scenes, 'scene-002', 1, 'color=c=blue:size=320x240:rate=30:duration=1');
    fs.writeFileSync(path.join(scenes, 'scene-002', 'scene.json'), JSON.stringify(secondJson));
    out = new Buffer();
    err = new Buffer();
    expect(
      await run(
        [
          'concat',
          scenes,
          '--out',
          master,
          '--canvas',
          '320x240',
          '--fps',
          '30',
          '--smooth-seams=false',
          '--strict-seams',
        ],
        out,
        err,
      ),
    ).toBe(1);
    expect(err.text).toContain('未执行 scene_seams');

    // 2) 仅遗留 seam/plate.png 不能替代有效 seams-report.json
    fs.rmSync(path.join(root, 'production', 'seams-report.json'), { force: true });
    fs.mkdirSync(path.join(scenes, 'scene-002', 'seam'), { recursive: true });
    fs.writeFileSync(path.join(scenes, 'scene-002', 'seam', 'plate.png'), 'leftover-plate');
    out = new Buffer();
    err = new Buffer();
    expect(
      await run(
        [
          'concat',
          scenes,
          '--out',
          master,
          '--canvas',
          '320x240',
          '--fps',
          '30',
          '--smooth-seams=false',
          '--strict-seams',
        ],
        out,
        err,
      ),
    ).toBe(1);
    expect(err.text).toContain('未执行 scene_seams');

    // 3) 修改交接配置（device 改为 pan）后，即使产物同为红色，旧 seams-report.json 仍须判失效
    makeSceneDir(scenes, 'scene-002', 1, 'color=c=red:size=320x240:rate=30:duration=1');
    fs.writeFileSync(path.join(scenes, 'scene-002', 'scene.json'), JSON.stringify(secondJson));
    out = new Buffer();
    err = new Buffer();
    expect(await run(['scene', 'seams', scenes], out, err), err.text).toBe(0);
    secondJson.timing.enter.device = 'pan';
    fs.writeFileSync(path.join(scenes, 'scene-002', 'scene.json'), JSON.stringify(secondJson));
    out = new Buffer();
    err = new Buffer();
    expect(
      await run(
        [
          'concat',
          scenes,
          '--out',
          master,
          '--canvas',
          '320x240',
          '--fps',
          '30',
          '--smooth-seams=false',
          '--strict-seams',
        ],
        out,
        err,
      ),
    ).toBe(1);
    expect(err.text).toContain('未执行 scene_seams');

    // 4) 旧 failed 记录在产物变化后不再错误保持 seams_failed，而是转为 seams_skipped
    const staleFailedPath = path.join(root, 'production', 'seams-report.json');
    concat.writeSeamsReportJSON(
      {
        schema_version: 1,
        recorded_at: new Date().toISOString(),
        scenes_dir: scenes,
        ok: false,
        total_handoffs: 1,
        fixed_count: 0,
        joined_count: 0,
        failed_count: 1,
        seams: [
          {
            from: 'scene-001',
            to: 'scene-002',
            device: 'pan',
            bridge: '红色铺满画面',
            from_sha256: '0'.repeat(64),
            to_sha256: '1'.repeat(64),
            status: 'failed',
            before: 70,
          },
        ],
      },
      staleFailedPath,
    );
    out = new Buffer();
    err = new Buffer();
    expect(
      await execute(['concat', scenes, '--out', master, '--canvas', '320x240', '--fps', '30', '--json'], out, err),
      err.text,
    ).toBe(0);
    const staleParsed = JSON.parse(out.text);
    expect(staleParsed.data.unverified_handoffs[0]?.reason).toBe('seams_skipped');
  });
});
