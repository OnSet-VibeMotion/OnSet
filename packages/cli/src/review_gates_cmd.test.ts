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
});
