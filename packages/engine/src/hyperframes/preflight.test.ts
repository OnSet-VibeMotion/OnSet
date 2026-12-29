import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { formatPreflightReport, preflightHyperFramesScene } from './index';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-hf-preflight-'));
  dirs.push(dir);
  return dir;
}

describe('hyperframes static contract preflight', () => {
  it('passes real repo scene-kit example.html in milliseconds', () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
    const example = path.join(repoRoot, 'assets', 'shared', '.agents', 'skills', 'scene-kit', 'example.html');
    const result = preflightHyperFramesScene(example);
    expect(result.ok, formatPreflightReport(result)).toBe(true);
    expect(result.durationSeconds).toBe(10);
    expect(result.errors).toEqual([]);
    expect(result.elapsedMs).toBeLessThan(100);
  });

  it('passes valid data-no-timeline canvas stage and external script hook scenes', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      `<!doctype html><html><head><style>#root { position: relative; width: 1920px; height: 1080px; }</style></head>
<body><div id="root" data-composition-id="main" data-duration="4.5" data-width="1920" data-height="1080" data-no-timeline>
<canvas id="c"></canvas></div><script src="./anim.js"></script></body></html>`,
    );
    fs.writeFileSync(path.join(dir, 'anim.js'), `window.addEventListener('hf-seek', (e) => render(e.detail.time));`);
    const res = preflightHyperFramesScene(dir);
    expect(res.ok, formatPreflightReport(res)).toBe(true);
    expect(res.hasNoTimeline).toBe(true);
    expect(res.warnings).toEqual([]);
  });

  it('catches missing entry, missing root, missing/zero data-duration, and invalid dimensions', () => {
    const empty = tempDir();
    expect(preflightHyperFramesScene(empty).errors.map((e) => e.code)).toEqual(['missing-entry']);

    const noRoot = tempDir();
    fs.writeFileSync(path.join(noRoot, 'index.html'), '<html><body><div>plain</div></body></html>');
    expect(preflightHyperFramesScene(noRoot).errors.map((e) => e.code)).toEqual(['missing-composition-root']);

    const zeroDur = tempDir();
    fs.writeFileSync(
      path.join(zeroDur, 'index.html'),
      `<div id="root" data-composition-id="main" data-duration="0" data-width="-10" data-height="abc" data-no-timeline></div>`,
    );
    const r = preflightHyperFramesScene(zeroDur);
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining(['invalid-data-duration', 'invalid-stage-dimensions']),
    );
    const report = formatPreflightReport(r);
    expect(report).toContain('Fix:');
    expect(report).toContain('--skip-preflight');
  });

  it('catches missing timeline wiring even when hooks only appear in JS comments', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      `<div id="root" data-composition-id="main" data-duration="3"></div>
<script>
// window.__timelines['main'] = tl;
/* window.addEventListener('hf-seek', () => {}); */
const url = "https://example.com/a.js";
console.log(url);
</script>`,
    );
    const res = preflightHyperFramesScene(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.map((e) => e.code)).toContain('missing-timeline-wiring');
  });

  it('warns on unregistered paused GSAP timeline and checks root stage positioning', () => {
    const pausedDir = tempDir();
    fs.writeFileSync(
      path.join(pausedDir, 'index.html'),
      `<div id="root" data-composition-id="main" data-duration="3" style="position: relative"></div>
<script>const tl = gsap.timeline({ paused: true });</script>`,
    );
    const pausedRes = preflightHyperFramesScene(pausedDir);
    expect(pausedRes.ok).toBe(true);
    expect(pausedRes.warnings.map((w) => w.code)).toContain('paused-timeline-unregistered');

    const staticRoot = tempDir();
    fs.writeFileSync(
      path.join(staticRoot, 'index.html'),
      `<style>#root { position: static; } .badge { position: absolute; }</style>
<div id="root" data-composition-id="main" data-duration="3" data-no-timeline><div class="badge">hi</div></div>`,
    );
    expect(preflightHyperFramesScene(staticRoot).errors.map((e) => e.code)).toContain('static-stage-root');

    const unposRoot = tempDir();
    fs.writeFileSync(
      path.join(unposRoot, 'index.html'),
      `<style>.hud { position: absolute; top: 0; }</style>
<div id="root" data-composition-id="main" data-duration="3" data-no-timeline><canvas></canvas><div class="hud">hi</div></div>`,
    );
    expect(preflightHyperFramesScene(unposRoot).errors.map((e) => e.code)).toContain('unpositioned-stage-root');
  });
});
