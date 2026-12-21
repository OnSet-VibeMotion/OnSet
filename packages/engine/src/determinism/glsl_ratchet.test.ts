import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  bundleGlsl,
  checkGlslSource,
  checkShaderRatchet,
  loadShaderLibrary,
  loadShaderRatchetBaseline,
  scanShaderRatchet,
} from './index';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-shader-ratchet-'));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('GLSL shader-ratchet deduplication guard', () => {
  it('passes against the committed baseline and guarantees 0 violations in all Wave 11 shaders', () => {
    const baseline = loadShaderRatchetBaseline();
    const report = checkShaderRatchet(baseline);
    expect(report.ok, report.regressions.join('\n')).toBe(true);
    expect(report.regressions).toEqual([]);
    expect(report.filesScanned).toBeGreaterThanOrEqual(8);
    expect(report.shadersScanned).toBeGreaterThanOrEqual(20);
    expect(report.totalViolations).toBeLessThanOrEqual(baseline.maxTotalViolations);
    expect(report.crossFileDuplicates).toBe(0);
    // 确认 helper-only 片段提取器实际命中 paperkit-3d.js 的 COMMON 中 hash12
    expect(report.countsByFile['assets/plugins/papercraft-styles/papercraft/paperkit-3d.js']).toBe(1);

    // 所有新增的 analog-fx-styles 与 onset-fx VFX 原语着色器必须严格 0 违规
    expect(report.countsByFile['assets/plugins/analog-fx-styles/analog-fx/shaders.js'] ?? 0).toBe(0);
    expect(report.countsByFile['assets/runtime/onset-fx/vfx-shaders.js'] ?? 0).toBe(0);
    expect(report.countsByFile['assets/runtime/onset-fx/vfx-primitives.js'] ?? 0).toBe(0);
    expect(report.countsByFile['assets/runtime/onset-fx/env-spread.js'] ?? 0).toBe(0);
  });

  it('ships linearToSRGB and acesFilm in shader-lib/common.glsl and bundles them cleanly', () => {
    const lib = loadShaderLibrary();
    expect(lib.byName.has('linearToSRGB')).toBe(true);
    expect(lib.byName.has('acesFilm')).toBe(true);

    const frag = `
      precision highp float;
      varying vec2 vUv;
      void main() {
        vec3 hdr = vec3(vUv, 1.4);
        vec3 col = linearToSRGB(acesFilm(hdr));
        gl_FragColor = vec4(col, 1.0);
      }
    `;
    const bundled = bundleGlsl(frag);
    expect(bundled.includedSymbols).toContain('linearToSRGB');
    expect(bundled.includedSymbols).toContain('acesFilm');
    expect(checkGlslSource(bundled.code, { stage: 'fragment', context: 'raw' })).toEqual([]);
  });

  it('catches newly introduced duplicate hash21 / fbm / acesFilm helpers and cross-file pasted GLSL snippets', () => {
    const root = tempDir();
    fs.mkdirSync(path.join(root, 'assets', 'plugins', 'demo-style'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'assets', 'plugins', 'demo-style', 'bad.js'),
      `export const frag = /* glsl */ \`
        precision highp float;
        float hash21(vec2 p) { return fract(dot(p, vec2(12.9898, 78.233))); }
        float fbm(vec2 p) { return hash21(p) * 0.5; }
        vec3 acesFilm(vec3 x) { return clamp(x / (x + 1.0), 0.0, 1.0); }
        void main() { gl_FragColor = vec4(acesFilm(vec3(fbm(gl_FragCoord.xy))), 1.0); }
      \`;`,
    );

    const zeroBaseline = {
      schema_version: 1,
      description: 'strict test baseline',
      maxTotalViolations: 0,
      maxCrossFileDuplicates: 0,
      allowedByFile: {},
    };
    const report = checkShaderRatchet(zeroBaseline, { rootDir: root, scanDirs: ['assets/plugins'] });
    expect(report.ok).toBe(false);
    expect(report.totalViolations).toBe(3);
    expect(report.violations.map((v) => v.symbol).sort()).toEqual(['acesFilm', 'fbm', 'hash21']);
    expect(report.regressions.join('\n')).toContain('shader-lib/hash#hash12');
    expect(report.regressions.join('\n')).toContain('shader-lib/noise#fbm2');
    expect(report.regressions.join('\n')).toContain('shader-lib/common#acesFilm');

    // 验证跨文件粘贴同一段自定义 GLSL 辅助函数会被棘轮拦截
    const dupRoot = tempDir();
    const sharedBody = `
      vec3 customFilmCurve(vec3 c, float knee, float gain) {
        vec3 x = max(c, vec3(0.0)) * gain;
        return (x * (x + knee)) / (x * (x + 1.2) + 0.08);
      }
    `;
    fs.mkdirSync(path.join(dupRoot, 'assets', 'plugins', 'a'), { recursive: true });
    fs.mkdirSync(path.join(dupRoot, 'assets', 'plugins', 'b'), { recursive: true });
    for (const dir of ['a', 'b']) {
      fs.writeFileSync(
        path.join(dupRoot, 'assets', 'plugins', dir, 'shader.js'),
        `export const f = /* glsl */ \`precision highp float; ${sharedBody} void main() { gl_FragColor = vec4(customFilmCurve(vec3(0.5), 0.1, 1.0), 1.0); }\`;`,
      );
    }
    const dupScan = scanShaderRatchet({ rootDir: dupRoot, scanDirs: ['assets/plugins'] });
    expect(dupScan.crossFileDuplicates).toBe(1);
    const dupCheck = checkShaderRatchet(zeroBaseline, { rootDir: dupRoot, scanDirs: ['assets/plugins'] });
    expect(dupCheck.ok).toBe(false);
    expect(dupCheck.regressions.join('\n')).toContain('跨文件重复 GLSL 辅助片段');

    // 验证不含 main()/gl_Position/gl_FragColor 的辅助 GLSL 片段也能被棘轮捕获，且不误报逆转换 srgbToLinear
    const helperOnlyRoot = tempDir();
    fs.mkdirSync(path.join(helperOnlyRoot, 'assets', 'plugins', 'chunk-style'), { recursive: true });
    fs.writeFileSync(
      path.join(helperOnlyRoot, 'assets', 'plugins', 'chunk-style', 'common.js'),
      `export const COMMON = /* glsl */ \`
        float hash12(vec2 p) { return fract(dot(p, vec2(0.1031, 0.1030))); }
        vec3 srgbToLinear(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }
      \`;`,
    );
    const chunkReport = checkShaderRatchet(zeroBaseline, { rootDir: helperOnlyRoot, scanDirs: ['assets/plugins'] });
    expect(chunkReport.ok).toBe(false);
    expect(chunkReport.violations.map((v) => v.symbol)).toEqual(['hash12']);
    expect(chunkReport.violations.some((v) => v.symbol === 'srgbToLinear')).toBe(false);
  });
});
