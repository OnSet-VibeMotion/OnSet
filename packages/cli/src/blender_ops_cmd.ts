/**
 * Wave 21B Blender declarative op contract, transactional local asset library, and contact QA CLI.
 * CLI-only (scopes: ['cli']): compact MCP core delta remains exactly +0 B.
 */
import * as blender from '@onset/engine/blender';
import { currentEnvironment } from './cli';
import { ExitError } from './cobra';
import { defineGroup } from './ops/cli';
import { bool, num, str, strs } from './ops/common';
import { defineOp, isParamProvided } from './ops/op';

defineGroup({
  path: ['blender', 'lib'],
  summary: '事务性本地 Blender 资产库',
  description:
    '管理内容寻址的本地 Blender 资产库（index.json + blobs/<sha256>），支持 .blend/.glb/.hdr 与材质配方 JSON 的原子入库、标签检索、读时 SHA-256 校验与事务移除。',
});

function workDir(value: unknown): string {
  return str(value) || '.';
}

function rethrowProcess(error: unknown): never {
  if (error instanceof blender.BlenderProcessError) throw new ExitError(error.code, error.message);
  throw error;
}

function parseBoundsMm(raw: string): blender.AssetBoundsMm | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parts = trimmed.split(',').map((item) => Number(item.trim()));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n) || n <= 0)) {
    throw new ExitError(1, '--bounds-mm 必须是 x,y,z 三个有限正数（毫米）');
  }
  return { x: parts[0]!, y: parts[1]!, z: parts[2]! };
}

defineOp({
  name: 'blender_ops',
  cli: ['blender', 'ops'],
  summary: '校验或执行声明式 Blender JSON 批处理操作（支持 dry-run 与自动回滚检查点）',
  description:
    '严格校验 BlenderOpBatch JSON（覆盖 scene/mesh/transform/material/light/camera/modifier/rig/animation/export，禁止任意原始代码注入）。支持 --device/--denoise 预设（缺 GPU 时自动回退 CPU+OIDN）；--dry-run 仅校验并生成执行计划（无需安装 Blender）；--checkpoint 在执行前保存 .blend 快照并在失败时自动回滚验证。未安装 Blender 时返回结构化 unavailable JSON。',
  examples: ['blender_ops({"ops":"./ops.json","device":"optix","denoise":"auto","dry_run":true})'],
  scopes: ['cli'],
  params: {
    ops: { type: 'string', description: '声明式 BlenderOpBatch JSON 文件路径', required: true, positional: 0 },
    blend: { type: 'string', description: '可选输入 .blend 文件路径' },
    out: { type: 'string', description: '可选输出 .blend 文件路径' },
    device: {
      type: 'string',
      description: '可选 Cycles 渲染设备预设（保存前写入场景；不可用时回退 CPU）',
      enum: ['auto', 'optix', 'cuda', 'metal', 'cpu'],
    },
    denoise: {
      type: 'string',
      description: '可选 Cycles 降噪预设（OptiX 不可用时回退 OIDN）',
      enum: ['auto', 'optix', 'oidn', 'off'],
    },
    dry_run: { type: 'boolean', description: '仅做契约校验并输出执行计划，不启动 Blender', default: false },
    checkpoint: { type: 'boolean', description: '执行前保存事务性快照并在失败时自动回滚', default: false },
    timeout: { type: 'integer', description: '最长执行秒数（1..3600）', default: 120 },
  },
  run: async (p, { out, signal }) => {
    const timeoutS = num(p.timeout);
    if (!Number.isInteger(timeoutS) || timeoutS < 1 || timeoutS > 3600) {
      throw new ExitError(1, '--timeout 必须是 1..3600 秒的整数');
    }
    const result = await blender.runBlenderOps(str(p.ops), {
      blend: str(p.blend) || undefined,
      out: str(p.out) || undefined,
      device: isParamProvided(p, 'device') ? (str(p.device) as blender.BlenderDevicePreset) : undefined,
      denoise: isParamProvided(p, 'denoise') ? (str(p.denoise) as blender.BlenderDenoisePreset) : undefined,
      dryRun: bool(p.dry_run),
      checkpoint: bool(p.checkpoint),
      env: currentEnvironment(),
      projectDir: process.cwd(),
      timeoutMs: timeoutS * 1000,
      signal,
    });
    if (result.dry_run) {
      out.write(`校验通过（dry-run）：${result.plan.op_count} 条操作，族=${result.plan.families.join(', ')}\n`);
      return { data: result };
    }
    if (!result.installed) {
      out.write(`Blender 不可用：${result.reason}\n计划操作数：${result.plan.op_count}\n`);
      return { data: result };
    }
    if (!result.ok) {
      out.write(`执行失败：${result.error}${result.rolled_back ? '（已自动回滚检查点）' : ''}\n`);
      throw new ExitError(result.code, result.error);
    }
    out.write(`已执行 ${result.applied} 条操作${result.saved ? `，已保存 ${result.saved}` : ''}\n`);
    return { data: result };
  },
});

