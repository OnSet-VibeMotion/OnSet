/**
 * 单图语义分层（agy Nano Banana 3）与 2.5D 视差渲染命令组（`onset layer prepare|generate|align|render`）。
 *
 * 不加入 CompactCoreOps（经 `tool_search` 发现、`tool_call` 执行），保持 compact MCP 核心表预算精确 +0 B。
 */
import * as config from '@onset/engine/config';
import * as envutil from '@onset/engine/envutil';
import { formatFixed } from '@onset/engine/gofmt';
import * as layered25d from '@onset/engine/layered25d';
import { currentEnvironment } from './cli';
import { defineGroup } from './ops/cli';
import { bool, num, str } from './ops/common';
import { defineOp, isParamProvided, ParamError } from './ops/op';

const prepareRatioChoices = ['auto', ...layered25d.SUPPORTED_RATIOS];
const renderModeChoices = ['loop', 'oneshot'];

defineGroup({
  path: ['layer'],
  summary: '单图语义分层（agy Nano Banana 3）与 2.5D 视差场景渲染管线',
  description: `100% 离线/原生 Node + Headless Chromium + FFmpeg 的单图语义分层与 2.5D 视差管线（零 Python / 零 OpenCV）：
  1. onset layer prepare <image> --out <dir>     探测源图并居中裁切到最近支持画幅，生成 source.png、meta.json 与起步 plan.json
  2. onset layer generate <dir>                  通过 agy（Nano Banana 3）并发拆分各语义图层与逆深度图（支持 --only 与 --dry-run）
  3. onset layer align <dir>                     归一化尺寸、清理透明杂点、产出 3 份视觉 QA 产物与 scene-25d.json
  4. onset layer render <dir>                    构建离线 scene.html 并渲染 2.5D 视差 MP4（支持 loop / oneshot 与 --preview）`,
});

function parseOnlyList(raw: string, provided: boolean): string[] | undefined {
  if (!provided) return undefined;
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new ParamError('--only 不能为空，请提供至少一个逗号分隔的图层名');
  }
  return parts;
}

defineOp({
  name: 'layer_prepare',
  cli: ['layer', 'prepare'],
  summary: '预处理单张源图：匹配最近支持比例、居中裁切并初始化 meta.json 与 plan.json',
  description: `使用 ffprobe 探测输入图片尺寸，居中裁切到最近的 Nano Banana 3 支持比例（或显式 --ratio），
保存 <out>/source.png 与 <out>/meta.json（记录原图与裁切后尺寸及裁切占比）；若 <out>/plan.json 不存在则自动生成 3 层起步模板。`,
  examples: [
    'layer_prepare({"image": "hero.png", "out": "work/scene-25d"})',
    'layer_prepare({"image": "poster.jpg", "out": "work/vertical", "ratio": "9:16"})',
  ],
  params: {
    image: { type: 'string', description: '输入源图路径（PNG / JPEG / WebP 等）', required: true, positional: 0 },
    out: { type: 'string', description: '2.5D 工作目录输出路径', required: true },
    ratio: {
      type: 'string',
      description: '目标画幅比例（auto 自动匹配最近比例，或指定 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 3:2 / 2:3）',
      default: 'auto',
      enum: prepareRatioChoices,
    },
  },
  run: async (p, { out, signal }) => {
    const image = str(p.image).trim();
    const outDir = str(p.out).trim();
    const ratioRaw = str(p.ratio).trim() || 'auto';
    if (!prepareRatioChoices.includes(ratioRaw)) {
      throw new ParamError(`不支持的画幅比例 "${ratioRaw}"（可选：${prepareRatioChoices.join(' | ')}）`);
    }
    const res = await layered25d.prepareSourceImage(image, outDir, {
      ratio: ratioRaw as layered25d.SupportedRatio | 'auto',
      env: currentEnvironment(),
      signal,
    });
    out.write(
      `源图预处理完成：${res.meta.original_width}×${res.meta.original_height} → ` +
        `${res.meta.width}×${res.meta.height}（ratio=${res.meta.ratio}，裁切 ${formatFixed(res.meta.crop_percent, 2)}%）\n`,
    );
    out.write(`源图：${res.sourcePath}\n`);
    out.write(`元数据：${res.metaPath}\n`);
    out.write(`分层计划：${res.planPath}${res.planCreated ? '（已新建起步模板）' : '（保留已有计划）'}\n`);
    return { data: res };
  },
});

