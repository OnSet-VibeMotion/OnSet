import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lintSpatialScene, lintSpatialSource, writeSpatialLintReportJSON } from './spatial-lint';

const tempDirs: string[] = [];

function mkTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-spatial-lint-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('spatial-lint browser-free 3D static pre-check', () => {
  it('skips non-Three.js 2D HTML scenes with zero false positives', () => {
    const html = `<!doctype html><html><body><div id="title">Hello 2D</div><script>
      const el = document.getElementById('title');
      el.style.opacity = '1';
    </script></body></html>`;
    const report = lintSpatialSource([{ file: 'index.html', content: html }]);
    expect(report.is_three_scene).toBe(false);
    expect(report.ok).toBe(true);
    expect(report.diagnostics).toEqual([]);
  });

  it('passes a clean structured Three.js scene with lights, group, ground, and valid camera', () => {
    const js = `
      import * as THREE from './vendor/three.module.js';
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
      camera.position.set(0, 3, 8);
      camera.lookAt(0, 1, 0);
      const sun = new THREE.DirectionalLight(0xffffff, 1.5);
      const hemi = new THREE.HemisphereLight(0xddeeff, 0x222233, 0.6);
      scene.add(sun, hemi);
      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(20, 20),
        new THREE.MeshStandardMaterial({ color: 0x1a1e28, roughness: 0.9 }),
      );
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      scene.add(ground);
      const heroGroup = new THREE.Group();
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(2, 1.5, 1),
        new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.4 }),
      );
      body.position.set(0, 0.75, 0);
      heroGroup.add(body);
      scene.add(heroGroup);
    `;
    const report = lintSpatialSource([{ file: 'scene.js', content: js }]);
    expect(report.is_three_scene).toBe(true);
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.metrics.has_camera).toBe(true);
    expect(report.metrics.has_ground_anchor).toBe(true);
    expect(report.metrics.light_count).toBe(2);
    expect(report.metrics.group_count).toBe(1);
  });

  it('detects primitive soup, missing light, camera defects, NaN, random, unbounded loop, and remote network', () => {
    const lines = [
      '<!doctype html>',
      '<html><body><script type="module">',
      "import * as THREE from './vendor/three.module.js';",
      'const scene = new THREE.Scene();',
      'const camera = new THREE.PerspectiveCamera(200, 1.77, 0, -5);', // line 5: fov + near + far
      'camera.position.set(0, 0, 0);', // line 6: coincident with lookAt
      'camera.lookAt(0, 0, 0);', // line 7
      'const mat = new THREE.MeshStandardMaterial({ color: 0xff0000 });', // line 8: lit material with 0 lights
      'for (let i = 0; i < 1; i++) {',
      '  new THREE.BoxGeometry(1, 1, 1); new THREE.BoxGeometry(1, 1, 1); new THREE.BoxGeometry(1, 1, 1);',
      '  new THREE.SphereGeometry(1); new THREE.SphereGeometry(1); new THREE.SphereGeometry(1);',
      '  new THREE.CylinderGeometry(1); new THREE.ConeGeometry(1); new THREE.TorusGeometry(1); new THREE.BoxGeometry(1);',
      '}',
      'const m1 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);',
      'm1.position.set(0, 12, 0);', // floating
      'const m2 = new THREE.Mesh(new THREE.SphereGeometry(1), mat);',
      'm2.position.set(1, 15, 0);', // floating
      'm2.rotation.y = NaN;', // line 18: NaN
      'const jitter = Math.random();', // line 19: Math.random
      'const tex = new THREE.TextureLoader().load("https://cdn.example.com/tex.png");', // line 20: remote load
      'while (true) { m1.position.x += 0.01; }', // line 21: unbounded loop
      'requestAnimationFrame(() => {});', // line 22: uncontrolled raf
      '</script></body></html>',
    ];

    const report = lintSpatialSource([{ file: 'index.html', content: lines.join('\n') }]);
    expect(report.is_three_scene).toBe(true);
    expect(report.ok).toBe(false);
    const rules = new Set(report.diagnostics.map((d) => d.rule));
    expect(rules.has('spatial.camera_invalid')).toBe(true);
    expect(rules.has('spatial.camera_clipping')).toBe(true);
    expect(rules.has('spatial.camera_coincident')).toBe(true);
    expect(rules.has('spatial.missing_light')).toBe(true);
    expect(rules.has('spatial.primitive_soup')).toBe(true);
    expect(rules.has('spatial.missing_ground')).toBe(true);
    expect(rules.has('spatial.floating_object')).toBe(true);
    expect(rules.has('spatial.nan_coordinate')).toBe(true);
    expect(rules.has('spatial.nondeterministic_random')).toBe(true);
    expect(rules.has('spatial.unsafe_network')).toBe(true);
    expect(rules.has('spatial.unbounded_loop')).toBe(true);
    expect(rules.has('spatial.uncontrolled_raf')).toBe(true);

    // Exact line numbers preserved inside HTML <script>
    expect(report.diagnostics.find((d) => d.rule === 'spatial.nan_coordinate')?.line).toBe(18);
    expect(report.diagnostics.find((d) => d.rule === 'spatial.nondeterministic_random')?.line).toBe(19);
    expect(report.diagnostics.find((d) => d.rule === 'spatial.unbounded_loop')?.line).toBe(21);
  });

  it('respects bounded while(true), unlit MeshBasicMaterial, allow markers, and skips vendored scripts in dir scan', () => {
    const dir = mkTmp();
    fs.mkdirSync(path.join(dir, 'vendor'), { recursive: true });
    // Vendored library contains Math.random() & requestAnimationFrame() — must be skipped!
    fs.writeFileSync(
      path.join(dir, 'vendor', 'three.min.js'),
      '/* MIT License */ window.THREE = { r: () => Math.random(), f: () => requestAnimationFrame(() => {}) };',
    );
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      `<!doctype html><html><body>
      <script src="./vendor/three.min.js"></script>
      <script type="importmap">{"imports": {"three": "./vendor/three.min.js"}}</script>
      <script>
        const camera = new THREE.PerspectiveCamera(50, 1.77, 0.1, 100);
        camera.position.set(0, 2, 5);
        camera.lookAt(0, 0, 0);
        const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff }));
        let n = 0;
        while (true) { if (++n > 3) break; }
        const previewOnly = Math.random(); // spatial-lint-ignore: interactive debug only
      </script></body></html>`,
    );

    const report = lintSpatialScene(dir);
    expect(report.is_three_scene).toBe(true);
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.files_checked).toEqual(['index.html']);

    const outPath = path.join(dir, 'spatial-lint.json');
    writeSpatialLintReportJSON(report, outPath);
    expect(JSON.parse(fs.readFileSync(outPath, 'utf8')).ok).toBe(true);
  });

  it('handles JS regex literals containing quotes, ignores commented HTML scripts, and expands local script src for HTML file targets', () => {
    // 1. Regex literal /"/ (after =, if (...), else if (...), else /* c */ if (...)) and division (...) / x
    const regexCode = `
      const quote = /"/;
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(45, (16) / 9, 0.1, 100);
      camera.position.set(0, 2, 6);
      const ratio = (1920) / 1080; const label = "safe / quote";
      if (false) {} else if (true) /"/.test('x');
      if (false) {} else /* boundary */ if (true) /'/.test('y');
      const r = Math.random();
    `;
    const regexReport = lintSpatialSource([{ file: 'scene.js', content: regexCode }]);
    expect(regexReport.is_three_scene).toBe(true);
    expect(regexReport.ok).toBe(false);
    expect(regexReport.errors.some((e) => e.rule === 'spatial.nondeterministic_random' && e.line === 9)).toBe(true);

    // Division after (...) must NOT start a regex literal that swallows subsequent code before next '/'
    const divCode = `
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(45, 1.77, 0.1, 100);
      camera.position.set(0, 2, 6);
      const a = (10) / 2;
      const bad = Math.random();
      const b = 8 / 2;
    `;
    const divReport = lintSpatialSource([{ file: 'div.js', content: divCode }]);
    expect(divReport.is_three_scene).toBe(true);
    expect(divReport.errors.some((e) => e.rule === 'spatial.nondeterministic_random' && e.line === 6)).toBe(true);

    // 2. HTML commented-out <script> ignored, while "<!--" / "-->" string literals INSIDE active <script> are preserved
    const commentedHtml = `<!doctype html><html><body>
      <!-- <script>new THREE.PerspectiveCamera(200, 1, 0, -5);</script> -->
      <div>Pure 2D page</div>
    </body></html>`;
    const commentedReport = lintSpatialSource([{ file: 'page.html', content: commentedHtml }]);
    expect(commentedReport.is_three_scene).toBe(false);
    expect(commentedReport.ok).toBe(true);

    const scriptStringCommentHtml = `<!doctype html><html><body><script>
      const before = "<!--";
      const camera = new THREE.PerspectiveCamera(200, 1, 0, -5);
      const after = "-->";
    </script></body></html>`;
    const scriptStringReport = lintSpatialSource([{ file: 'inline.html', content: scriptStringCommentHtml }]);
    expect(scriptStringReport.is_three_scene).toBe(true);
    expect(scriptStringReport.ok).toBe(false);
    expect(scriptStringReport.errors.some((e) => e.rule === 'spatial.camera_invalid')).toBe(true);

    // 3. Single HTML file entry expands local <script src="./scene.js"> while skipping vendor/three.min.js
    const dir = mkTmp();
    fs.mkdirSync(path.join(dir, 'vendor'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'vendor', 'three.min.js'), '/* MIT License */ window.x = Math.random();');
    fs.writeFileSync(
      path.join(dir, 'scene.js'),
      `const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(45, 1.77, 0, 100);
      const m = new THREE.MeshStandardMaterial({ color: 0xffffff });`,
    );
    const htmlFile = path.join(dir, 'index.html');
    fs.writeFileSync(
      htmlFile,
      `<!doctype html><html><body>
        <script src="./vendor/three.min.js"></script>
        <script type="module" src="./scene.js"></script>
      </body></html>`,
    );
    const fileEntryReport = lintSpatialScene(htmlFile);
    expect(fileEntryReport.is_three_scene).toBe(true);
    expect(fileEntryReport.ok).toBe(false);
    expect(fileEntryReport.files_checked).toEqual(['index.html', 'scene.js']);
    expect(fileEntryReport.errors.some((e) => e.file === 'scene.js' && e.rule === 'spatial.missing_light')).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    'rejects symlinks escaping the project while allowing project shared resource symlinks',
    () => {
      const outsideDir = mkTmp();
      const outsideScript = path.join(outsideDir, 'outside.js');
      fs.writeFileSync(outsideScript, 'const scene = new THREE.Scene(); const r = Math.random();');

      const projectDir = mkTmp();
      fs.writeFileSync(path.join(projectDir, 'onset.conf'), 'schema: 1\n');
      const sharedPool = path.join(projectDir, '.onset', 'resources');
      const sceneDir = path.join(projectDir, 'scenes', 'scene-01');
      fs.mkdirSync(sharedPool, { recursive: true });
      fs.mkdirSync(sceneDir, { recursive: true });

      const poolScript = path.join(sharedPool, 'rig-shared.js');
      fs.writeFileSync(
        poolScript,
        `const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(45, 1.77, 0.1, 100);
      camera.position.set(0, 2, 6);
      const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8 });`,
      );

      const outsideLink = path.join(sceneDir, 'escape.js');
      const sharedLink = path.join(sceneDir, 'shared-rig.js');
      fs.symlinkSync(outsideScript, outsideLink);
      fs.symlinkSync(poolScript, sharedLink);

      const htmlFile = path.join(sceneDir, 'index.html');
      fs.writeFileSync(
        htmlFile,
        `<!doctype html><html><body>
        <script type="module" src="./escape.js"></script>
        <script type="module" src="./shared-rig.js"></script>
      </body></html>`,
      );

      const report = lintSpatialScene(htmlFile);
      expect(report.is_three_scene).toBe(true);
      // 项目外 symlink (escape.js) 必须被拒绝；项目内 .onset/resources 共享资源链接 (shared-rig.js) 正常放行
      expect(report.files_checked).toEqual(['index.html', 'shared-rig.js']);
      expect(report.files_checked).not.toContain('escape.js');
      expect(report.errors.some((e) => e.file === 'shared-rig.js' && e.rule === 'spatial.missing_light')).toBe(true);
      expect(report.errors.some((e) => e.rule === 'spatial.nondeterministic_random')).toBe(false);
    },
  );
});