defineOp({
  name: 'blender_lib_list',
  cli: ['blender', 'lib', 'list'],
  summary: '按标签、分类、类型或关键词检索本地 Blender 资产库',
  description: '读取 <dir>/.onset-blender-assets/index.json 并按字典序返回匹配资产；纯 Node 实现，无需安装 Blender。',
  examples: ['blender_lib_list({"tag":"wood","dir":"."})'],
  scopes: ['cli'],
  params: {
    tag: { type: 'string', description: '按单个标签筛选' },
    category: { type: 'string', description: '按分类筛选' },
    kind: {
      type: 'string',
      description: '按资产类型筛选',
      enum: ['blend', 'glb', 'hdr', 'material-recipe'],
    },
    query: { type: 'string', description: '按名称/分类/标签/ID 子串检索' },
    dir: { type: 'string', description: '资产库工作目录', default: '.' },
  },
  run: (p, { out }) => {
    const kind = str(p.kind) as blender.AssetKind | '';
    const items = blender.listAssets({
      workDir: workDir(p.dir),
      tag: str(p.tag) || undefined,
      category: str(p.category) || undefined,
      kind: kind || undefined,
      query: str(p.query) || undefined,
    });
    if (items.length === 0) out.write('资产库中没有匹配条目。\n');
    for (const item of items) out.write(`${item.id} [${item.kind}] ${item.name} (${item.category})\n`);
    return { data: items };
  },
});

defineOp({
  name: 'blender_lib_add',
  cli: ['blender', 'lib', 'add'],
  summary: '将 .blend/.glb/.hdr 或材质配方 JSON 原子入库到本地资产库',
  description:
    '计算内容 SHA-256 并以 tmp+rename 原子写入 blobs/<sha256> 与 index.json，同时记录分类、许可证、标签、毫米包围盒与面数元数据。无需安装 Blender。',
  examples: ['blender_lib_add({"file":"./chair.glb","name":"Oak Chair","category":"furniture","license":"CC0-1.0"})'],
  scopes: ['cli'],
  params: {
    file: { type: 'string', description: '源资产文件（.blend/.glb/.hdr/.json）', required: true, positional: 0 },
    name: { type: 'string', description: '资产显示名称', required: true },
    category: { type: 'string', description: '资产分类（如 furniture/lighting/material）', required: true },
    license: { type: 'string', description: '可选许可证标识（如 CC0-1.0）' },
    tag: { type: 'strings', description: '可重复传入的检索标签' },
    bounds_mm: { type: 'string', description: '可选毫米包围盒 x,y,z' },
    poly_count: { type: 'integer', description: '可选三角面/多边形数量' },
    dir: { type: 'string', description: '资产库工作目录', default: '.' },
  },
  run: (p, { out }) => {
    const entry = blender.addAsset(str(p.file), {
      workDir: workDir(p.dir),
      name: str(p.name),
      category: str(p.category),
      license: str(p.license) || undefined,
      tags: strs(p.tag),
      boundsMm: parseBoundsMm(str(p.bounds_mm)),
      polyCount: isParamProvided(p, 'poly_count') ? num(p.poly_count) : undefined,
    });
    out.write(`已入库：${entry.id}\nSHA-256：${entry.sha256}\n`);
    return { data: entry };
  },
});

