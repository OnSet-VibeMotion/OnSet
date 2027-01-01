/** CLI-only cross-cut markerless rig bridge. Stays out of the compact MCP core. */
import fs from 'node:fs';
import path from 'node:path';
import * as mimic from '@onset/engine/mimic';
import { num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

function readBundle(file: string): unknown {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) throw new ParamError('--input 必须是 JSON 文件');
  const body = fs.readFileSync(resolved, 'utf8');
  if (Buffer.byteLength(body) > 8 * 1024 * 1024) throw new ParamError('--input 不能超过 8 MiB');
  try {
    return JSON.parse(body) as unknown;
  } catch (error) {
    throw new ParamError(`--input 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
}

defineOp({
  name: 'mimic_clip_rig',
  cli: ['mimic', 'clip2rig'],
  summary: '跨切镜人体 ID、遮挡标记与 1px 重投影漂移门',
  description:
    '把多镜头 2D/3D 关节轨迹收成稳定 person id，并给 observed、inferred、occluded 关节打上导出标记。Blender 脚本把非 observed 骨骼写成 dashed 调试属性。--max-drift-px 默认 1：把导出关节经镜头相机投回画面，超过阈值时拒绝导出并写出逐镜头、逐关节诊断。',
  examples: ['mimic_clip_rig({"input": "poses.json", "out": "rig", "max_drift_px": 1})'],
  scopes: ['cli'],
  params: {
    input: {
      type: 'string',
      description: '跨切镜姿态 JSON（image、shots、tracks、joints）',
      required: true,
      positional: 0,
    },
    out: {
      type: 'string',
      description: '导出目录，写入 clip2rig-export.json、drift-report.json 与 build_rig.py',
      required: true,
    },
    max_drift_px: { type: 'number', description: '重投影漂移上限，单位像素，默认 1', default: mimic.DefaultMaxDriftPx },
  },
  run: (p, { out }) => {
    const input = readBundle(str(p.input));
    let result: mimic.Clip2RigRunResult;
    try {
      result = mimic.runClip2Rig(input, { outDir: path.resolve(str(p.out)), maxDriftPx: num(p.max_drift_px) });
    } catch (error) {
      if (error instanceof ParamError) throw error;
      throw new ParamError(error instanceof Error ? error.message : String(error));
    }
    out.write(`人物：${result.people.join(', ') || '无'}\n`);
    out.write(`导出：${result.exportPath}\n诊断：${result.reportPath}\nBlender：${result.blenderPath}\n`);
    out.write(`最差漂移 ${result.drift.worstPx.toFixed(3)} px，上限 ${result.drift.maxDriftPx} px，ok=${result.ok}\n`);
    if (!result.ok) {
      const sample = result.drift.failures
        .slice(0, 6)
        .map((item) => `${item.shotId}/${item.personId}/${item.joint}@${item.frame}`)
        .join('；');
      throw new ParamError(
        `重投影漂移超过 ${result.drift.maxDriftPx}px（${result.drift.failures.length} 处）：${sample}。诊断：${result.reportPath}`,
      );
    }
    return {
      data: {
        ok: true,
        outDir: result.outDir,
        exportPath: result.exportPath,
        reportPath: result.reportPath,
        blenderPath: result.blenderPath,
        people: result.people,
        drift: {
          maxDriftPx: result.drift.maxDriftPx,
          worstPx: result.drift.worstPx,
          compared: result.drift.compared,
          perShot: result.drift.perShot,
        },
      },
    };
  },
});
