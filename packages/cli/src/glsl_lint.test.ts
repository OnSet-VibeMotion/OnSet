import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runIn, tempDir } from './testutil';
import { describeToolCatalog } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

describe('scene_lint GLSL static checking & compact MCP core budget', () => {
  it('blocks broken GLSL shaders in scene_lint before Chromium launch and passes clean ones', async () => {
    const badDir = tempDir();
    fs.writeFileSync(
      path.join(badDir, 'index.html'),
      `<!doctype html><script type="module">
        const mat = new THREE.RawShaderMaterial({
          fragmentShader: \`
            void main() {
              gl_FragColor = vec4(vUv, sin(uTime), 1.0;
            }
          \`
        });
      </script>`,
    );

    const badRes = await runIn(badDir, ['scene', 'lint', badDir]);
    expect(badRes.code).toBe(1);
    expect(badRes.out).toMatch(/glsl-unbalanced-delimiters|glsl-missing-precision/);

    const goodDir = tempDir();
    fs.writeFileSync(
      path.join(goodDir, 'index.html'),
      `<!doctype html><script type="module">
        const mat = new THREE.RawShaderMaterial({
          fragmentShader: \`
            precision highp float;
            uniform float uTime;
            varying vec2 vUv;
            void main() {
              gl_FragColor = vec4(vUv, 0.5 + 0.5 * sin(uTime), 1.0);
            }
          \`
        });
      </script>`,
    );
    const reportPath = path.join(goodDir, 'lint.json');
    const goodRes = await runIn(goodDir, ['scene', 'lint', goodDir, '--report-json', reportPath]);
    expect(goodRes.code, goodRes.out).toBe(0);
    const json = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as {
      ok: boolean;
      glsl: { ok: boolean; shaders_checked: number };
    };
    expect(json.ok).toBe(true);
    expect(json.glsl.ok).toBe(true);
    expect(json.glsl.shaders_checked).toBe(1);
  });

  it('adds zero new ops to CompactCoreOps (+0 B compact MCP core budget)', () => {
    for (const op of ['stage_promote', 'stage_validate', 'stage_state_extract', 'glsl_lint', 'shader_bundle']) {
      expect(CompactCoreOps.has(op)).toBe(false);
    }
    const exposed = describeToolCatalog('orchestrator').exposed.map((t) => t.name);
    for (const op of ['glsl_lint', 'shader_bundle', 'shader_lib_search']) {
      expect(exposed).not.toContain(op);
    }
  });
});