defineOp({
  name: 'blender_lib_get',
  cli: ['blender', 'lib', 'get'],
  summary: '校验并读取本地资产库条目（可选原子导出副本）',
  description:
    '按资产 ID、完整 SHA-256 或唯一前缀（>=8 位）读取资产并在读时验证 SHA-256 完整性；可选 --copy-to 原子写出副本。',
  examples: ['blender_lib_get({"id":"blend-0123456789ab-abcdef","dir":"."})'],
  scopes: ['cli'],
  params: {
    id: { type: 'string', description: '资产 ID 或 SHA-256/唯一前缀', required: true, positional: 0 },
    copy_to: { type: 'string', description: '可选原子导出目标路径' },
    dir: { type: 'string', description: '资产库工作目录', default: '.' },
  },
  run: (p, { out }) => {
    const result = blender.getAsset(str(p.id), {
      workDir: workDir(p.dir),
      copyTo: str(p.copy_to) || undefined,
      verify: true,
    });
    out.write(`资产：${result.entry.id}\n路径：${result.blobPath}\n已校验：${result.verified}\n`);
    return { data: result };
  },
});

defineOp({
  name: 'blender_lib_remove',
  cli: ['blender', 'lib', 'remove'],
  summary: '事务性移除本地资产库条目并在无引用时清理 blob',
  description: '先原子更新 index.json，仅当没有其他条目引用相同 SHA-256 时删除 blob；删除失败会自动回滚索引。',
  examples: ['blender_lib_remove({"id":"blend-0123456789ab-abcdef","dir":"."})'],
  scopes: ['cli'],
  params: {
    id: { type: 'string', description: '资产 ID 或 SHA-256/唯一前缀', required: true, positional: 0 },
    dir: { type: 'string', description: '资产库工作目录', default: '.' },
  },
  run: (p, { out }) => {
    const result = blender.removeAsset(str(p.id), { workDir: workDir(p.dir) });
    out.write(`已移除：${result.removed.id}${result.blobRemoved ? '（已回收 blob）' : '（共享 blob 已保留）'}\n`);
    return { data: result };
  },
});

defineOp({
  name: 'blender_contact_qa',
  cli: ['blender', 'contact-qa'],
  summary: '只读执行薄壁与多接触装配间隙/穿透/悬浮几何质检',
  description:
    '以 --disable-autoexec 只读重开 .blend，测量 contactPairs 的最小表面距离、穿透深度、悬浮漂移与薄壁厚度，输出结构化 pass/warn/fail 报告、修复平移 delta 与 findings-ledger 兼容条目。未安装 Blender 时返回 ok:true, installed:false。',
  examples: ['blender_contact_qa({"blend":"./assembly.blend","spec":"./pairs.json","out":"./report.json"})'],
  scopes: ['cli'],
  params: {
    blend: { type: 'string', description: '输入 .blend 文件路径', required: true, positional: 0 },
    spec: { type: 'string', description: '接触对规范 JSON 文件路径（contactPairs）', required: true },
    out: { type: 'string', description: '可选 JSON 报告输出路径' },
    ledger: { type: 'string', description: '可选 Wave 19C findings-ledger 目录或 JSON 路径' },
    require_pass: { type: 'boolean', description: '存在 fail 项时以退出码 3 失败', default: false },
    timeout: { type: 'integer', description: '最长执行秒数（1..3600）', default: 120 },
  },
  run: async (p, { out, signal }) => {
    const timeoutS = num(p.timeout);
    if (!Number.isInteger(timeoutS) || timeoutS < 1 || timeoutS > 3600) {
      throw new ExitError(1, '--timeout 必须是 1..3600 秒的整数');
    }
    try {
      const result = await blender.runBlenderContactQa(str(p.blend), {
        specPath: str(p.spec),
        outPath: str(p.out) || undefined,
        ledgerPath: str(p.ledger) || undefined,
        env: currentEnvironment(),
        projectDir: process.cwd(),
        timeoutMs: timeoutS * 1000,
        signal,
      });
      if (!result.installed) {
        out.write(`Blender 不可用：${result.reason}\n计划检查对数：${result.planned_pairs.length}\n`);
        return { data: result };
      }
      out.write(
        `contact-qa：${result.status}（pass=${result.summary.pass} warn=${result.summary.warn} fail=${result.summary.fail}）\n`,
      );
      if (bool(p.require_pass) && !result.pass) {
        throw new ExitError(3, `contact-qa 未通过：fail=${result.summary.fail}`);
      }
      return { data: result };
    } catch (error) {
      rethrowProcess(error);
    }
  },
});
