/**
 * CLI-only `onset cad quick3d` and `onset cad bvh-lint`.
 *
 * Both ops use `scopes: ['cli']` so the Compact MCP Core schema stays at +0 B.
 * `quick3d` shells out only when the optional Apache-2.0 binary is installed.
 * `bvh-lint` is pure TypeScript and never needs that binary.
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
import { defineOp, isParamProvided, ParamError } from './ops/op';

const SELECTOR_HELP = cad.QUICK3D_FACE_SELECTORS.join(', ');

defineGroup({
  path: ['cad', 'quick3d'],
  summary: '可选 quick3d 语义面选择器 CLI（check / build）',
  description:
    '检测并调用可选的 quickagent-lab/quick3d（Apache-2.0）纯 Rust CLI。check 在二进制缺失时返回结构化安装说明与 13 个语义面选择器；build 用无壳 execFile 生成 .glb / .obj / .exr，并按固定顺序传递选择器。未安装 quick3d 不影响 bvh-lint 与其他工作流。',
});

function timeoutMsFromSeconds(seconds: number): number {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) {
    throw new ParamError('--timeout 必须是 1..3600 秒的整数');
  }
  return seconds * 1000;
}

function rejectTraversal(rawPath: string, flag: string): string {
  if (rawPath.trim() === '') throw new ParamError(`${flag} 不能为空`);
  if (rawPath.includes('\0')) throw new ParamError(`${flag} 不能包含 NUL 字节`);
  if (rawPath.split(/[\\/]+/).includes('..')) throw new ParamError(`${flag} 不能包含目录遍历（..）：${rawPath}`);
  return rawPath;
}

function jsonOutputPath(rawPath: string): string {
  const safe = rejectTraversal(rawPath, '--out');
  const resolved = path.resolve(process.cwd(), safe);
  if (path.extname(resolved).toLowerCase() !== '.json') throw new ParamError(`--out 必须是 .json 文件：${rawPath}`);
  return resolved;
}

defineOp({
  name: 'cad_quick3d_check',
  cli: ['cad', 'quick3d', 'check'],
  summary: '检测可选 quick3d CLI，并在缺失时返回安装与选择器说明',
  description: `按 ${cad.QUICK3D_ENV_VAR} 与 PATH 检测 quick3d，执行带超时的 --version 与 check。已安装时输出版本、路径与二进制 check 结果；未安装时退出码仍为 0，并返回 Apache-2.0 安装步骤与全部语义面选择器：${SELECTOR_HELP}。`,
  examples: ['onset cad quick3d check'],
  scopes: ['cli'],
  params: {},
  run: async (_p, { out, signal }) => {
    const result = await cad.runQuick3dCheck({ env: currentEnvironment(), signal });
    if (result.installed) {
      out.write(
        `quick3d：${result.binaryPath}\n版本：${result.version ?? '未知'}\n来源：${result.source ?? 'path'}\ncheck：${result.binaryCheck?.ok ? '通过' : '未通过'}\n选择器：${result.selectors.join(', ')}\n`,
      );
      if (result.binaryCheck && !result.binaryCheck.ok && result.binaryCheck.stderr.trim()) {
        out.write(`check 诊断：${result.binaryCheck.stderr.trim()}\n`);
      }
    } else {
      out.write(`${result.installHint}\n`);
      for (const step of result.setup?.steps ?? []) out.write(`${step}\n`);
    }
    return { data: result };
  },
});

defineOp({
  name: 'cad_quick3d_build',
  cli: ['cad', 'quick3d', 'build'],
  summary: '用 quick3d 按语义面选择器构建 .glb / .obj / .exr',
  description: `无壳调用 quick3d build。输入网格与全部输出都必须位于 --workdir 内。--selectors 是逗号分隔的子集，缺省为全部 13 个并按规范顺序传递：${SELECTOR_HELP}。至少给出一个 --out-glb、--out-obj 或 --out-exr。--verify-determinism 会再跑一次并比较 SHA-256。二进制缺失时返回安装说明并以退出码 127 结束。`,
  examples: [
    'onset cad quick3d build mesh.obj --out-glb dist/mesh.glb --out-obj dist/mesh.obj --out-exr dist/mesh.exr --selectors top,sharp_edges --verify-determinism',
  ],
  scopes: ['cli'],
  params: {
    input: {
      type: 'string',
      description: '输入网格路径（.obj / .glb / .gltf，位于 workdir 内）',
      required: true,
      positional: 0,
    },
    out_glb: { type: 'string', description: '输出水密或选择器着色 .glb 路径（位于 workdir 内）', default: '' },
    out_obj: { type: 'string', description: '输出 .obj 路径（位于 workdir 内）', default: '' },
    out_exr: { type: 'string', description: '输出 .exr 属性贴图路径（位于 workdir 内）', default: '' },
    selectors: {
      type: 'string',
      description: `逗号分隔的语义面选择器，缺省为全部：${SELECTOR_HELP}`,
      default: '',
    },
    seed: { type: 'integer', description: '确定性构建种子（0..2147483647）', default: 1 },
    verify_determinism: { type: 'boolean', description: '再构建一次并校验每个输出的 SHA-256', default: false },
    timeout: { type: 'integer', description: '最长执行秒数（1..3600）', default: 60 },
    workdir: { type: 'string', description: '路径隔离根目录（缺省当前目录）', default: '.' },
  },
  run: async (p, { out, signal }) => {
    try {
      const result = await cad.buildQuick3dAsset({
        inputPath: str(p.input),
        outGlbPath: str(p.out_glb) || undefined,
        outObjPath: str(p.out_obj) || undefined,
        outExrPath: str(p.out_exr) || undefined,
        selectors: str(p.selectors) ? [str(p.selectors)] : undefined,
        seed: num(p.seed),
        verifyDeterminism: bool(p.verify_determinism),
        timeoutMs: timeoutMsFromSeconds(num(p.timeout)),
        workDir: path.resolve(process.cwd(), str(p.workdir) || '.'),
        env: currentEnvironment(),
        signal,
      });
      out.write(
        `输入：${result.inputPath}\nSHA-256：${result.sha256}\n选择器：${result.selectors.join(', ')}\n种子：${result.seed}\n`,
      );
      if (result.glbPath) out.write(`GLB：${result.glbPath}\n`);
      if (result.objPath) out.write(`OBJ：${result.objPath}\n`);
      if (result.exrPath) out.write(`EXR：${result.exrPath}\n`);
      out.write(`确定性校验：${result.deterministicVerified ? '通过' : '未启用'}\n`);
      return { data: result };
    } catch (err) {
      if (err instanceof cad.Quick3dBuildError) throw new ExitError(err.code ?? 1, err.message);
      if (err instanceof cad.Quick3dPathError) throw new ExitError(1, err.message);
      throw err;
    }
  },
});

defineOp({
  name: 'cad_bvh_lint',
  cli: ['cad', 'bvh-lint'],
  summary: '用纯 TS BVH 检查物体浮动、地面下沉与互相穿透',
  description:
    '读取场景 JSON（objects[].id / aabb 或 mesh.positions，support=true 的物体只作为支撑），在进程内构建 AABB BVH，报告 floating（底部高于支撑超过容差）、sinking（低于 ground_y 超过容差）与 interpenetration（成对重叠深度超过容差）。每条边包含 delta、deltaY 与可执行的平移说明。不调用 quick3d。--strict 在仍有问题时以退出码 1 结束，报告文件仍会写出。',
  examples: [
    'cad_bvh_lint({"scene":"dist/contact-scene.json","out":"dist/contact-graph.json"})',
    'cad_bvh_lint({"scene":"dist/contact-scene.json","strict":true,"float_tolerance":0.02})',
  ],
  scopes: ['cli'],
  params: {
    scene: { type: 'string', description: '接触场景 .json 路径（含 objects 数组）', required: true, positional: 0 },
    out: { type: 'string', description: '可选接触图报告 .json 输出路径', default: '' },
    ground_y: { type: 'number', description: '地面平面的世界 Y。未传时用场景里的 ground_y，否则为 0', default: 0 },
    float_tolerance: {
      type: 'number',
      description: '高于支撑多少算浮动。未传时用场景里的 float_tolerance，否则为 0.02',
      default: 0.02,
    },
    sink_tolerance: {
      type: 'number',
      description: '低于地面多少算下沉。未传时用场景里的 sink_tolerance，否则为 0.005',
      default: 0.005,
    },
    overlap_tolerance: {
      type: 'number',
      description: '成对 AABB 重叠深度超过多少算穿透。未传时用场景里的 overlap_tolerance，否则为 0.01',
      default: 0.01,
    },
    strict: { type: 'boolean', description: '存在任何接触问题时以退出码 1 结束', default: false },
  },
  run: async (p, { out }) => {
    const scenePath = path.resolve(process.cwd(), rejectTraversal(str(p.scene), '位置参数 SCENE'));
    if (path.extname(scenePath).toLowerCase() !== '.json')
      throw new ParamError(`位置参数 SCENE 必须是 .json 文件：${str(p.scene)}`);
    if (!fs.existsSync(scenePath) || !fs.statSync(scenePath).isFile())
      throw new ParamError(`场景文件不存在：${scenePath}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
    } catch (err) {
      throw new ParamError(`场景 JSON 无法解析：${(err as Error).message}`);
    }
    let scene: cad.ContactLintInput;
    try {
      scene = cad.parseContactScene(parsed);
    } catch (err) {
      if (err instanceof cad.ContactLintError) throw new ParamError(err.message);
      throw err;
    }
    const report = cad.lintContactGraph({
      objects: scene.objects,
      groundY: isParamProvided(p, 'ground_y') ? num(p.ground_y) : scene.groundY,
      floatTolerance: isParamProvided(p, 'float_tolerance') ? num(p.float_tolerance) : scene.floatTolerance,
      sinkTolerance: isParamProvided(p, 'sink_tolerance') ? num(p.sink_tolerance) : scene.sinkTolerance,
      overlapTolerance: isParamProvided(p, 'overlap_tolerance') ? num(p.overlap_tolerance) : scene.overlapTolerance,
    });
    const outPath = str(p.out).trim();
    if (outPath) {
      const resolved = jsonOutputPath(outPath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      atomicWrite(resolved, `${marshalIndent(report)}\n`);
      out.write(`接触图：${resolved}\n`);
    }
    out.write(
      `物体：${report.objectCount}\nBVH 节点：${report.bvhNodeCount}\n浮动：${report.counts.floating}\n下沉：${report.counts.sinking}\n穿透：${report.counts.interpenetration}\n干净：${report.clean ? '是' : '否'}\n`,
    );
    if (bool(p.strict) && !report.clean) {
      throw new ExitError(1, `接触图发现 ${report.edges.length} 个问题`);
    }
    return { data: report };
  },
});
