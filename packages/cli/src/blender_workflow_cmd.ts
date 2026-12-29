/** Wave 17A Blender workflow commands. CLI-only: compact MCP core remains exactly +0 B. */
import './blender_ops_cmd';
import * as blender from '@onset/engine/blender';
import { currentEnvironment } from './cli';
import { ExitError } from './cobra';
import { defineGroup } from './ops/cli';
import { bool, num, str } from './ops/common';
import { defineOp } from './ops/op';

defineGroup({
  path: ['blender', 'checkpoint'],
  summary: '事务性 .blend 检查点',
  description: '保存、列出并原子恢复内容寻址的不可变 .blend 快照；全部操作仅使用 Node，安装 Blender 与否均可使用。',
});
defineGroup({
  path: ['blender', 'dream-loop'],
  summary: '概念图视觉迭代循环',
  description: '锁定概念目标图，逐轮比较渲染图的 RGB、亮度、色彩与构图指标，并记录人类或 VLM 批评与停止建议。',
});

function workDir(value: unknown): string {
  return str(value) || '.';
}

function rethrowProcess(error: unknown): never {
  if (error instanceof blender.BlenderProcessError) throw new ExitError(error.code, error.message);
  throw error;
}

defineOp({
  name: 'blender_checkpoint_save',
  cli: ['blender', 'checkpoint', 'save'],
  summary: '保存内容寻址、不可变且可回滚验证的 .blend 检查点',
  description: '纯 Node 实现，无需安装 Blender；快照与 manifest 原子写入 <workDir>/.onset-blender-checkpoints/。',
  examples: ['blender_checkpoint_save({"blend":"./scene.blend","label":"before-lighting"})'],
  scopes: ['cli'],
  params: {
    blend: { type: 'string', description: '要快照的 .blend 文件', required: true, positional: 0 },
    label: { type: 'string', description: '可选的人类可读标签' },
    dir: { type: 'string', description: '检查点工作目录', default: '.' },
  },
  run: (p, { out }) => {
    const result = blender.saveCheckpoint(str(p.blend), { workDir: workDir(p.dir), label: str(p.label) || undefined });
    out.write(`检查点：${result.id}\nSHA-256：${result.sha256}\n`);
    return { data: result };
  },
});

defineOp({
  name: 'blender_checkpoint_list',
  cli: ['blender', 'checkpoint', 'list'],
  summary: '按保存顺序列出事务性 .blend 检查点',
  description: '只读 manifest；没有检查点目录时返回空数组，不要求 Blender 或 FFmpeg。',
  examples: ['blender_checkpoint_list({"dir":"."})'],
  scopes: ['cli'],
  params: { dir: { type: 'string', description: '检查点工作目录', default: '.' } },
  run: (p, { out }) => {
    const result = blender.listCheckpoints({ workDir: workDir(p.dir) });
    if (result.length === 0) out.write('没有检查点。\n');
    for (const item of result) out.write(`${item.sequence}. ${item.id} ${item.label ?? ''} ${item.source}\n`);
    return { data: result };
  },
});

defineOp({
  name: 'blender_checkpoint_restore',
  cli: ['blender', 'checkpoint', 'restore'],
  summary: '原子恢复指定检查点并验证恢复后的 SHA-256',
  description: 'target 必须位于 workDir 内；拒绝目录遍历、符号链接逃逸和损坏的快照，失败时保留或回滚旧文件。',
  examples: ['blender_checkpoint_restore({"id":"0123456789abcdef","target":"./scene.blend"})'],
  scopes: ['cli'],
  params: {
    id: { type: 'string', description: '检查点 ID 或完整 SHA-256', required: true, positional: 0 },
    target: { type: 'string', description: '恢复目标 .blend 路径', required: true },
    dir: { type: 'string', description: '检查点工作目录', default: '.' },
  },
  run: (p, { out }) => {
    const result = blender.restoreCheckpoint(str(p.id), str(p.target), { workDir: workDir(p.dir) });
    out.write(`已恢复并验证：${result.target}\nSHA-256：${result.sha256}\n`);
    return { data: result };
  },
});

