/** CLI-only optional Blender discovery, secure headless jobs, GLB assets, and offline plates. */
import * as blender from '@onset/engine/blender';
import { currentEnvironment } from './cli';
import { ExitError } from './cobra';
import { defineGroup } from './ops/cli';
import { bool, num, str, strs } from './ops/common';
import { defineOp, ParamError } from './ops/op';

defineGroup({
  path: ['blender'],
  summary: '可选 Blender 3D 资产与离线镜头桥接',
  description:
    '检测本机 Blender 4.2+ 与 @el4cteo/blender-skills，安全运行无头 Python 工具，导出经过重新导入 QA 的 GLB，或把 Cycles/EEVEE/Workbench PNG 序列编码为 HyperFrames 镜头。未安装 Blender 不影响其他工作流。',
});

function timeoutMs(seconds: number): number {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600)
    throw new ParamError('--timeout 必须是 1..3600 秒的整数');
  return seconds * 1000;
}

function rethrowProcess(err: unknown): never {
  if (err instanceof blender.BlenderProcessError) throw new ExitError(err.code, err.message);
  throw err;
}

function environment(): Record<string, string> {
  return currentEnvironment();
}

function textResult(result: blender.BlenderRunResult): blender.BlenderRunResult {
  if (!result.ok) throw new ExitError(result.code, result.error ?? `Blender 执行失败（退出码 ${result.code}）`);
  return result;
}

defineOp({
  name: 'blender_check',
  cli: ['blender', 'check'],
  summary: '检测可选 Blender、版本支持状态与外部 blender-skills',
  description: '按 BLENDER_EXE、PATH 和平台标准位置确定性检测；只读检查始终正常返回，缺少 Blender 时给出安装提示。',
  examples: ['blender_check({"project":"."})'],
  scopes: ['cli'],
  params: { project: { type: 'string', description: '用于查找项目内 blender-skills 的项目目录', default: '.' } },
  run: async (p, { out }) => {
    const result = await blender.detectBlender({ env: environment(), projectDir: str(p.project) || '.' });
    out.write(
      result.installed
        ? `Blender：${result.executable}\n版本：${result.version?.raw ?? '未知'}；支持：${result.supported ? '是' : '否'}\n`
        : `${result.installHint}\n`,
    );
    if (result.externalSkillsPath) out.write(`blender-skills：${result.externalSkillsPath}\n`);
    return { data: result };
  },
});

defineOp({
  name: 'blender_run',
  cli: ['blender', 'run'],
  summary: '安全运行内置、用户 Python 或外部 blender-skills 无头任务',
  description:
    '使用 execFile 参数数组，不经过 shell；支持 --blend/--empty、--save、--require-pass、超时与取消。内置工具为 env_report、export_glb_qa、render_batch，其余名称交给已检测的 blender-skills。',
  examples: [
    'blender_run({"tool":"env_report","empty":true})',
    'blender_run({"script":"./tool.py","blend":"./shot.blend","require_pass":true,"tool_args":["--verbose"]})',
  ],
  scopes: ['cli'],
  params: {
    script: { type: 'string', description: '用户 Python .py 文件（与 --tool 二选一）' },
    tool: { type: 'string', description: '内置工具名或外部 blender-skills 工具名（与 --script 二选一）' },
    blend: { type: 'string', description: '输入 .blend 文件' },
    empty: { type: 'boolean', description: '从空场景启动，不能与 --blend 同用', default: false },
    save: { type: 'string', description: '任务完成后另存 .blend 工作副本' },
    require_pass: { type: 'boolean', description: '最终结果没有 pass=true 时以退出码 3 失败', default: false },
    timeout: { type: 'integer', description: '最长执行秒数（1..3600）', default: 120 },
    tool_args: { type: 'strings', description: '置于 -- 后原样传给工具的参数', positional: 'rest', cliOnly: true },
  },
  run: async (p, { out, signal }) => {
    const result = textResult(
      await blender.runBlender({
        env: environment(),
        projectDir: process.cwd(),
        script: str(p.script) || undefined,
        tool: str(p.tool) || undefined,
        blend: str(p.blend) || undefined,
        empty: bool(p.empty),
        save: str(p.save) || undefined,
        requirePass: bool(p.require_pass),
        timeoutMs: timeoutMs(num(p.timeout)),
        args: strs(p.tool_args),
        signal,
      }),
    );
    if (result.stdout) out.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
    return { data: result };
  },
});

