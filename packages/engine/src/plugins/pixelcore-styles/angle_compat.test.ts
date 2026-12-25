import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assetsBase } from '../../assets';
import { CoreRuntimeFiles, PinnedCommit, PinnedVersion } from './pixelcore';

const runtime = path.join(assetsBase(), 'assets', 'plugins', 'pixelcore-styles', 'pixelcore');
const compatURL = pathToFileURL(path.join(runtime, 'pixelcore-compat.js')).href;
const loadCompat = () => import(compatURL);

describe('pixelcore v0.3.0 ANGLE D3D11 compatibility', () => {
  it('pins the fix and delivers independent helpers without modifying the optimized engine', () => {
    expect(PinnedVersion).toBe('pixelcore@0.3.0');
    expect(PinnedCommit).toBe('8c77ab403d5a7bcc9e23e34b65d0e24f82d043ac');
    expect(CoreRuntimeFiles).toEqual([
      'pixelcore/pixelcore-engine.js',
      'pixelcore/onset-pixelcore.js',
      'pixelcore/canvas2d-fallback.js',
      'pixelcore/pixelcore-compat.js',
    ]);
    const fallback = fs.readFileSync(path.join(runtime, 'canvas2d-fallback.js'), 'utf8');
    const compat = fs.readFileSync(path.join(runtime, 'pixelcore-compat.js'), 'utf8');
    for (const helper of [fallback, compat]) expect(helper).not.toMatch(/from\s+['"]\./);
  });

  it('removes exactly the two recursive rim guards and the unused bundled varying', async () => {
    const { pixelcoreShaderCompatibility } = await loadCompat();
    const bundle = fs.readFileSync(path.join(runtime, 'pixelcore-engine.js'), 'utf8');
    expect(bundle.match(/u_rimCol\.a < 0\.5/g)).toHaveLength(2);
    expect(bundle).toContain('out vec2 v_uv;');
    expect(bundle).toContain('v_uv = p;');

    const fixed = pixelcoreShaderCompatibility(bundle);
    expect(fixed).not.toMatch(/u_rimCol\.a < 0\.5/);
    expect(fixed.match(/u_rimCol\.a > 0\.5/g)).toHaveLength(2);
    expect(fixed).not.toContain('out vec2 v_uv;');
    expect(fixed).not.toContain('v_uv = p;');
    expect(fixed).toContain('vec3 rimPlane(ivec2 px, float z)');
    expect(fixed).toContain('vec3 rimLight(ivec2 px, float z)');

    const unrelated =
      'vec3 other(ivec2 px, float z) {\n  if (u_rimCol.a < 0.5 || z > Z_BEHIND || (u_rim.w < 0.5 && z < PLAY_Z_MIN)) return vec3(0.0);\n}';
    expect(pixelcoreShaderCompatibility(unrelated)).toBe(unrelated);
  });

  it('filters real shaderSource calls during renderer creation and restores canvas.getContext', async () => {
    const { createCompatiblePixelcoreRenderer, installPixelcoreGLCompatibility } = await loadCompat();
    const compiled: string[] = [];
    const gl = {
      shaderSource(_shader: object, source: string) {
        compiled.push(source);
      },
    };
    const originalGetContext = (type: string) => (type === 'webgl2' ? gl : null);
    const canvas = { getContext: originalGetContext };
    const vertex = '#version 300 es\nout vec2 v_uv;\nvoid main() {\n  v_uv = p;\n}';
    const fragment =
      'vec3 rimPlane(ivec2 px, float z) {\n  if (u_rimCol.a < 0.5 || z > Z_BEHIND || (u_rim.w < 0.5 && z < PLAY_Z_MIN)) return vec3(0.0);\n}';
    const createRenderer = (received: typeof canvas) => {
      const context = received.getContext('webgl2')!;
      context.shaderSource({}, vertex);
      context.shaderSource({}, fragment);
      return { context };
    };
    const renderer = createCompatiblePixelcoreRenderer(createRenderer, canvas, {});
    expect(renderer.context).toBe(gl);
    expect(canvas.getContext).toBe(originalGetContext);
    expect(compiled[0]).not.toContain('v_uv');
    expect(compiled[1]).not.toContain('u_rimCol.a < 0.5');
    const wrapped = gl.shaderSource;
    installPixelcoreGLCompatibility(gl);
    expect(gl.shaderSource).toBe(wrapped);
  });
});
