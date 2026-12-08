import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';
import { bundleShaderCode, listShaderLibCatalog, searchShaderLib } from '../plugins/shader3d-styles';
import {
  bundleGlsl,
  checkGlslSource,
  checkSceneGlsl,
  loadShaderLibrary,
  SHADER_LIB_MODULES,
  searchShaderLibrary,
} from './index';

const temps: string[] = [];
function tempDir(prefix = 'onset-glsl-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('GLSL static checker', () => {
  it('passes clean WebGL1, WebGL2 (#version 300 es), and THREE.ShaderMaterial shaders in <50ms', () => {
    const start = performance.now();

    const webgl1Frag = `
      precision highp float;
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vec3 col = vec3(vUv, 0.5 + 0.5 * sin(uTime));
        gl_FragColor = vec4(col, 1.0);
      }
    `;
    expect(checkGlslSource(webgl1Frag, { stage: 'fragment', context: 'raw' })).toEqual([]);

    const webgl2Frag = `#version 300 es
      precision highp float;
      uniform float uTime;
      in vec2 vUv;
      out vec4 fragColor;
      void main() {
        fragColor = vec4(vUv, sin(uTime) * 0.5 + 0.5, 1.0);
      }
    `;
    expect(checkGlslSource(webgl2Frag, { stage: 'fragment', context: 'raw' })).toEqual([]);

    // THREE.ShaderMaterial auto-injects precision highp float
    const threeFrag = `
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        gl_FragColor = vec4(uColor * vUv.x, 1.0);
      }
    `;
    expect(checkGlslSource(threeFrag, { stage: 'fragment', context: 'three' })).toEqual([]);

    expect(performance.now() - start).toBeLessThan(50);
  });

  it('catches unbalanced braces/parens, missing precision, missing main/output, duplicate symbols, undeclared vars, and bad smoothstep', () => {
    const unbalanced = `
      precision highp float;
      void main() {
        gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0;
      }
    `;
    expect(checkGlslSource(unbalanced, { stage: 'fragment', context: 'raw' }).map((i) => i.rule)).toContain(
      'glsl-unbalanced-delimiters',
    );

    const noPrecision = `
      void main() {
        gl_FragColor = vec4(1.0);
      }
    `;
    expect(checkGlslSource(noPrecision, { stage: 'fragment', context: 'raw' }).map((i) => i.rule)).toContain(
      'glsl-missing-precision',
    );

    const noMain = `
      precision highp float;
      float helper(float x) { return x * 2.0; }
    `;
    expect(checkGlslSource(noMain, { stage: 'fragment', context: 'raw' }).map((i) => i.rule)).toContain(
      'glsl-missing-main',
    );

    const noOutput = `
      precision highp float;
      void main() {
        vec3 col = vec3(1.0);
      }
    `;
    expect(checkGlslSource(noOutput, { stage: 'fragment', context: 'raw' }).map((i) => i.rule)).toContain(
      'glsl-missing-frag-output',
    );

    const duplicateFnAndUniform = `
      precision highp float;
      uniform float uTime;
      uniform float uTime;
      float f(float x) { return x; }
      float f(float y) { return y * 2.0; }
      void main() {
        gl_FragColor = vec4(f(uTime));
      }
    `;
    const dupRules = checkGlslSource(duplicateFnAndUniform, { stage: 'fragment', context: 'raw' });
    expect(dupRules.filter((i) => i.rule === 'glsl-duplicate-symbol').length).toBeGreaterThanOrEqual(2);

    // Legal GLSL overload (different parameter types) must NOT trigger duplicate error
    const legalOverload = `
      precision highp float;
      float f(float x) { return x; }
      vec2 f(vec2 p) { return p * 2.0; }
      void main() {
        gl_FragColor = vec4(f(vec2(f(1.0))), 0.0, 1.0);
      }
    `;
    expect(checkGlslSource(legalOverload, { stage: 'fragment', context: 'raw' })).toEqual([]);

    const undeclared = `
      precision highp float;
      void main() {
        gl_FragColor = vec4(vUv, sin(uTime), 1.0);
      }
    `;
    const undeclIssues = checkGlslSource(undeclared, { stage: 'fragment', context: 'raw' });
    expect(undeclIssues.filter((i) => i.rule === 'glsl-undeclared-symbol').length).toBe(2);

    const badSmoothstep = `
      precision highp float;
      void main() {
        float s = smoothstep(0.8, 0.2, 0.5);
        gl_FragColor = vec4(vec3(s), 1.0);
      }
    `;
    expect(checkGlslSource(badSmoothstep, { stage: 'fragment', context: 'raw' }).map((i) => i.rule)).toContain(
      'glsl-invalid-smoothstep',
    );
  });

  it('detects non-deterministic JS uniform feeding in scene files and passes all shipped shader3d templates & onset-fx modules', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      `<!doctype html>
      <script type="module">
        const mat = new THREE.ShaderMaterial({
          uniforms: { uTime: { value: Date.now() }, uSeed: { value: Math.random() } },
          fragmentShader: \`
            uniform float uTime;
            void main() { gl_FragColor = vec4(vec3(uTime), 1.0); }
          \`,
        });
        mat.uniforms.uTime.value = performance.now() * 0.001;
      </script>`,
    );
    const report = checkSceneGlsl(dir, { files: ['index.html'] });
    expect(report.ok).toBe(false);
    expect(report.shaders_checked).toBe(1);
    expect(report.errors.filter((e) => e.rule === 'glsl-nondeterministic-uniform').length).toBe(2);

    // Shipped shader3d templates & onset-fx runtime modules must have 0 GLSL errors
    const tmplDir = path.join(assetsBase(), 'assets', 'plugins', 'shader3d-styles', 'templates');
    const tmplReport = checkSceneGlsl(tmplDir, {
      files: ['template-cel-3d.html', 'template-iso-dither-3d.html'],
    });
    expect(tmplReport.ok, JSON.stringify(tmplReport.errors)).toBe(true);
    expect(tmplReport.shaders_checked).toBeGreaterThanOrEqual(2);

    const fxDir = path.join(assetsBase(), 'assets', 'runtime', 'onset-fx');
    const fxReport = checkSceneGlsl(fxDir, {
      files: ['materials.js', 'post.js', 'vfx.js', 'stage-host.js'],
    });
    expect(fxReport.ok, JSON.stringify(fxReport.errors)).toBe(true);
    expect(fxReport.shaders_checked).toBeGreaterThanOrEqual(8);
  });
});

