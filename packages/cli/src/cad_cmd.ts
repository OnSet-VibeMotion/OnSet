/**
 * CLI-only bridge commands for the optional `wrong-nebula/sculta` (MIT, v0.6.0+)
 * pure-Rust B-rep CAD engine and deterministic GLB-to-Stage planner.
 *
 * Every op is registered with `scopes: ['cli']` to preserve exact +0 B delta in
 * the Compact MCP Core tool schema budget.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as cad from '@onset/engine/cad';
import { atomicWrite } from '@onset/engine/fsutil';
import { marshalIndent } from '@onset/engine/gojson';
import { currentEnvironment } from './cli';
import { ExitError } from './cobra';
import { defineGroup } from './ops/cli';
import { bool, num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';
import './cad_quick3d_cmd';

defineGroup({
  path: ['cad'],
  summary: '可选 sculta B-rep CAD 引擎桥接与 GLB-to-Stage 规划',
  description:
    '检测本机可选的 wrong-nebula/sculta（MIT, v0.6.0+）纯 Rust 确定性 B-rep CAD CLI，安全无壳执行水密 GLB/STEP 构建与双跑 SHA-256 确定性复验，并规划 GLB 导入 Three.js Cinema PBR 或 Blender Cycles 舞台。未安装 sculta 不影响其他工作流。',
});

function timeoutMsFromSeconds(seconds: number): number {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) {
    throw new ParamError('--timeout 必须是 1..3600 秒的整数');
  }
  return seconds * 1000;
}

function safeJsonOutputPath(rawPath: string): string {
  if (rawPath.trim() === '') throw new ParamError('--out 不能为空');
  if (rawPath.includes('\0')) throw new ParamError('--out 不能包含 NUL 字节');
  if (rawPath.split(/[\\/]+/).includes('..')) throw new ParamError(`--out 不能包含目录遍历（..）：${rawPath}`);
  const resolved = path.resolve(process.cwd(), rawPath);
  if (path.extname(resolved).toLowerCase() !== '.json') {
    throw new ParamError(`--out 必须是 .json 文件：${rawPath}`);
  }
  return resolved;
}

defineOp({
  name: 'cad_check',
  cli: ['cad', 'check'],
  summary: '检测可选 sculta B-rep CAD CLI 与版本信息',
  description:
    '按 ONSET_SCULTA_BIN 环境变量与 PATH 确定性检测本机 sculta 可执行文件，并执行带超时的 --version 探测；未安装时正常返回并输出 MIT 安装说明。',
  examples: ['cad_check()'],
  scopes: ['cli'],
  params: {},
  run: async (_p, { out, signal }) => {
    const result = await cad.probeSculta({ env: currentEnvironment(), signal });
    out.write(
      result.installed
        ? `sculta：${result.binaryPath}\n版本：${result.version ?? '未知'}\n来源：${result.source ?? 'path'}\n`
        : `${result.installHint}\n`,
    );
    return { data: result };
  },
});

defineOp({
  name: 'cad_build',
  cli: ['cad', 'build'],
  summary: '安全无壳运行 sculta 构建水密 GLB（支持双跑 SHA-256 确定性校验）',
  description:
    '通过 execFile 非 shell 调用 sculta 构建输入脚本，所有输入/输出路径均约束在 --workdir 内；可选导出 STEP、零 GPU 预览 PNG 与双跑字节级 SHA-256 确定性校验。',
  examples: [
    'cad_build({"script":"part.sculta","out":"dist/part.glb","preview":"dist/preview.png","verify_determinism":true})',
  ],
  scopes: ['cli'],
  params: {
    script: { type: 'string', description: '输入 CAD 脚本/规格路径（位于 workdir 内）', required: true, positional: 0 },
    out: { type: 'string', description: '输出水密 .glb 文件路径（位于 workdir 内）', required: true },
    step: { type: 'string', description: '可选输出 .step/.stp 文件路径（位于 workdir 内）' },
    preview: { type: 'string', description: '可选零 GPU 工作室 PBR 预览 .png 输出路径（位于 workdir 内）' },
    verify_determinism: {
      type: 'boolean',
      description: '执行第二次隔离构建并校验 GLB 字节级 SHA-256 一致性',
      default: false,
    },
    timeout: { type: 'integer', description: '最长执行秒数（1..3600）', default: 60 },
    workdir: { type: 'string', description: '路径隔离根目录（缺省当前目录）', default: '.' },
  },
  run: async (p, { out, signal }) => {
    try {
      const result = await cad.buildScultaAsset({
        scriptPath: str(p.script),
        outGlbPath: str(p.out),
        outStepPath: str(p.step) || undefined,
        previewPath: str(p.preview) || undefined,
        verifyDeterminism: bool(p.verify_determinism),
        timeoutMs: timeoutMsFromSeconds(num(p.timeout)),
        workDir: path.resolve(process.cwd(), str(p.workdir) || '.'),
        env: currentEnvironment(),
        signal,
      });
      out.write(
        `GLB：${result.glbPath}\n大小：${result.byteSize} B\nSHA-256：${result.sha256}\n确定性校验：${result.deterministicVerified ? '通过' : '未启用'}\n`,
      );
      if (result.stepPath) out.write(`STEP：${result.stepPath}\n`);
      if (result.previewPath) out.write(`预览图：${result.previewPath}\n`);
      for (const warning of result.warnings) out.write(`警告：${warning}\n`);
      return { data: result };
    } catch (err) {
      if (err instanceof cad.ScultaBuildError) throw new ExitError(err.code ?? 1, err.message);
      throw err;
    }
  },
});

defineOp({
  name: 'cad_to_stage',
  cli: ['cad', 'to-stage'],
  summary: '生成水密 GLB 到 Three.js Cinema PBR 或 Blender Cycles 的舞台绑定计划',
  description:
    '根据主题描述、工程领域标志、目标舞台（threejs 或 blender）以及本地 sculta 可用性，生成包含单位缩放、材质槽位映射、灯光预设、回退指令与代码片段的 JSON 计划文件。',
  examples: [
    'cad_to_stage({"model":"dist/valve.glb","target":"threejs","out":"dist/stage-plan.json","subject":"CNC valve cutaway"})',
  ],
  scopes: ['cli'],
  params: {
    model: { type: 'string', description: '水密 .glb 模型路径', required: true, positional: 0 },
    target: {
      type: 'string',
      description: '目标舞台渲染器',
      enum: ['threejs', 'blender'],
      required: true,
    },
    out: { type: 'string', description: '输出计划 .json 文件路径', required: true },
    subject: { type: 'string', description: '资产/镜头主题描述（缺省取模型文件名）', default: '' },
    domain: {
      type: 'string',
      description: '显式指定领域分类',
      enum: ['mechanical', 'cutaway', 'scientific', 'architectural', 'product', 'organic', 'general'],
      default: '',
    },
    units: {
      type: 'string',
      description: '源 CAD 单位制（mm / cm / m）',
      enum: ['mm', 'cm', 'm'],
      default: '',
    },
    cutaway: { type: 'boolean', description: '强制标记为剖面/爆炸图结构', default: false },
    precision: { type: 'boolean', description: '强制标记为高精度机械结构', default: false },
    organic: { type: 'boolean', description: '强制标记为有机/角色几何', default: false },
  },
  run: async (p, { out, signal }) => {
    const modelPath = str(p.model);
    if (modelPath.trim() === '' || modelPath.includes('\0') || modelPath.split(/[\\/]+/).includes('..')) {
      throw new ParamError(`位置参数 MODEL 无效或包含目录遍历（..）：${modelPath}`);
    }
    const outPath = safeJsonOutputPath(str(p.out));
    const targetRaw = str(p.target);
    const preferredTarget: cad.CadStageTarget = targetRaw === 'blender' ? 'blender_cycles' : 'threejs_cinema_pbr';
    const domainRaw = str(p.domain);
    const unitsRaw = str(p.units);
    const probe = await cad.probeSculta({ env: currentEnvironment(), signal });

    const plan = cad.planCadToStage({
      subject: str(p.subject).trim() || path.basename(modelPath, path.extname(modelPath)),
      domain: domainRaw ? (domainRaw as cad.CadStageDomain) : undefined,
      units: unitsRaw ? (unitsRaw as cad.CadUnits) : undefined,
      cutaway: bool(p.cutaway),
      precisionMechanical: bool(p.precision),
      organic: bool(p.organic),
      preferredTarget,
      glbPath: modelPath,
      scultaAvailable: probe.installed,
    });

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    atomicWrite(outPath, `${marshalIndent(plan)}\n`);
    out.write(
      `舞台计划：${outPath}\n目标舞台：${plan.target}\n推荐几何源：${plan.recommendedSource}\n回退模式：${plan.fallbackUsed ? '是' : '否'}\n`,
    );
    return { data: { outPath, plan } };
  },
});
