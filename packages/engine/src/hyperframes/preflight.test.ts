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

  it('handles regex literals containing /*, mounted script URLs, and HTML strings inside scripts', () => {
    const regexDir = tempDir();
    fs.writeFileSync(
      path.join(regexDir, 'index.html'),
      `<div id="stage" data-composition-id="main" data-duration="3" style="position: relative"></div>
<script>
const re = /[/*]/;
window.__timelines['main'] = { re };
</script>`,
    );
    expect(preflightHyperFramesScene(regexDir).ok).toBe(true);

    const project = tempDir();
    fs.writeFileSync(path.join(project, 'onset.conf'), 'ORCHESTRATOR=codex\nRENDERER=claude\n');
    const vendor = path.join(project, 'vendor');
    const mountedScene = path.join(project, 'scenes', 'shot-a');
    fs.mkdirSync(vendor, { recursive: true });
    fs.mkdirSync(mountedScene, { recursive: true });
    fs.writeFileSync(path.join(vendor, 'anim.js'), `window.__timelines['main'] = {};`);
    for (const src of ['/vendor/anim.js', '/_shared/vendor/anim.js']) {
      fs.writeFileSync(
        path.join(mountedScene, 'index.html'),
        `<div id="stage" data-composition-id="main" data-duration="3" style="position: relative"></div>
<script src="${src}"></script>`,
      );
      const res = preflightHyperFramesScene(mountedScene);
      expect(res.ok, `${src}: ${formatPreflightReport(res)}`).toBe(true);
    }

    const scriptHtmlDir = tempDir();
    fs.writeFileSync(
      path.join(scriptHtmlDir, 'index.html'),
      `<script>const markup = '<div data-composition-id="unused"></div>';</script>
<div id="stage" data-composition-id="real" data-duration="4" style="position: relative"></div>
<script>window.__timelines['real'] = {};</script>`,
    );
    const scriptHtmlRes = preflightHyperFramesScene(scriptHtmlDir);
    expect(scriptHtmlRes.ok, formatPreflightReport(scriptHtmlRes)).toBe(true);
    expect(scriptHtmlRes.durationSeconds).toBe(4);
  });

  it('matches class root selectors, ignores descendant overrides, and honors CSS cascade and !important', () => {
    const classRoot = tempDir();
    fs.writeFileSync(
      path.join(classRoot, 'index.html'),
      `<style>.stage { position: relative; } .layer { position: absolute; }</style>
<div class="stage" data-composition-id="main" data-duration="3" data-no-timeline><div class="layer">x</div></div>`,
    );
    expect(preflightHyperFramesScene(classRoot).ok).toBe(true);

    const descOverride = tempDir();
    fs.writeFileSync(
      path.join(descOverride, 'index.html'),
      `<style>#stage { position: relative; } #stage .label { position: static; } .layer { position: absolute; }</style>
<div id="stage" data-composition-id="main" data-duration="3" data-no-timeline><div class="label layer">x</div></div>`,
    );
    expect(preflightHyperFramesScene(descOverride).ok).toBe(true);

    const attrDesc = tempDir();
    fs.writeFileSync(
      path.join(attrDesc, 'index.html'),
      `<style>[data-composition-id="main"] { position: relative; } [data-composition-id="main"] .label { position: static; } .layer { position: absolute; }</style>
<div data-composition-id="main" data-duration="3" data-no-timeline><div class="label layer">x</div></div>`,
    );
    expect(preflightHyperFramesScene(attrDesc).ok).toBe(true);

    const cascadeRule = tempDir();
    fs.writeFileSync(
      path.join(cascadeRule, 'index.html'),
      `<style>#stage { position: static; position: relative; } .layer { position: absolute; }</style>
<div id="stage" data-composition-id="main" data-duration="3" data-no-timeline><div class="layer">x</div></div>`,
    );
    expect(preflightHyperFramesScene(cascadeRule).ok).toBe(true);

    const cascadeInline = tempDir();
    fs.writeFileSync(
      path.join(cascadeInline, 'index.html'),
      `<style>.layer { position: absolute; }</style>
<div id="stage" data-composition-id="main" data-duration="3" data-no-timeline style="position: static; position: relative"><div class="layer">x</div></div>`,
    );
    expect(preflightHyperFramesScene(cascadeInline).ok).toBe(true);

    const importantRule = tempDir();
    fs.writeFileSync(
      path.join(importantRule, 'index.html'),
      `<style>#stage { position: relative !important; position: static; } .layer { position: absolute; }</style>
<div id="stage" data-composition-id="main" data-duration="3" data-no-timeline><div class="layer">x</div></div>`,
    );
    expect(preflightHyperFramesScene(importantRule).ok).toBe(true);
  });

  it('follows local ES module imports and downgrades incomplete scans to warnings', () => {
    const modDir = tempDir();
    fs.writeFileSync(
      path.join(modDir, 'index.html'),
      `<div id="stage" data-composition-id="main" data-duration="3" style="position: relative"></div>
<script type="module" src="./boot.js"></script>`,
    );
    fs.writeFileSync(path.join(modDir, 'boot.js'), `import './timeline.js';`);
    fs.writeFileSync(path.join(modDir, 'timeline.js'), `window.__timelines = { main: {} };`);
    const modRes = preflightHyperFramesScene(modDir);
    expect(modRes.ok, formatPreflightReport(modRes)).toBe(true);

    const emptyModDir = tempDir();
    fs.writeFileSync(
      path.join(emptyModDir, 'index.html'),
      `<div id="stage" data-composition-id="main" data-duration="3" style="position: relative"></div>
<script type="module" src="./boot.js"></script>`,
    );
    fs.writeFileSync(path.join(emptyModDir, 'boot.js'), `import './empty.js';`);
    fs.writeFileSync(path.join(emptyModDir, 'empty.js'), `export const noop = true;`);
    const emptyModRes = preflightHyperFramesScene(emptyModDir);
    expect(emptyModRes.ok).toBe(false);
    expect(emptyModRes.errors.map((e) => e.code)).toContain('missing-timeline-wiring');

    const remoteDir = tempDir();
    fs.writeFileSync(
      path.join(remoteDir, 'index.html'),
      `<link rel="stylesheet" href="https://example.com/stage.css">
<div id="stage" data-composition-id="main" data-duration="3"><canvas></canvas><div>hi</div></div>
<script src="https://example.com/boot.js"></script>`,
    );
    const remoteRes = preflightHyperFramesScene(remoteDir);
    expect(remoteRes.ok).toBe(true);
    expect(remoteRes.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(['missing-timeline-wiring', 'unpositioned-stage-root']),
    );
  });
});