describe('curated offline GLSL shader library & transitive bundler', () => {
  it('ships MIT-attributed offline library with 20-30 curated functions in topological order and zero sin() hashes', () => {
    const lib = loadShaderLibrary();
    expect(fs.existsSync(path.join(lib.dir, 'LICENSE'))).toBe(true);
    expect(fs.existsSync(path.join(lib.dir, 'ATTRIBUTION.md'))).toBe(true);
    expect(Object.keys(lib.modules)).toEqual([...SHADER_LIB_MODULES]);

    const fns = lib.items.filter((i) => i.kind === 'fn');
    expect(fns.length).toBeGreaterThanOrEqual(20);
    expect(fns.length).toBeLessThanOrEqual(30);

    // Verify zero duplicate keys, strict topological module dependencies, and zero sin() hashes
    const keys = new Set<string>();
    const modIndex = (m: string) => SHADER_LIB_MODULES.indexOf(m as (typeof SHADER_LIB_MODULES)[number]);
    for (const item of lib.items) {
      expect(keys.has(item.key), `duplicate library key: ${item.key}`).toBe(false);
      keys.add(item.key);
      expect(item.code).not.toMatch(/fract\s*\(\s*[\d.]*\s*\*?\s*sin\s*\(|43758\.5453/);
      for (const dep of item.deps) {
        const providers = lib.byName.get(dep) ?? [];
        expect(providers.length).toBeGreaterThan(0);
        for (const p of providers) {
          expect(modIndex(p.module), `${item.module}:${item.name} -> ${p.module}:${dep}`).toBeLessThanOrEqual(
            modIndex(item.module),
          );
        }
      }
    }

    // On-demand catalog helper on shader3d-styles works cleanly
    expect(listShaderLibCatalog().length).toBe(lib.items.length);
    expect(listShaderLibCatalog('dither').map((e) => e.name)).toEqual(['bayer4x4', 'bayerDither']);
    expect(searchShaderLib('bayer').map((e) => e.name)).toEqual(['bayer4x4', 'bayerDither']);
    expect(searchShaderLibrary('water').map((e) => e.name)).toContain('waterRippleHeight');
  });

  it('bundles explicit #include and implicit transitive dependencies offline with zero duplicates', () => {
    const userFrag = `
      precision highp float;
      #include <shader-lib/domain>
      #include <shader-lib/bayerDither>
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        float w = domainWarp2(vUv * 3.0, uTime, 1.5);
        float h = waterRippleHeight(vUv * 4.0, uTime, 1.0, 0.25);
        vec3 col = celShade(vec3(0.0, 0.0, 1.0), vec3(0.6, 0.8, 0.4), vec3(0.0, 0.0, 1.0), vec3(0.9, 0.5, 0.6), vec3(0.2, 0.1, 0.3), vec3(1.0), 3.0);
        col = bayerDither(col * (0.6 + 0.4 * w + h), gl_FragCoord.xy, 8.0, 0.5);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `;

    const bundled = bundleShaderCode(userFrag);
    // Transitive chain resolved: rot2D -> simplexNoise2 -> fbm2 -> domainWarp2 & waterRippleHeight; toonRamp + fresnelRim -> celShade; bayer4x4 -> bayerDither
    expect(bundled.includedSymbols).toContain('rot2D');
    expect(bundled.includedSymbols).toContain('simplexNoise2');
    expect(bundled.includedSymbols).toContain('fbm2');
    expect(bundled.includedSymbols).toContain('domainWarp2');
    expect(bundled.includedSymbols).toContain('waterRippleHeight');
    expect(bundled.includedSymbols).toContain('toonRamp');
    expect(bundled.includedSymbols).toContain('fresnelRim');
    expect(bundled.includedSymbols).toContain('celShade');
    expect(bundled.includedSymbols).toContain('bayer4x4');
    expect(bundled.includedSymbols).toContain('bayerDither');

    // Zero duplicate symbol definitions in bundled output
    expect(new Set(bundled.includedSymbols).size).toBe(bundled.includedSymbols.length);
    const fbmDefs = bundled.code.match(/\bfloat\s+fbm2\s*\(/g) ?? [];
    expect(fbmDefs.length).toBe(1);

    // Three.js built-in chunk preserved untouched
    expect(bundled.code).toContain('#include <colorspace_fragment>');
    // shader-lib includes stripped cleanly
    expect(bundled.code).not.toContain('#include <shader-lib/');

    // Bundled shader itself passes static GLSL checker cleanly
    expect(checkGlslSource(bundled.code, { stage: 'fragment', context: 'raw' })).toEqual([]);
  });

  it('respects user overrides (no duplicate) and throws on unknown shader-lib includes in strict mode', () => {
    const overridden = `
      precision highp float;
      float bayer4x4(vec2 p) { return 0.5; }
      void main() {
        gl_FragColor = vec4(bayerDither(vec3(0.5), gl_FragCoord.xy, 4.0, 0.5), 1.0);
      }
    `;
    const res = bundleGlsl(overridden);
    expect(res.includedSymbols).toEqual(['bayerDither']);
    expect(checkGlslSource(res.code, { stage: 'fragment', context: 'raw' })).toEqual([]);

    expect(() => bundleGlsl('#include <shader-lib/does-not-exist>\nvoid main() { gl_FragColor = vec4(1.0); }')).toThrow(
      '无法解析离线着色器库依赖',
    );
  });
});
