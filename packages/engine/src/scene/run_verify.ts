import fs from 'node:fs';
import path from 'node:path';
import * as determinism from '../determinism';
import { atomicWrite } from '../fsutil';
import { formatFixed, goRound } from '../gofmt';
import * as mediaprobe from '../mediaprobe';
import { formatQAIssue, probeScene, type QAProbeReport } from '../sceneqa';
import {
  extractStageExitState,
  resolveSceneStageSha256,
  type StageExitState,
  StageMountDir,
  stageExitStatePath,
  stageExportRel,
} from '../stage';
import { AgyMcpFile, agyMcpJSON, McodeMcpFile, type McpServer, mcodeMcpJSON } from '../tools';
import { blockValue } from './block';
import { CheckOutputFrames, CheckOutputOther, classifyOutputProblem, DeterminismCheckPrefix } from './checks';
import { verifyComponentReferences } from './component-plan';
import type { RepairContext } from './repair';
import {
  contained,
  DesignFile,
  evalSymlinks,
  findProjectRoot,
  outputPath,
  relPath,
  type Scene,
  sceneCanvas,
} from './scene';
import { VerificationError } from './verification';

/** 写给用户看的输出（Go 的 io.Writer）。 */
export interface Writer {
  write(chunk: string): unknown;
}

const complexVisualRe =
  /\b(?:three\.?js|webgl|canvas|lottie|3d|shader|particle|character|rig)\b|多角色|粒子|三维|算法艺术|生成式/i;

/** 判断单镜头是否属于低复杂度镜头（短标题/文字卡等），便于在用户配了 simple_effort 时自动降档省 token。 */
export function isSimpleScene(s: Scene): boolean {
  if (s.duration_seconds > 6 || s.text.length > 60) return false;
  if (s.components.length > 0 || s.plugin_skills.length > 0) return false;
  if (
    blockValue(s, 'cast') !== null ||
    blockValue(s, 'song') !== null ||
    blockValue(s, 'beat') !== null ||
    blockValue(s, 'stage') !== null
  )
    return false;
  try {
    const promptPath = contained(s.directory, 'prompt.md', 'prompt.md');
    if (fs.existsSync(promptPath)) {
      const body = fs.readFileSync(promptPath, 'utf8');
      if (body.length > 450 || complexVisualRe.test(body)) return false;
    }
  } catch {
    return false;
  }
  return true;
}

export function renderStage(s: Scene, repair?: RepairContext): 'full' | 'repair' | 'simple' {
  if (repair || s.seam) return 'repair';
  return isSimpleScene(s) ? 'simple' : 'full';
}

/** 只写设计稿那一次的日志：design-<镜头>.<后缀>，不盖掉渲染的日志。 */
export function designLog(s: Pick<Scene, 'directory' | 'id'>, suffix: string): string {
  return path.join(s.directory, `design-${s.id}.${suffix}`);
}

/** 设计稿那一次的校验：design.md 写出来了、不是空的。 */
export function verifyDesign(s: Scene): void {
  let text = '';
  try {
    text = fs.readFileSync(path.join(s.directory, DesignFile), 'utf8');
  } catch {
    throw new Error(`设计稿没写出来：镜头目录里没有 ${DesignFile}`);
  }
  if (text.trim() === '') throw new Error(`设计稿是空的：${DesignFile}`);
}

/**
 * 校验镜头产物是否符合执行契约。
 *
 * 检查画幅、帧率、时长和「必须静音无音轨」四项，缺一项都会让错误在成片阶段才暴露。
 * 另外静态扫描合成源码的确定性（determinism）：读时钟、未播种随机数、
 * requestAnimationFrame 这类写法渲染照样成功，要到重渲染对不上时才暴露。
 *
 *   - 画幅：就近的 frame.md 声明了画布，渲染成别的尺寸无法靠后期规范化补救——
 *     把 720p 拉伸到 1080 是画质损失而不是格式统一。
 *   - 静音：镜头产物按契约就该无音轨，混音在后面的阶段统一做。
 *
 * 刻意不查编码和像素格式：PROMPT 第八阶段明确允许镜头产物规格不一致，
 * 由拼接前的规范化副本统一，在这里拦下会和那条既定流程打架。
 */