defineOp({
  name: 'blender_views',
  cli: ['blender', 'views'],
  summary: '只读渲染 front/back/left/right/top/iso-3q 六视图与 3×2 标签联系表',
  description:
    '临时相机按场景包围盒自动取景，使用 Workbench/EEVEE 输出 PNG；不保存或改写源 .blend。未安装 Blender 时返回计划视图。',
  examples: ['blender_views({"blend":"./scene.blend","out":"./views","sheet":"./contact.png","res":512})'],
  scopes: ['cli'],
  params: {
    blend: { type: 'string', description: '输入 .blend 文件', required: true, positional: 0 },
    out: { type: 'string', description: '六张 PNG 输出目录', required: true },
    sheet: { type: 'string', description: '可选 3×2 标签联系表 PNG' },
    res: { type: 'integer', description: '正方形预览边长（16..4096）', default: 512 },
  },
  run: async (p, { out, signal }) => {
    try {
      const result = await blender.captureViewportViews(str(p.blend), {
        outDir: str(p.out),
        contactSheet: str(p.sheet) || undefined,
        resolution: num(p.res),
        env: currentEnvironment(),
        projectDir: process.cwd(),
        signal,
      });
      if (!result.available)
        out.write(`Blender 不可用：${result.reason}\n计划视图：${result.plannedViews.join(', ')}\n`);
      else {
        for (const view of result.views) out.write(`${view.name}：${view.path}\n`);
        if (result.contactSheet) out.write(`联系表：${result.contactSheet}\n`);
      }
      return { data: result };
    } catch (error) {
      rethrowProcess(error);
    }
  },
});

defineOp({
  name: 'blender_dream_loop_init',
  cli: ['blender', 'dream-loop', 'init'],
  summary: '锁定概念目标图并初始化持久化视觉迭代循环',
  description: '记录目标图 SHA-256、最大轮数、收敛分数与平台期策略；只初始化状态，不需要 Blender。',
  examples: ['blender_dream_loop_init({"session_dir":"./lookdev","target":"./concept.png","max_iters":5})'],
  scopes: ['cli'],
  params: {
    session_dir: { type: 'string', description: 'dream-loop.json 所在会话目录', required: true, positional: 0 },
    target: { type: 'string', description: '锁定的概念目标图片', required: true },
    max_iters: { type: 'integer', description: '最大迭代次数（1..100）', default: 5 },
    convergence_score: { type: 'number', description: '收敛目标分数（0..100）', default: 90 },
  },
  run: (p, { out }) => {
    const result = blender.initDreamLoop(str(p.session_dir), {
      targetImage: str(p.target),
      maxIterations: num(p.max_iters),
      convergenceScore: num(p.convergence_score),
    });
    out.write(
      `目标图：${result.targetImage}\n最大轮数：${result.maxIterations}；收敛分数：${result.convergenceScore}\n`,
    );
    return { data: result };
  },
});

