/**
 * CLI-only daylight + electric lightmap bake. Compact MCP core delta stays +0 B.
 */
import * as blender from '@onset/engine/blender';
import { currentEnvironment } from './cli';
import { ExitError } from './cobra';
import { bool, num, str } from './ops/common';
import { defineOp, isParamProvided } from './ops/op';

function rethrowProcess(error: unknown): never {
  if (error instanceof blender.BlenderProcessError) throw new ExitError(error.code, error.message);
  throw error;
}

defineOp({
  name: 'blender_bake_lightmaps',
  cli: ['blender', 'bake-lightmaps'],
  summary: '烘焙分开的日光与电灯光照贴图，并写出 Three.js 混合片段',
  description:
    '生成确定性无头 Cycles 脚本（始终 --disable-autoexec，不保存源 .blend），把 SUN/天空与 POINT/SPOT/AREA 等灯具分成 daylight 与 electric 两张 Non-Color 光照贴图。输出目录包含 lightmaps.json、dual-lightmap-bake.py 和 three-lightmap-snippet.js。片段把 daylight 接到 material.lightMap，把 electric 接到 lightMapElectric，并用强度混合。--dry-run 只写契约，不启动 Blender。',
  examples: ['blender_bake_lightmaps({"blend":"./room.blend","out":"./lightmaps","resolution":1024,"dry_run":true})'],
  scopes: ['cli'],
  params: {
    blend: { type: 'string', description: '输入 .blend 文件', required: true, positional: 0 },
    out: { type: 'string', description: '光照贴图、清单与 Three.js 片段的输出目录', required: true },
    resolution: { type: 'integer', description: '光照贴图边长（16..8192，默认 1024）', default: 1024 },
    margin: { type: 'integer', description: '烘焙边缘扩展像素（0..64，默认 4）', default: 4 },
    dry_run: { type: 'boolean', description: '只写出脚本、片段和 lightmaps.json，不启动 Blender', default: false },
    timeout: { type: 'integer', description: '最长执行秒数（1..3600）', default: 300 },
  },
  run: async (p, { out, signal }) => {
    const timeoutS = num(p.timeout);
    if (!Number.isInteger(timeoutS) || timeoutS < 1 || timeoutS > 3600) {
      throw new ExitError(1, '--timeout 必须是 1..3600 秒的整数');
    }
    try {
      const result = await blender.bakeDualLightmaps({
        blend: str(p.blend),
        out: str(p.out),
        resolution: isParamProvided(p, 'resolution') ? num(p.resolution) : undefined,
        margin: isParamProvided(p, 'margin') ? num(p.margin) : undefined,
        dryRun: bool(p.dry_run),
        env: currentEnvironment(),
        projectDir: process.cwd(),
        timeoutMs: timeoutS * 1000,
        signal,
      });
      out.write(
        `光照贴图：${result.dry_run ? 'dry-run' : result.available ? '已烘焙' : 'Blender 不可用'}，网格 ${result.meshes.length}，清单 ${result.manifestPath}\n`,
      );
      out.write(`Three.js：${result.snippet}（lightMap 日光 + lightMapElectric 电灯）\n`);
      if (result.reason) out.write(`${result.reason}\n`);
      return { data: result };
    } catch (error) {
      rethrowProcess(error);
    }
  },
});