/** verifyOutput 的可选扩展项（向后兼容老调用方）。 */
export interface VerifyOutputOptions {
  /**
   * 是否对成品 MP4 第 0 帧执行空白帧兜底检查（遵循 mediaprobe flatStdDev < 2.0 极保守口径）。
   * 缺省时仅对存在 HTML 合成入口且非修接缝的真实 MP4 产物启用，避免误伤无 HTML 的纯视频测试桩。
   */
  checkFrameZeroBlank?: boolean;
  /** 若调用方已执行游戏引擎级 QA 探针，可传入报告把阻断级问题并入 VerificationError。 */
  qaReport?: QAProbeReport | null;
}

export function verifyOutput(
  s: Scene,
  baseEnv: Record<string, string>,
  tolerance: number,
  checkComponents = false,
  options: VerifyOutputOptions = {},
): void {
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('tolerance 必须是有限且非负的数字');
  const file = outputPath(s);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new Error(`渲染结束但产物不存在：${s.output}`);
  }
  if (!stat.isFile() || stat.size === 0) throw new Error(`渲染产物不是非空普通文件：${s.output}`);
  let root = '';
  try {
    root = evalSymlinks(s.directory);
  } catch {
    // Go 忽略这里的错误，下面的 Rel 会把它判成越界。
  }
  const resolved = evalSymlinks(file);
  const rel = root === '' ? '..' : relPath(root, resolved);
  if (rel === '..' || rel.startsWith('..' + path.sep)) throw new Error(`产物不得链接到镜头目录外：${s.output}`);
  const canvas = sceneCanvas(s);
  const toolchain = mediaprobe.newToolchain(baseEnv);
  const media = toolchain.probe(file);
  const spec: mediaprobe.Spec = {
    widthPx: canvas.widthPx,
    heightPx: canvas.heightPx,
    fps: canvas.fps,
    durationSeconds: s.duration_seconds,
    tolerance,
    audio: mediaprobe.AudioAbsent,
  };
  const problems = mediaprobe.checkSpec(spec, media);
  const checks = problems.map(classifyOutputProblem);
  // 帧数逐帧解码实测，不靠时长容差兜：默认 0.15 秒的容差在 30fps 下能放过
  // 差 4 帧的产物，要等拼接后整片复查才暴露，那时整批镜头都已渲染完。
  // verifyFrameAlignment 已保证时长是整数帧，这里的期望值没有取整歧义。
  // 没有视频流时 checkSpec 已经报过，不再重复解码。
  if (media.video !== null) {
    const expected = goRound(s.duration_seconds * canvas.fps);
    let counted: number | null = null;
    try {
      counted = toolchain.countFrames(file);
    } catch (e) {
      problems.push((e as Error).message);
      checks.push(CheckOutputFrames);
    }
    if (counted !== null && counted !== expected) {
      problems.push(
        `总帧数不符：期望 ${expected} 帧（${formatFixed(s.duration_seconds, 6)} 秒 × ${canvas.fps}fps），逐帧解码实测 ${counted} 帧`,
      );
      checks.push(CheckOutputFrames);
    }
  }
  // 源码扫描与规格检查一起报：两类问题常同时出现，分两轮发现就要多烧一次渲染。
  const scan = determinism.scan(s.directory);
  problems.push(...determinism.problems(scan));
  for (const finding of scan.findings) checks.push(DeterminismCheckPrefix + finding.rule);
  const engineContract = determinism.checkEngineContract(s.directory, {
    filmStyle: s.film_style,
    files: scan.files,
  });
  for (const issue of engineContract.errors) {
    problems.push(determinism.formatEngineContractIssue(issue));
    checks.push(CheckOutputOther);
  }
  const glslReport = determinism.checkSceneGlsl(s.directory, { files: scan.files });
  for (const issue of glslReport.errors) {
    problems.push(determinism.formatGlslIssue(issue));
    checks.push(CheckOutputOther);
  }
  // 第 0 帧空白帧兜底：仅在存在真实视频流与 ffmpeg 可用时执行（flatStdDev < 2.0，绝不误杀暗底封面）。
  const shouldCheckBlank = options.checkFrameZeroBlank ?? (scan.entries.length > 0 && !s.seam);
  if (shouldCheckBlank && media.video !== null && stat.size >= 128) {
    let hasFfmpeg = false;
    try {
      toolchain.ffmpegPath();
      hasFfmpeg = true;
    } catch {
      // 环境仅装了 ffprobe（如单测假工具）时不阻断规格校验。
    }
    if (hasFfmpeg) {
      try {
        const stats = toolchain.frameStats(file, 0);
        if (mediaprobe.isBlank(stats)) {
          problems.push(
            `第 0 帧为空白/纯色帧（灰度均值 ${formatFixed(stats.mean, 1)}、标准差 ${formatFixed(stats.stddev, 2)} < 2.0）`,
          );
          checks.push('qa.blank_frame');
        }
      } catch {
        // 非法或模拟测试文件跳过像素解码，由前面规格检查兜底。
      }
    }
  }
  if (options.qaReport && !options.qaReport.ok) {
    for (const issue of options.qaReport.errors) {
      problems.push(formatQAIssue(issue));
      checks.push(issue.code);
    }
  }
  if (problems.length > 0) throw new VerificationError(s.output, problems, checks);
  if (checkComponents) verifyComponentReferences(s, scan.files);
  verifyStageReferences(s, scan.files, checkComponents);
}