defineOp({
  name: 'layer_generate',
  cli: ['layer', 'generate'],
  summary: '按 plan.json 并发生成各语义分层与逆深度图（支持 agy、--only 与 --dry-run）',
  description: `读取 <dir>/plan.json 与 source.png，使用指定生图后端（默认 agy + Nano Banana 3）按有界并发拆分各语义图层与可选灰度逆深度图。
对要求透明通道的 cutout / 带 holes 的 plate 自动校验真实 Alpha 透明像素，遇到 503 容量抖动或全不透明产物自动指数退避重试。
支持 --only 仅重跑指定图层，--dry-run 仅解析并打印完整提示词而不调用后端。`,
  examples: [
    'layer_generate({"dir": "work/scene-25d", "dry_run": true})',
    'layer_generate({"dir": "work/scene-25d", "only": "fg_subject,depth", "concurrency": 2})',
  ],
  params: {
    dir: { type: 'string', description: '已执行 prepare 的 2.5D 工作目录', required: true, positional: 0 },
    only: { type: 'string', description: '可选：逗号分隔的图层名列表（含 depth），仅选择性重跑这些目标' },
    provider: { type: 'string', description: '生图后端名称（默认 agy）', default: 'agy' },
    concurrency: { type: 'integer', description: '最大并发数（1–8，默认 4）', default: 4 },
    dry_run: { type: 'boolean', description: '仅解析并输出最终提示词与参数，不调用外部生图后端', default: false },
  },
  run: async (p, { out, signal, unsafe }) => {
    const dir = str(p.dir).trim();
    const provider = str(p.provider).trim() || 'agy';
    const concurrency = num(p.concurrency);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
      throw new ParamError('concurrency 必须是 1 到 8 之间的整数');
    }
    const dryRun = bool(p.dry_run);
    const only = parseOnlyList(str(p.only), isParamProvided(p, 'only'));
    const hostEnv = currentEnvironment();
    const cfg = config.load(dir || process.cwd(), hostEnv);
    const childEnv = config.childEnvironment(cfg, hostEnv, unsafe, [
      ...envutil.parsePassthrough(hostEnv.ONSET_PASSTHROUGH_ENV ?? ''),
      'AGY_BIN',
      'AGY_BRAIN_DIR',
    ]);
    const res = await layered25d.generateLayers(dir, {
      only,
      provider,
      concurrency,
      dryRun,
      unsafe,
      env: childEnv,
      signal,
    });
    if (dryRun) {
      out.write(`[dry-run] 共解析 ${res.jobs.length} 项分层生成任务（provider=${res.provider}）：\n`);
      for (const job of res.jobs) {
        out.write(`- ${job.name} (${job.kind}, ratio=${job.aspectRatio}, transparent=${job.transparent})\n`);
      }
    } else {
      out.write(`分层生成完成：${res.results.length} 项（provider=${res.provider}）：\n`);
      for (const item of res.results) {
        const alphaNote = item.alpha ? `，透明占比 ${formatFixed(item.alpha.transparentRatio * 100, 1)}%` : '';
        out.write(`- ${item.name} (${item.kind}) → ${item.rawPath}（尝试 ${item.attempts} 次${alphaNote}）\n`);
      }
    }
    return { data: res };
  },
});

