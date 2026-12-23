import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hashFileSha256Sync } from '@onset/engine/sceneqa';
import { afterEach, describe, expect, it } from 'vitest';
import { execute } from './cli';
import type { Out } from './cobra';
import { describeToolCatalog, searchTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const tempDirs: string[] = [];

function mkTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-review-gates-cli-'));
  tempDirs.push(dir);
  return dir;
}

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeOut(): Out & { text: () => string } {
  const chunks: string[] = [];
  return {
    write: (chunk: string) => {
      chunks.push(chunk);
    },
    text: () => chunks.join(''),
  };
}

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out = makeOut();
  const err = makeOut();
  const code = await execute(args, out, err);
  return { code, stdout: out.text(), stderr: err.text() };
}

describe('review director QA gates CLI & compact MCP +0 B budget', () => {
  const newOpNames = ['review_anti_slideshow', 'review_join_profile', 'review_deliver_gate', 'review_spatial_lint'];

  it('keeps compact MCP core schema delta at +0 B while making all 4 ops searchable via tool_search', () => {
    const catalog = describeToolCatalog('orchestrator');
    const exposedNames = new Set(catalog.exposed.map((t) => t.name));
    const allNames = new Set(catalog.all.map((t) => t.name));

    for (const opName of newOpNames) {
      expect(CompactCoreOps.has(opName), `${opName} must NOT enter CompactCoreOps`).toBe(false);
      expect(exposedNames.has(opName), `${opName} must NOT appear in eager compact tool list`).toBe(false);
      expect(allNames.has(opName), `${opName} must remain in full catalog`).toBe(true);
      expect(catalog.routedNames.has(opName), `${opName} must route via tool_call`).toBe(true);
    }

    const searchRes = searchTools(catalog, { category: 'validate', limit: 30 });
    expect(searchRes.isError).toBe(false);
    for (const opName of newOpNames) {
      expect(searchRes.text).toContain(opName);
    }
  });

  it('runs onset review anti-slideshow with --json and --strict', async () => {
    const dir = mkTmp();
    const planPath = path.join(dir, 'plan.json');
    fs.writeFileSync(
      planPath,
      JSON.stringify({
        shots: [
          { id: 's1', duration_seconds: 3, layout: 'typography-card', background: '#000000' },
          { id: 's2', duration_seconds: 3, transition_in: 'fade', layout: 'typography-card', background: '#000000' },
          { id: 's3', duration_seconds: 3, transition_in: 'fade', layout: 'typography-card', background: '#000000' },
          { id: 's4', duration_seconds: 3, transition_in: 'fade', layout: 'typography-card', background: '#000000' },
        ],
      }),
    );

    const soft = await runCli(['review', 'anti-slideshow', planPath, '--json']);
    expect(soft.code).toBe(0);
    const parsed = JSON.parse(soft.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.verdict).toBe('fail');
    expect(parsed.data.carriedRatio).toBe(0);

    const strict = await runCli(['review', 'anti-slideshow', planPath, '--strict', '--json']);
    expect(strict.code).toBe(1);
    expect(JSON.parse(strict.stdout).ok).toBe(false);
  });

  it('runs onset review deliver-gate record, verify, and stale_hash rejection', async () => {
    const dir = mkTmp();
    const video = path.join(dir, 'final.mp4');
    fs.writeFileSync(video, 'mp4-v1-bytes');
    const reviewFile = path.join(dir, 'review.json');
    fs.writeFileSync(reviewFile, JSON.stringify({ ok: true, video_sha256: hashFileSha256Sync(video), problems: [] }));

    const rec = await runCli([
      'review',
      'deliver-gate',
      video,
      '--project-root',
      dir,
      '--record',
      '--evidence',
      reviewFile,
      '--json',
    ]);
    expect(rec.code).toBe(0);
    expect(JSON.parse(rec.stdout).data.receipt.ok).toBe(true);

    const okRes = await runCli(['review', 'deliver-gate', video, '--project-root', dir, '--json']);
    expect(okRes.code).toBe(0);
    expect(JSON.parse(okRes.stdout).data.status).toBe('passed');

    fs.writeFileSync(video, 'mp4-v2-mutated');
    const staleRes = await runCli(['review', 'deliver-gate', video, '--project-root', dir, '--json']);
    expect(staleRes.code).toBe(1);
    expect(JSON.parse(staleRes.stdout).error).toContain('stale_hash');
  });

  it('runs onset review spatial-lint on bad and clean Three.js HTML files', async () => {
    const dir = mkTmp();
    const badHtml = path.join(dir, 'bad.html');
    fs.writeFileSync(
      badHtml,
      `<!doctype html><script>
      const c = new THREE.PerspectiveCamera(45, 1.77, 0, 100);
      const m = new THREE.MeshStandardMaterial({ color: 0xffffff });
      const x = Math.random();
      </script>`,
    );
    const badRes = await runCli(['review', 'spatial-lint', badHtml, '--json']);
    expect(badRes.code).toBe(1);
    expect(JSON.parse(badRes.stdout).ok).toBe(false);

    const goodHtml = path.join(dir, 'good.html');
    fs.writeFileSync(
      goodHtml,
      `<!doctype html><script>
      const c = new THREE.PerspectiveCamera(45, 1.77, 0.1, 100);
      c.position.set(0, 2, 6);
      c.lookAt(0, 0, 0);
      const l = new THREE.DirectionalLight(0xffffff, 1);
      const m = new THREE.MeshStandardMaterial({ color: 0x38bdf8 });
      </script>`,
    );
    const goodRes = await runCli(['review', 'spatial-lint', goodHtml, '--json']);
    expect(goodRes.code).toBe(0);
    const data = JSON.parse(goodRes.stdout).data;
    expect(data.is_three_scene).toBe(true);
    expect(data.ok).toBe(true);
  });

  it.skipIf(!hasFfmpeg())('runs end-to-end onset review join-profile CLI smoke test on real FFmpeg MP4', async () => {
    const dir = mkTmp();
    const mp4 = path.join(dir, 'smoke.mp4');
    const reportPath = path.join(dir, 'join-profile.json');
    const filter = [
      'color=c=#122244:s=320x180:r=30:d=1.2[bg_a]',
      'color=c=white:s=30x30:r=30:d=1.2[box_a]',
      "[bg_a][box_a]overlay=x='16+t*80':y=70:shortest=1[a]",
      'color=c=#e8a820:s=320x180:r=30:d=1.2[b]',
      'color=c=#187858:s=320x180:r=30:d=1.2[c]',
      '[b][c]xfade=transition=fade:duration=0.4:offset=0.8[bc]',
      '[a][bc]concat=n=2:v=1:a=0,format=yuv420p[v]',
    ].join(';');
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-filter_complex',
        filter,
        '-map',
        '[v]',
        '-c:v',
        'libx264',
        '-crf',
        '18',
        mp4,
      ],
      { stdio: 'pipe' },
    );

    const res = await runCli(['review', 'join-profile', mp4, '--report-json', reportPath, '--json']);
    expect(res.code).toBe(0);
    const payload = JSON.parse(res.stdout);
    expect(payload.ok).toBe(true);
    expect(payload.data.summary.hardCutCount).toBe(1);
    expect(payload.data.summary.softJoinCount).toBe(1);
    expect(fs.existsSync(reportPath)).toBe(true);
  });

  it.skipIf(!hasFfmpeg())(
    'cross-checks onset review join-profile --scenes --strict against declared handoff & motion_effects',
    async () => {
      const dir = mkTmp();
      const mp4 = path.join(dir, 'film.mp4');
      const reportPath = path.join(dir, 'join-profile-scenes.json');
      // 0..1.2s (36f): navy -> hard cut at frame 36 -> 1.2..2.2s (30f) gold -> 0.4s xfade (frames ~60..72) -> emerald (total 96f)
      const filter = [
        'color=c=#122244:s=320x180:r=30:d=1.2[a]',
        'color=c=#e8a820:s=320x180:r=30:d=1.2[b]',
        'color=c=#187858:s=320x180:r=30:d=1.2[c]',
        '[b][c]xfade=transition=fade:duration=0.4:offset=0.8[bc]',
        '[a][bc]concat=n=2:v=1:a=0,format=yuv420p[v]',
      ].join(';');
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-filter_complex',
          filter,
          '-map',
          '[v]',
          '-c:v',
          'libx264',
          '-crf',
          '18',
          mp4,
        ],
        { stdio: 'pipe' },
      );

      fs.writeFileSync(path.join(dir, 'frame.md'), '---\ncanvas:\n  width_px: 320\n  height_px: 180\n  fps: 30\n---\n');
      const scenesRoot = path.join(dir, 'scenes');
      const writeTestScene = (id: string, dur: number, extra: Record<string, unknown> = {}) => {
        const sdir = path.join(scenesRoot, id);
        fs.mkdirSync(sdir, { recursive: true });
        fs.writeFileSync(path.join(sdir, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:03,200\nhello\n');
        fs.writeFileSync(
          path.join(sdir, 'scene.json'),
          JSON.stringify({
            id,
            duration_seconds: dur,
            output: 'out.mp4',
            transcript: 'transcript.srt',
            text: 'hi',
            ...extra,
          }),
        );
      };

      // scene-002 declares pan handoff on boundary 36 (which is actually a hard_cut -> mismatch);
      // scene-003 declares flood + motion-prompt:017 on boundary 66 (which is actually a soft_join -> matched).
      writeTestScene('scene-001', 1.2);
      writeTestScene('scene-002', 1.0, {
        timing: {
          fps: 30,
          start_frame: 36,
          end_frame_exclusive: 66,
          plan: 'a'.repeat(64),
          enter: { peer: 'scene-001', device: 'pan', bridge: '横移衔接' },
        },
      });
      writeTestScene('scene-003', 1.0, {
        motion_effects: ['motion-prompt:017'],
        timing: {
          fps: 30,
          start_frame: 66,
          end_frame_exclusive: 96,
          plan: 'a'.repeat(64),
          enter: { peer: 'scene-002', device: 'flood', bridge: '色块铺满' },
        },
      });

      const nonStrict = await runCli([
        'review',
        'join-profile',
        mp4,
        '--scenes',
        scenesRoot,
        '--report-json',
        reportPath,
        '--json',
      ]);
      expect(nonStrict.code).toBe(0);
      const nonStrictData = JSON.parse(nonStrict.stdout).data;
      expect(nonStrictData.ok).toBe(false);
      expect(nonStrictData.segment_comparison.ok).toBe(false);
      expect(nonStrictData.segment_comparison.mismatchCount).toBe(1);
      expect(nonStrictData.segment_comparison.mismatches[0].to).toBe('scene-002');
      const writtenReport = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      expect(writtenReport.ok).toBe(false);
      expect(writtenReport.segment_comparison.mismatchCount).toBe(1);

      // 交付证据锁（deliver-gate）读取带 ok=false 的 join-profile.json 时必须拒绝签发通过收据。
      const deliverFail = await runCli([
        'review',
        'deliver-gate',
        mp4,
        '--project-root',
        dir,
        '--record',
        '--evidence',
        reportPath,
        '--json',
      ]);
      expect(deliverFail.code).toBe(1);

      const strictFail = await runCli(['review', 'join-profile', mp4, '--scenes', scenesRoot, '--strict', '--json']);
      expect(strictFail.code).toBe(1);
      expect(JSON.parse(strictFail.stdout).ok).toBe(false);

      // timing.fps (15) 与视频实测 fps (30) 不同时，应按比例换算边界帧号而非直接复用 timing 帧数。
      writeTestScene('scene-001', 1.2, {
        timing: { fps: 15, start_frame: 0, end_frame_exclusive: 18, plan: 'a'.repeat(64) },
      });
      writeTestScene('scene-002', 1.0, {
        timing: {
          fps: 15,
          start_frame: 18,
          end_frame_exclusive: 33,
          plan: 'a'.repeat(64),
          enter: { peer: 'scene-001', device: 'pan', bridge: '横移衔接' },
        },
      });
      const rescaledFail = await runCli(['review', 'join-profile', mp4, '--scenes', scenesRoot, '--strict', '--json']);
      expect(rescaledFail.code).toBe(1);
      writeTestScene('scene-001', 1.2);

      // Remove the pan handoff on scene-002 so boundary 36 allows hard_cut, and add a cheesy preset on scene-003:
      // strict mode must still pass (advisories are non-blocking) while surfacing the restraint advisory.
      writeTestScene('scene-002', 1.0);
      writeTestScene('scene-003', 1.0, {
        motion_effects: ['motion-prompt:139'],
        timing: {
          fps: 30,
          start_frame: 66,
          end_frame_exclusive: 96,
          plan: 'a'.repeat(64),
          enter: { peer: 'scene-002', device: 'flood', bridge: '色块铺满' },
        },
      });
      const strictPass = await runCli(['review', 'join-profile', mp4, '--scenes', scenesRoot, '--strict', '--json']);
      expect(strictPass.code).toBe(0);
      const strictData = JSON.parse(strictPass.stdout).data;
      expect(strictData.segment_comparison.ok).toBe(true);
      expect(strictData.segment_comparison.advisories).toHaveLength(1);
      expect(strictData.segment_comparison.advisories[0].code).toBe('cheesy_preset_transition');
    },
  );
});