/** 校验共享舞台镜头是否实际从 stage/（或主镜 export/stage-<id>/）导入舞台入口。 */
export function verifyStageReferences(s: Scene, files: readonly string[], checkMasterExport = false): void {
  const cfg = s.stage;
  if (!cfg) return;
  const prefix =
    cfg.role === 'shot' ? `${StageMountDir}/` : checkMasterExport ? `${stageExportRel(cfg.stage_id)}/` : '';
  if (prefix && !files.some((f) => f.startsWith(prefix))) {
    const msg =
      cfg.role === 'shot'
        ? `多机位镜头必须从 ${prefix} 实际导入共享舞台入口，不得另建场景`
        : `主舞台镜头必须从 ${prefix} 实际导入其导出的共享舞台入口`;
    throw new VerificationError(s.output, [msg], ['stage.reference']);
  }
}

/** 渲染验收后对带 stage 块的镜头自动抽取末帧确定性状态快照 state-exit.json 供下游机位承接。 */
export async function finalizeStageHandoff(
  s: Scene,
  baseEnv: Record<string, string>,
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<StageExitState | null> {
  const cfg = s.stage;
  if (!cfg || s.seam) return null;
  const canvas = sceneCanvas(s);
  const lastFrame = Math.max(0, goRound(s.duration_seconds * canvas.fps) - 1);
  const stageSha256 = resolveSceneStageSha256(findProjectRoot(s.directory), s.directory, cfg);
  try {
    return await extractStageExitState({
      sceneDir: s.directory,
      frame: lastFrame,
      fps: canvas.fps,
      widthPx: canvas.widthPx,
      heightPx: canvas.heightPx,
      stageId: cfg.stage_id,
      stageSha256,
      sceneId: s.id,
      outputPath: stageExitStatePath(s.directory),
      env: baseEnv,
      signal: opts.signal,
      timeoutMs: opts.timeoutMs,
    });
  } catch (err) {
    throw new VerificationError(
      s.output,
      [`共享舞台末帧状态抽取失败：${(err as Error).message}`],
      ['stage.state_export'],
    );
  }
}

/**
 * 异步兜底核验：经原生 CDP 探针检查第 0 帧（或指定帧）的黑帧、未捕获异常与几何/视锥硬伤，
 * 发现阻断项统一抛 VerificationError（交由 schedule.fatal 终止无效重试）。
 */
export async function verifyOutputQA(
  s: Scene,
  baseEnv: Record<string, string>,
  opts: { frames?: number[]; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<QAProbeReport> {
  const canvas = sceneCanvas(s);
  const report = await probeScene({
    sceneDir: s.directory,
    frames: opts.frames ?? [0],
    fps: canvas.fps,
    widthPx: canvas.widthPx,
    heightPx: canvas.heightPx,
    durationSeconds: s.duration_seconds,
    env: baseEnv,
    signal: opts.signal,
    timeoutMs: opts.timeoutMs,
  });
  if (!report.ok) {
    const problems = report.errors.map(formatQAIssue);
    const checks = report.errors.map((issue) => issue.code);
    throw new VerificationError(s.output, problems, checks);
  }
  return report;
}

function isOursMcpConfig(text: string, serverName: string): boolean {
  try {
    const servers = JSON.parse(text).mcpServers as Record<string, { args?: unknown }>;
    const names = Object.keys(servers ?? {});
    return (
      names.length === 1 &&
      names[0] === serverName &&
      Array.isArray(servers[serverName]!.args) &&
      (servers[serverName]!.args as unknown[]).includes('tools-mcp')
    );
  } catch {
    return false;
  }
}

/**
 * mcode exec 只从工作目录的 .mcp.json 读 MCP（tools.mcodeMcpJSON），渲染期间在镜头目录里放一份 onset 工具服务的配置，
 * 渲染完删掉。上次没删干净的（只有 onset 一个服务、跑的是 tools-mcp）直接换掉；镜头目录里原本就有别的 .mcp.json 时
 * 不覆盖，照实报错——盖掉的话那份配置就丢了。
 */
export function stageMcodeMcp(sceneDir: string, server: McpServer): () => void {
  const file = path.join(sceneDir, McodeMcpFile);
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(`${McodeMcpFile} 不能是符号链接：${file}`);
  let existing: string | null = null;
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (existing !== null && !isOursMcpConfig(existing, server.name))
    throw new Error(
      `镜头目录里已有 ${McodeMcpFile}，MiniMax Code 渲染要在这里放 onset 工具服务的配置；请先挪走它：${file}`,
    );
  const content = mcodeMcpJSON(server);
  atomicWrite(file, content, 0o600);
  return () => {
    try {
      if (fs.readFileSync(file, 'utf8') === content) fs.rmSync(file, { force: true });
    } catch {
      // 已经不在了。
    }
  };
}

/**
 * Antigravity CLI（agy）headless 模式从工作区 `.agents/mcp_config.json` 读 MCP（tools.agyMcpJSON），
 * 渲染期间在镜头目录里放一份 onset 工具服务的配置，渲染完删掉；别人的配置不覆盖，报错退出。
 */
export function stageAgyMcp(sceneDir: string, server: McpServer): () => void {
  const file = path.join(sceneDir, AgyMcpFile);
  const dir = path.dirname(file);
  if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(`${path.dirname(AgyMcpFile)} 不能是符号链接：${dir}`);
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(`${AgyMcpFile} 不能是符号链接：${file}`);
  let existing: string | null = null;
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (existing !== null && !isOursMcpConfig(existing, server.name))
    throw new Error(
      `镜头目录里已有 ${AgyMcpFile}，Antigravity 渲染要在这里放 onset 工具服务的配置；请先挪走它：${file}`,
    );
  const createdDir = !fs.existsSync(dir);
  const content = agyMcpJSON(server);
  atomicWrite(file, content, 0o600);
  return () => {
    try {
      if (fs.readFileSync(file, 'utf8') === content) fs.rmSync(file, { force: true });
      if (createdDir) fs.rmdirSync(dir);
    } catch {
      // 已经不在了或目录非空。
    }
  };
}
