/**
 * CLI review extensions for pose QA and scientific cutaway planning.
 * Registered by review_cmd.ts; CLI-only scopes keep the complete compact MCP schema at +0 B.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  type BlenderDetection,
  type DetectBlenderOptions,
  defaultExecFile,
  detectBlender,
} from '@onset/engine/blender';
import {
  type PoseContactReport,
  type PoseViolation,
  routeCutaway,
  searchBlenderSpecialists,
  validateMechanismSpec,
  validatePoseContact,
} from '@onset/engine/cutaway';
import { currentEnvironment } from './cli';
import { num, str } from './ops/common';
import { defineOp, type OpContext } from './ops/op';

function readJson(file: string): unknown {
  const value = file.trim();
  if (!value || value.includes('\0')) throw new Error('必须提供有效的 JSON 输入路径');
  const resolved = path.resolve(value);
  if (path.extname(resolved).toLowerCase() !== '.json') throw new Error('QA 输入路径必须使用 .json 扩展名');
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) throw new Error(`QA 输入不是可读文件：${resolved}`);
  if (fs.statSync(resolved).size > 64 * 1024 * 1024) throw new Error('QA JSON 输入不能超过 64 MiB');
  try {
    return JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (error) {
    throw new Error(`QA JSON 无法解析：${(error as Error).message}`, { cause: error });
  }
}
function printViolations(out: OpContext['out'], report: PoseContactReport): void {
  const label = (violation: PoseViolation) => violation.joint ?? violation.actorBone ?? 'pose';
  for (const violation of report.violations.slice(0, 30))
    out.write(`  - F${violation.frame} [${violation.code}] ${label(violation)}: ${violation.message}\n`);
  if (report.violations.length > 30) out.write(`  …另有 ${report.violations.length - 30} 条\n`);
}

interface ReviewDetectBlenderOptions extends DetectBlenderOptions {
  signal: AbortSignal;
}

/** Keep Blender's optional discovery total while making this CLI operation cancellable. */
export async function detectBlenderForReview({
  signal,
  ...opts
}: ReviewDetectBlenderOptions): Promise<BlenderDetection> {
  signal.throwIfAborted();
  const execute = opts.execFileFn ?? defaultExecFile;
  const detection = await detectBlender({
    ...opts,
    execFileFn: (executable, args, options) => {
      signal.throwIfAborted();
      return execute(executable, args, { ...options, signal });
    },
  });
  signal.throwIfAborted();
  return detection;
}

/** Called exactly once by review_cmd.ts, avoiding any cli.ts or 17A/17C registration changes. */
export function registerReviewPoseCommands(): void {
  defineOp({
    name: 'review_pose_contact',
    cli: ['review', 'pose-contact'],
    summary: '3D 角色黄金姿态、手腕防翻转与 0–5 mm 道具接触 QA',
    description:
      '读取 {frames:[{frame,timeSec,joints,contacts}]}。expectedContact=true 时默认允许 0–5 mm，<-1 mm 判穿透；检查左右 LowerArm/Hand 四元数相对姿态、>65°/帧跳变，以及躯干遮挡和退化包围盒。',
    examples: ['review_pose_contact({"pose_scene":"pose-scene.json","max_gap_mm":5,"max_wrist_twist":120})'],
    scopes: ['cli'],
    params: {
      pose_scene: { type: 'string', description: '角色姿态与接触遥测 JSON', required: true, positional: 0 },
      max_gap_mm: { type: 'number', description: '预期接触允许的最大间隙（毫米）', default: 5 },
      max_wrist_twist: { type: 'number', description: '手腕相对姿态最大角度（度）', default: 120 },
    },
    run: (p, { out }) => {
      const maxGapMillimeters = num(p.max_gap_mm);
      if (maxGapMillimeters < 0) throw new Error('max_gap_mm 不能为负数');
      const report = validatePoseContact(readJson(str(p.pose_scene)), {
        maxGapMeters: maxGapMillimeters / 1000,
        maxWristTwistDeg: num(p.max_wrist_twist),
      });
      out.write(
        `姿态接触 QA：${report.pass ? '通过' : '未通过'} | ${report.summary.frames} 帧 | ` +
          `接触 ${report.summary.contactsChecked} 项 | 违规 ${report.violations.length} 条\n`,
      );
      printViolations(out, report);
      return { data: report };
    },
  });

  defineOp({
    name: 'review_cutaway_route',
    cli: ['review', 'cutaway-route'],
    summary: '验证 mechanism_spec.json 并确定性路由 3D 剖切后端',
    description:
      '在 threejs、blender_glb、blender_render、procedural_cad、external_asset 中选择后端。Cycles 优先 Blender 渲染；CAD 精度走程序化 CAD；外部 GLB 直接复用；Blender 不可用时给出明确 Three.js 回退原因。',
    examples: ['review_cutaway_route({"mechanism_spec":"mechanism_spec.json","blender_available":"auto"})'],
    scopes: ['cli'],
    params: {
      mechanism_spec: { type: 'string', description: '机构剖切声明 JSON', required: true, positional: 0 },
      blender_available: {
        type: 'string',
        description: 'Blender 能力：auto 检测或强制 true/false',
        default: 'auto',
        enum: ['auto', 'true', 'false'],
      },
    },
    run: async (p, { out, signal }) => {
      const spec = validateMechanismSpec(readJson(str(p.mechanism_spec)));
      const mode = str(p.blender_available) || 'auto';
      const detection = mode === 'auto' ? await detectBlenderForReview({ env: currentEnvironment(), signal }) : null;
      const blenderAvailable = detection ? detection.installed && detection.supported : mode === 'true';
      const decision = routeCutaway(spec, { blenderAvailable });
      out.write(
        `剖切后端：${decision.backend} | Blender=${blenderAvailable ? '可用' : '不可用'} | ${decision.reason}\n`,
      );
      if (decision.fallbackReason) out.write(`回退原因：${decision.fallbackReason}\n`);
      if (detection?.installHint && !blenderAvailable) out.write(`${detection.installHint}\n`);
      return { data: { ...decision, title: spec.title, blender_availability: mode } };
    },
  });

  defineOp({
    name: 'review_blender_specialists',
    cli: ['review', 'blender-specialists'],
    summary: '按需检索 Blender 专家工艺索引，不预载完整指南',
    description:
      '只读取 specialist-index.json 的 id/title/tags/file/summary/whenToUse，按关键词相关性排序。选择匹配项后再读取对应 specialists/*.md，避免系统提示词膨胀。',
    examples: ['review_blender_specialists({"query":"volumetric AgX"})'],
    scopes: ['cli'],
    params: { query: { type: 'string', description: '可选检索关键词；省略时列出全部 8 项', default: '' } },
    run: (p, { out }) => {
      const query = str(p.query).trim();
      const results = searchBlenderSpecialists(query);
      for (const result of results) {
        out.write(`${result.id} | ${result.title}\n  ${result.summary}\n  ${result.file}\n`);
      }
      out.write(`共 ${results.length} 项匹配${query ? `：${query}` : ''}\n`);
      return { data: { query, count: results.length, results } };
    },
  });
}