defineOp({
  name: 'layer_align',
  cli: ['layer', 'align'],
  summary: '对齐全部原始分层、清理透明杂点、生成 3 份视觉 QA 图与 scene-25d.json',
  description: `使用纯 Node + FFmpeg 将 <dir>/layers/raw/ 下的原始图层归一化到 layers/aligned/（保留 extend 层视差外延、清理 cutout 的 alpha<16 游离杂点），
自动标定缺省前后深度值，产出 qa-composite.jpg（含重合成 MAD 误差）、qa-sheet.jpg（棋盘格底联系表）与 qa-depth.jpg（深度预览），
并写入或更新 <dir>/scene-25d.json 2.5D 运镜与图层配置。`,
  examples: ['layer_align({"dir": "work/scene-25d"})'],
  params: {
    dir: { type: 'string', description: '已生成原始分层的 2.5D 工作目录', required: true, positional: 0 },
  },
  run: async (p, { out, signal }) => {
    const dir = str(p.dir).trim();
    const res = await layered25d.alignLayers(dir, { env: currentEnvironment(), signal });
    out.write(
      `分层对齐完成：${res.layers.length} 层（${res.width}×${res.height}），重合成 MAD=${formatFixed(res.recompositionMad, 2)}\n`,
    );
    out.write(`QA 对比图：${res.qaCompositePath}\n`);
    out.write(`QA 联系表：${res.qaSheetPath}\n`);
    if (res.qaDepthPath) out.write(`QA 深度图：${res.qaDepthPath}\n`);
    out.write(`2.5D 场景配置：${res.sceneConfigPath}\n`);
    return { data: res };
  },
});

defineOp({
  name: 'layer_render',
  cli: ['layer', 'render'],
  summary: '生成离线 scene.html 并渲染 2.5D 视差 MP4（支持 loop / oneshot 与 --preview）',
  description: `根据 <dir>/scene-25d.json 构建 100% 离线自包含的 <dir>/scene.html（内嵌 showcase-fx/layered-25d.js，支持 WebGL2 深度微位移与 Canvas2D 降级），
并通过片场无头 Chromium（CDP）+ FFmpeg 确定性逐帧导出 MP4。支持 --mode loop|oneshot、--duration、--fps 与半分辨率 ultrafast --preview。`,
  examples: [
    'layer_render({"dir": "work/scene-25d", "mode": "oneshot", "duration": 2.5, "fps": 30})',
    'layer_render({"dir": "work/scene-25d", "mode": "loop", "preview": true})',
  ],
  params: {
    dir: { type: 'string', description: '已对齐并生成 scene-25d.json 的 2.5D 工作目录', required: true, positional: 0 },
    mode: { type: 'string', description: '运镜策略覆盖（loop 无缝循环 | oneshot 叙事推镜）', enum: renderModeChoices },
    duration: { type: 'number', description: '输出时长（秒，默认取 scene-25d.json 中的 2.5）' },
    fps: { type: 'integer', description: '帧率（默认取 scene-25d.json 中的 30）' },
    preview: { type: 'boolean', description: '半分辨率 ultrafast 快速预览模式', default: false },
    out: { type: 'string', description: '可选：自定义输出 MP4 路径（默认 <dir>/out/layered-25d.mp4）' },
  },
  run: async (p, { out, signal }) => {
    const dir = str(p.dir).trim();
    const modeRaw = str(p.mode).trim();
    if (modeRaw && !renderModeChoices.includes(modeRaw)) {
      throw new ParamError(`不支持的渲染模式 "${modeRaw}"（可选：loop | oneshot）`);
    }
    const durationProvided = isParamProvided(p, 'duration');
    const duration = durationProvided ? num(p.duration) : undefined;
    if (durationProvided && (!Number.isFinite(duration) || (duration ?? 0) <= 0)) {
      throw new ParamError('duration 必须是大于 0 的有限数字');
    }
    const fpsProvided = isParamProvided(p, 'fps');
    const fps = fpsProvided ? num(p.fps) : undefined;
    if (fpsProvided && (!Number.isInteger(fps) || (fps ?? 0) < 1 || (fps ?? 0) > 120)) {
      throw new ParamError('fps 必须是 1 到 120 之间的整数');
    }
    const outPath = str(p.out).trim() || undefined;
    const res = await layered25d.renderLayeredScene(dir, {
      mode: modeRaw ? (modeRaw as 'loop' | 'oneshot') : undefined,
      durationSec: duration,
      fps,
      preview: bool(p.preview),
      outPath,
      env: currentEnvironment(),
      signal,
    });
    out.write(
      `2.5D 视差视频导出完成：${res.outputPath}（${res.width}×${res.height} @ ${res.fps}fps，${res.frames} 帧，mode=${res.mode}${res.preview ? '，preview' : ''}）\n`,
    );
    out.write(`离线 HTML 场景：${res.sceneHtmlPath}\n`);
    return { data: res };
  },
});
