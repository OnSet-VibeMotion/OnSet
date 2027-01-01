/**
 * CLI-only pre-render camera clearance audit. Compact MCP core delta stays +0 B.
 */
import * as blender from '@onset/engine/blender';
import { currentEnvironment } from './cli';
import { ExitError } from './cobra';
import { num, str, strs } from './ops/common';
import { defineOp, isParamProvided } from './ops/op';

function rethrowProcess(error: unknown): never {
  if (error instanceof blender.BlenderProcessError) throw new ExitError(error.code, error.message);
  throw error;
}

defineOp({
  name: 'blender_audit_cameras',
  cli: ['blender', 'audit-cameras'],
  summary: '渲染前只读检查相机前方 2 米内是否有意外遮挡网格',
  description:
    '生成只读无头 Blender 脚本，并以 --disable-autoexec 检查每个相机。优先使用名称含 CUT TO 的时间线标记，否则抽样场景首帧、中帧和末帧。沿相机朝向（或 Track To 目标）发射射线，把距离小于 --min-clearance-m（默认 2.0）的网格记入 findings，并给出后拉或移开遮挡物的提示。--ignore-names 可重复或用逗号分隔。不保存源 .blend。未安装 Blender 时返回 available:false 与空 findings。',
  examples: [
    'blender_audit_cameras({"blend":"./shot.blend","min_clearance_m":2,"ignore_names":["Hero","Ground"],"out":"./audit/cameras.json"})',
  ],
  scopes: ['cli'],
  params: {
    blend: { type: 'string', description: '要审计的输入 .blend 文件', required: true, positional: 0 },
    min_clearance_m: { type: 'number', description: '相机到遮挡物的最小净空（米，默认 2）', default: 2 },
    ignore_names: { type: 'strings', description: '忽略的遮挡网格名，可重复或用逗号分隔' },
    frames: { type: 'string', description: '可选帧范围，例如 1,24,48 或 1-12；最多 256 帧' },
    out: { type: 'string', description: '可选 JSON 报告输出路径' },
    timeout: { type: 'integer', description: '最长执行秒数（1..3600）', default: 120 },
  },
  run: async (p, { out, signal }) => {
    const timeoutS = num(p.timeout);
    if (!Number.isInteger(timeoutS) || timeoutS < 1 || timeoutS > 3600) {
      throw new ExitError(1, '--timeout 必须是 1..3600 秒的整数');
    }
    try {
      const result = await blender.auditBlenderCameras(str(p.blend), {
        minClearanceM: isParamProvided(p, 'min_clearance_m') ? num(p.min_clearance_m) : undefined,
        ignoreNames: strs(p.ignore_names),
        frames: str(p.frames) || undefined,
        outPath: str(p.out) || undefined,
        env: currentEnvironment(),
        projectDir: process.cwd(),
        timeoutMs: timeoutS * 1000,
        signal,
      });
      if (!result.available) {
        out.write(`Blender 不可用，已跳过相机射线审计：${result.reason ?? '未安装'}\n`);
        return { data: result };
      }
      out.write(
        `相机审计：检查 ${result.totalChecked} 条射线，遮挡 ${result.blockedCount} 处，净空 ${result.minClearanceM} m\n`,
      );
      for (const finding of result.findings.slice(0, 12)) {
        out.write(
          `  - ${finding.camera} 帧 ${finding.frame} 被 ${finding.occluder} 挡住（${finding.hitDistance} m）。${finding.hint}\n`,
        );
      }
      if (result.reportPath) out.write(`报告：${result.reportPath}\n`);
      return { data: result };
    } catch (error) {
      rethrowProcess(error);
    }
  },
});
