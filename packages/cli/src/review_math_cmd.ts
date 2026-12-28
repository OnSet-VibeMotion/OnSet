/**
 * Zero-render camera and foot-skate QA operations (review camera-math / review foot-skate).
 * Clean-room inspiration: nocodehack/film-director (Apache-2.0); no upstream source copied.
 * Kept outside CompactCoreOps (+0 B eager MCP schema).
 */
import fs from 'node:fs';
import path from 'node:path';
import { formatFixed } from '@onset/engine/gofmt';
import {
  analyzeCameraMath,
  analyzeFootSkate,
  type CameraMathSample,
  type CameraProbeMode,
  type FootSkateFrame,
} from '@onset/engine/sceneqa';
import { num, str } from './ops/common';
import { defineOp, isParamProvided } from './ops/op';
import { registerReviewCameraCommands } from './review_camera_cmd';

type JsonObject = Record<string, unknown>;

function readJson(file: string): unknown {
  const value = file.trim();
  if (!value || value.includes('\0')) throw new Error('必须提供有效的 JSON 输入路径');
  const resolved = path.resolve(value);
  if (path.extname(resolved).toLowerCase() !== '.json') throw new Error('QA 输入路径必须使用 .json 扩展名');
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) throw new Error(`QA 输入不是可读文件：${resolved}`);
  if (fs.statSync(resolved).size > 64 * 1024 * 1024) throw new Error('QA JSON 输入不能超过 64 MiB');
  try {
    return JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (err) {
    throw new Error(`QA JSON 无法解析：${(err as Error).message}`, { cause: err });
  }
}

const object = (value: unknown): JsonObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function cameraInput(raw: unknown): { samples: CameraMathSample[]; declaredCuts?: number[]; mode?: CameraProbeMode } {
  const doc = object(raw);
  const rows = Array.isArray(raw) ? raw : array(doc.samples ?? doc.frames ?? doc.trajectory);
  const samples = rows.map((value) => {
    const row = object(value);
    return {
      frame: row.frame,
      timeSec: row.timeSec ?? row.time_sec,
      position: row.position,
      target: row.target,
      ...(row.fov !== undefined ? { fov: row.fov } : {}),
    } as CameraMathSample;
  });
  const declaredCuts = (doc.declaredCuts ?? doc.declared_cuts) as number[] | undefined;
  const mode = (doc.mode as CameraProbeMode | undefined) ?? undefined;
  return { samples, ...(declaredCuts ? { declaredCuts } : {}), ...(mode ? { mode } : {}) };
}

function footInput(raw: unknown): { frames: FootSkateFrame[]; yGround?: number; contactThreshold?: number } {
  const doc = object(raw);
  const rows = Array.isArray(raw) ? raw : array(doc.frames ?? doc.samples ?? doc.trajectory);
  const frames = rows.map((value) => {
    const row = object(value);
    return {
      frame: row.frame,
      timeSec: row.timeSec ?? row.time_sec,
      left: row.left ?? row.leftFoot ?? row.left_foot,
      right: row.right ?? row.rightFoot ?? row.right_foot,
      ...(row.yGround !== undefined || row.y_ground !== undefined ? { yGround: row.yGround ?? row.y_ground } : {}),
      ...(row.contactThreshold !== undefined || row.contact_threshold !== undefined
        ? { contactThreshold: row.contactThreshold ?? row.contact_threshold }
        : {}),
    } as FootSkateFrame;
  });
  const yGround = (doc.yGround ?? doc.y_ground) as number | undefined;
  const contactThreshold = (doc.contactThreshold ?? doc.contact_threshold) as number | undefined;
  return {
    frames,
    ...(yGround !== undefined ? { yGround } : {}),
    ...(contactThreshold !== undefined ? { contactThreshold } : {}),
  };
}

function printViolations(
  out: { write(chunk: string): void },
  violations: readonly { frame: number; code: string; message: string }[],
): void {
  for (const violation of violations.slice(0, 30))
    out.write(`  - F${violation.frame} [${violation.code}] ${violation.message}\n`);
  if (violations.length > 30) out.write(`  …另有 ${violations.length - 30} 条\n`);
}

defineOp({
  name: 'review_camera_math',
  cli: ['review', 'camera-math'],
  summary: '零渲染相机轨迹数学 QA：角速度、单帧急变与 dolly 速度跳变',
  description:
    '读取 {samples:[{frame,timeSec,position,target,fov?}],declaredCuts?,mode?} 或帧数组。默认 pan ≤10°/s、orbit ≤30°/s；声明切点外的单帧角速度急变 <2°/s，dolly 速度跳变 <0.05 dist/s。',
  examples: ['review_camera_math({"trajectory": "camera.json", "max_pan_deg": 10, "max_orbit_deg": 30})'],
  params: {
    trajectory: { type: 'string', description: '相机轨迹 JSON 路径', required: true, positional: 0 },
    max_pan_deg: { type: 'number', description: 'pan 角速度上限（°/s）', default: 10 },
    max_orbit_deg: { type: 'number', description: 'orbit 角速度上限（°/s）', default: 30 },
    mode: { type: 'string', description: '轨迹模式；缺省读取 JSON 或 auto', enum: ['pan', 'orbit', 'dolly', 'auto'] },
  },
  run: (p, { out }) => {
    const input = cameraInput(readJson(str(p.trajectory)));
    const report = analyzeCameraMath(input, {
      maxPanDegPerSec: num(p.max_pan_deg),
      maxOrbitDegPerSec: num(p.max_orbit_deg),
      ...(str(p.mode) ? { mode: str(p.mode) as CameraProbeMode } : {}),
    });
    out.write(
      `相机数学 QA：${report.pass ? '通过' : '未通过'} | ${report.summary.sampleCount} 帧 | ${report.violations.length} 条违规\n`,
    );
    printViolations(out, report.violations);
    return { data: report };
  },
});

defineOp({
  name: 'review_foot_skate',
  cli: ['review', 'foot-skate'],
  summary: '零渲染支撑脚滑步 QA：检测着地双脚的水平位移',
  description:
    '读取 {frames:[{frame,timeSec?,left,right,yGround?,contactThreshold?}],yGround?,contactThreshold?} 或帧数组。连续两帧着地的单脚水平位移达到 max_slip 即记录违规。',
  examples: ['review_foot_skate({"feet": "feet.json", "max_slip": 0.001})'],
  params: {
    feet: { type: 'string', description: '脚部轨迹 JSON 路径', required: true, positional: 0 },
    max_slip: { type: 'number', description: '每帧最大允许支撑脚水平滑移（世界单位）', default: 0.001 },
    y_ground: { type: 'number', description: '可选地面高度覆盖值' },
    contact_threshold: { type: 'number', description: '可选脚部接触高度容差覆盖值' },
  },
  run: (p, { out }) => {
    const input = footInput(readJson(str(p.feet)));
    const report = analyzeFootSkate(input, {
      maxSlip: num(p.max_slip),
      ...(isParamProvided(p, 'y_ground') ? { yGround: num(p.y_ground) } : {}),
      ...(isParamProvided(p, 'contact_threshold') ? { contactThreshold: num(p.contact_threshold) } : {}),
    });
    out.write(
      `支撑脚 QA：${report.pass ? '通过' : '未通过'} | maxSlip=${formatFixed(report.maxSlip, 6)} | 滑步帧=${report.slipFrameCount}\n`,
    );
    printViolations(out, report.violations);
    return { data: report };
  },
});
registerReviewCameraCommands();
