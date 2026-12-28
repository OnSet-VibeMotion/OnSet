/**
 * CLI-only mathematical camera trajectory auto-repair command (`onset review repair-camera`).
 * Scopes: ['cli'] only (+0 B compact MCP core delta).
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '@onset/engine/fsutil';
import { formatFixed } from '@onset/engine/gofmt';
import { marshalIndent } from '@onset/engine/gojson';
import {
  type CameraMathSample,
  type CameraProbeMode,
  type CameraRepairConstraints,
  repairCameraTrajectory,
} from '@onset/engine/sceneqa';
import { num, str } from './ops/common';
import { defineOp } from './ops/op';

type JsonObject = Record<string, unknown>;

const asObj = (value: unknown): JsonObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};

function readTrajectoryFile(filePath: string): {
  samples: CameraMathSample[];
  declaredCuts?: number[];
  mode?: CameraProbeMode;
} {
  const resolved = path.resolve(filePath.trim());
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`相机轨迹输入不是可读文件：${resolved}`);
  }
  const raw = JSON.parse(fs.readFileSync(resolved, 'utf8')) as unknown;
  const doc = asObj(raw);
  const rows = Array.isArray(raw) ? raw : ((doc.samples ?? doc.frames ?? doc.trajectory) as unknown[]);
  if (!Array.isArray(rows)) throw new Error('相机轨迹 JSON 必须是帧数组或含 samples/frames/trajectory 数组');
  const samples = rows.map((entry) => {
    const row = asObj(entry);
    return {
      frame: row.frame,
      timeSec: row.timeSec ?? row.time_sec,
      position: row.position,
      target: row.target,
      ...(row.fov !== undefined ? { fov: row.fov } : {}),
    } as CameraMathSample;
  });
  const declaredCuts = (doc.declaredCuts ?? doc.declared_cuts) as number[] | undefined;
  const mode = doc.mode as CameraProbeMode | undefined;
  return { samples, ...(declaredCuts ? { declaredCuts } : {}), ...(mode ? { mode } : {}) };
}

function parseConstraintsInput(raw: string): CameraRepairConstraints | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const text = trimmed.startsWith('{') ? trimmed : fs.readFileSync(path.resolve(trimmed), 'utf8');
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('constraints 必须是 JSON 对象或指向 JSON 对象的路径');
  }
  return parsed as CameraRepairConstraints;
}

/** Called once from review_math_cmd.ts; preserves +0 B compact MCP core delta. */
export function registerReviewCameraCommands(): void {
  defineOp({
    name: 'review_repair_camera',
    cli: ['review', 'repair-camera'],
    scopes: ['cli'],
    summary: '零 AI 数学相机轨迹自动修复（时序聚类 + Dykstra 半空间投影 + C1 曲率平滑）',
    description:
      '对相机轨迹执行纯 TypeScript 数学修复，无需 AI 或浏览器渲染。先按 offscreen / occluded / penetration / jump_cut / static_stall 将违规聚合成连续时序根因区间，' +
      '再用迭代 Dykstra 半空间投影强制满足可见性、避障与视锥约束，并施加保持首尾固定帧的 C1 速度与二阶曲率平滑（服从 --max-deg-per-s 与 --max-accel 上限）。' +
      '支持通过 --constraints 传入约束 JSON 文件路径或内联 JSON（含 subjects、obstacles、bounds、floorY、pinnedFrames），修复结果与前后对比指标写入 --out 指定路径。',
    examples: [
      'review_repair_camera({"trajectory": "camera.json", "out": "repaired.json", "max_deg_per_s": 10, "max_accel": 0.05})',
    ],
    params: {
      trajectory: { type: 'string', description: '输入相机轨迹 JSON 路径', required: true, positional: 0 },
      out: { type: 'string', description: '修复后轨迹 JSON 输出路径', required: true },
      constraints: {
        type: 'string',
        description: '可选约束 JSON 文件路径或内联 JSON 对象（subjects / obstacles / bounds / floorY）',
        default: '',
        fileRef: true,
      },
      max_deg_per_s: {
        type: 'number',
        description: '最大允许角速度上限（°/s）',
        default: 10,
      },
      max_accel: {
        type: 'number',
        description: '最大允许线性加速度上限（世界单位/s²）',
        default: 0.05,
      },
    },
    run: (p, { out }) => {
      const input = readTrajectoryFile(str(p.trajectory));
      const constraints = parseConstraintsInput(str(p.constraints));
      const maxDegPerSec = num(p.max_deg_per_s);
      const maxAccel = num(p.max_accel);
      const outPath = path.resolve(str(p.out).trim());
      if (!Number.isFinite(maxDegPerSec) || maxDegPerSec <= 0) {
        throw new Error('--max-deg-per-s 必须是正有限数字');
      }
      if (!Number.isFinite(maxAccel) || maxAccel <= 0) {
        throw new Error('--max-accel 必须是正有限数字');
      }

      const report = repairCameraTrajectory(input, { constraints, maxDegPerSec, maxAccel });
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      const payload = {
        ...report.trajectory,
        repair: {
          schema_version: report.schema_version,
          repaired: report.repaired,
          converged: report.converged,
          iterations: report.iterations,
          pinnedFrames: report.pinnedFrames,
          clustersBefore: report.clustersBefore,
          clustersAfter: report.clustersAfter,
          metricsBefore: report.metricsBefore,
          metricsAfter: report.metricsAfter,
        },
      };
      atomicWrite(outPath, marshalIndent(payload) + '\n', 0o644);
      out.write(
        `相机轨迹修复：${report.converged ? '已收敛' : '达到迭代上限'} | 违规 ${report.metricsBefore.violationCount} -> ${report.metricsAfter.violationCount} | ` +
          `聚类 ${report.metricsBefore.clusterCount} -> ${report.metricsAfter.clusterCount} | ` +
          `最大角速度 ${formatFixed(report.metricsBefore.maxAngularSpeedDegPerSec, 3)} -> ${formatFixed(report.metricsAfter.maxAngularSpeedDegPerSec, 3)} deg/s | ` +
          `最大加速度 ${formatFixed(report.metricsBefore.maxLinearAccel, 4)} -> ${formatFixed(report.metricsAfter.maxLinearAccel, 4)}\n` +
          `已写入：${outPath}\n`,
      );
      return { data: { out: outPath, ...report } };
    },
  });
}