defineOp({
  name: 'blender_dream_loop_eval',
  cli: ['blender', 'dream-loop', 'eval'],
  summary: '比较本轮渲染与概念图，输出视觉分数、增量和可执行批评提示',
  description: '经 OnSet mediaprobe 调 FFmpeg 确定性缩放到 64×64 RGB，再纯 Node 计算 MAE、亮度直方图、色彩与构图指标。',
  examples: [
    'blender_dream_loop_eval({"session_dir":"./lookdev","render":"./iteration-1.png","notes":"human critic"})',
  ],
  scopes: ['cli'],
  params: {
    session_dir: { type: 'string', description: '已初始化的会话目录', required: true, positional: 0 },
    render: { type: 'string', description: '本轮渲染图片', required: true },
    notes: { type: 'string', description: '可选人类或 VLM 批评记录', fileRef: true },
  },
  run: async (p, { out, signal }) => {
    const result = await blender.evaluateDreamIteration(str(p.session_dir), {
      renderImage: str(p.render),
      notes: str(p.notes) || undefined,
      env: currentEnvironment(),
      signal,
    });
    const delta =
      result.improvementDelta === null
        ? '首轮'
        : `${result.improvementDelta >= 0 ? '+' : ''}${result.improvementDelta}`;
    out.write(`第 ${result.iteration} 轮：score=${result.metrics.score}（${delta}）\n`);
    out.write(
      `MAE=${result.metrics.maeRgb}；lumaDist=${result.metrics.lumaDist}；colorScore=${result.metrics.colorScore}\n`,
    );
    for (const kind of ['exposure', 'lighting', 'palette', 'framing'] as const) {
      for (const hint of result.hints[kind]) out.write(`[${kind}] ${hint}\n`);
    }
    if (result.stopRecommended) out.write(`建议停止：${result.stopReason}\n`);
    return { data: result };
  },
});

defineOp({
  name: 'blender_lock',
  cli: ['blender', 'lock'],
  summary: '只读重开 .blend 执行 shot-lock 封签、4/16/48 线性耗时标定与 5×960px 局部裁剪',
  description:
    '以 --disable-autoexec 和 use_scripts=False 重开已保存 .blend，不修改源文件；校验分辨率/帧率/帧范围/相机区/主体 NDC/DOF/无脚本驱动/must_see，执行 4/16/48 采样耗时标定（reach >= 64），写出 5 张 <=960px 局部 crop 与 SHA-256 lock-receipt.json。未安装 Blender 时返回结构化 unavailable JSON。',
  examples: ['blender_lock({"blend":"./shot.blend","contract":"./shot.json","out":"./lock","budget_s":60})'],
  scopes: ['cli'],
  params: {
    blend: { type: 'string', description: '输入 .blend 文件', required: true, positional: 0 },
    contract: { type: 'string', description: 'shot-lock 合同 JSON 文件路径', required: true },
    out: { type: 'string', description: '证据与 lock-receipt.json 输出目录', required: true },
    budget_s: { type: 'number', description: '单帧渲染时间预算（秒，默认 60）', default: 60 },
    rules_only: { type: 'boolean', description: '仅检查静态规则，跳过耗时标定与渲染裁剪', default: false },
    require_pass: { type: 'boolean', description: '规则或校验未通过时以退出码 3 失败', default: false },
    timeout: { type: 'integer', description: '最长执行秒数（1..3600）', default: 300 },
  },
  run: async (p, { out, signal }) => {
    const timeoutS = num(p.timeout);
    if (!Number.isInteger(timeoutS) || timeoutS < 1 || timeoutS > 3600) {
      throw new ExitError(1, '--timeout 必须是 1..3600 秒的整数');
    }
    try {
      const result = await blender.lockBlenderShot(str(p.blend), {
        contractPath: str(p.contract),
        outDir: str(p.out),
        budgetS: num(p.budget_s),
        rulesOnly: bool(p.rules_only),
        env: currentEnvironment(),
        projectDir: process.cwd(),
        timeoutMs: timeoutS * 1000,
        signal,
      });
      if (!result.installed) {
        out.write(`Blender 不可用：${result.reason}\n计划规则：${result.planned_rules.join(', ')}\n`);
        return { data: result };
      }
      out.write(`shot-lock：${result.pass ? '通过' : '未通过'}\n回执：${result.receipt_path}\n`);
      if (result.receipt.rules_failed.length > 0) {
        out.write(`未通过规则：${result.receipt.rules_failed.join(', ')}\n`);
      }
      if (bool(p.require_pass) && !result.pass) {
        throw new ExitError(3, `shot-lock 未通过：${result.receipt.rules_failed.join(', ') || '存在错误'}`);
      }
      return { data: result };
    } catch (error) {
      rethrowProcess(error);
    }
  },
});