defineOp({
  name: 'blender_export_glb',
  cli: ['blender', 'export-glb'],
  summary: '导出并重新导入验证 GLB，生成 Cinema PBR 资产清单与挂载片段',
  description:
    '内置 export_glb_qa 检查三角形、边界、UV、材质、缺失贴图与可选三角形预算；输出 asset-manifest.json 和 three-stage-snippet.js。',
  examples: [
    'blender_export_glb({"blend":"./product.blend","out":"./assets/product.glb","max_triangles":100000,"require_pass":true})',
  ],
  scopes: ['cli'],
  params: {
    blend: { type: 'string', description: '输入 .blend 文件', required: true },
    out: { type: 'string', description: '输出 .glb 文件', required: true },
    objects: { type: 'strings', description: '仅导出这些对象名（可重复传入）' },
    max_triangles: { type: 'integer', description: '最大三角形预算；0 表示不限制', default: 0 },
    require_pass: { type: 'boolean', description: 'QA 未通过时以退出码 3 失败', default: false },
  },
  run: async (p, { out, signal }) => {
    try {
      const result = await blender.exportGlbForStage({
        env: environment(),
        projectDir: process.cwd(),
        blend: str(p.blend),
        out: str(p.out),
        objects: strs(p.objects),
        maxTriangles: num(p.max_triangles) || undefined,
        requirePass: bool(p.require_pass),
        signal,
      });
      out.write(`GLB：${result.glbPath}\n资产清单：${result.manifestPath}\nCinema PBR 片段：${result.snippetPath}\n`);
      return { data: result };
    } catch (err) {
      rethrowProcess(err);
    }
  },
});

defineOp({
  name: 'blender_render',
  cli: ['blender', 'render'],
  summary: '离线渲染 Cycles/EEVEE/Workbench 帧并编码为 HyperFrames 镜头',
  description:
    '按精确画布与 fps 渲染连续 PNG 帧，经 execFile 调用 FFmpeg 编码 MP4；透明模式输出 WebM。--safe-area 使用 left,right,top,bottom 画幅比例，--to-scene 必须位于当前项目内。',
  examples: [
    'blender_render({"blend":"./shot.blend","out":"./frames","engine":"CYCLES","preset":"preview","res":"1920x1080","fps":30,"frames":"1-90","safe_area":"0,0.28,0.05,0.18","to_scene":"scenes/blender-shot"})',
  ],
  scopes: ['cli'],
  params: {
    blend: { type: 'string', description: '输入 .blend 文件', required: true },
    out: { type: 'string', description: 'PNG 帧与渲染清单输出目录', required: true },
    engine: {
      type: 'string',
      description: 'Blender 渲染引擎',
      enum: ['CYCLES', 'BLENDER_EEVEE', 'BLENDER_WORKBENCH'],
      default: 'CYCLES',
    },
    preset: { type: 'string', description: '采样质量预设', enum: ['preview', 'final', 'product'], default: 'final' },
    res: { type: 'string', description: '精确画布 WxH（偶数尺寸）', default: '1920x1080' },
    fps: { type: 'integer', description: '帧率（1..240）', default: 30 },
    frames: { type: 'string', description: '帧范围，例如 1-90；编码要求连续帧', default: '1' },
    samples: { type: 'integer', description: '覆盖预设采样数；0 使用预设', default: 0 },
    transparent: { type: 'boolean', description: '输出 RGBA PNG 并编码 alpha WebM', default: false },
    safe_area: { type: 'string', description: '非对称安全区 left,right,top,bottom 比例' },
    to_scene: { type: 'string', description: '在项目内生成完整 HyperFrames 镜头目录' },
  },
  run: async (p, { out, signal }) => {
    const { width, height } = blender.parseResolution(str(p.res));
    try {
      const result = await blender.renderBlenderToScene({
        env: environment(),
        projectDir: process.cwd(),
        blend: str(p.blend),
        out: str(p.out),
        engine: str(p.engine) as blender.BlenderEngine,
        preset: str(p.preset) as blender.BlenderRenderPreset,
        width,
        height,
        fps: num(p.fps),
        frames: str(p.frames),
        samples: num(p.samples) || undefined,
        transparent: bool(p.transparent),
        safeArea: str(p.safe_area) || undefined,
        toScene: str(p.to_scene) || undefined,
        signal,
      });
      out.write(`视频：${result.videoPath}\n渲染清单：${result.manifestPath}\n`);
      if (result.scene) out.write(`HyperFrames 镜头：${result.scene.indexPath}\n`);
      return { data: result };
    } catch (err) {
      rethrowProcess(err);
    }
  },
});
