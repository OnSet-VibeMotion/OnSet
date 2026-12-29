/**
 * Wave 22C CLI-only Blender production commands:
 * - `onset blender assemble`: multi-shot assembly reusing concat / audio mix / brand-bumper + ASS cinema subtitles.
 * - `onset blender image-to-3d`: pluggable HTTP / shell-free CLI Image-to-3D `.glb` bridge with `blender lib` ingest.
 * Compact MCP Core delta remains exactly +0 B (`scopes: ['cli']`).
 */
import * as blender from '@onset/engine/blender';
import { currentEnvironment } from './cli';
import { ExitError } from './cobra';
import { bool, num, str, strs } from './ops/common';
import { defineOp, isParamProvided } from './ops/op';

let imageTo3dFetchOverride: typeof fetch | undefined;
let imageTo3dExecOverride: blender.ExecFileFn | undefined;
let imageTo3dRunnerOverride: blender.BlenderRunnerFn | undefined;

/** Deterministic offline test hooks for CLI unit tests. */
export function setImageTo3dHooksForTesting(hooks?: {
  fetchFn?: typeof fetch;
  execFileFn?: blender.ExecFileFn;
  runnerFn?: blender.BlenderRunnerFn;
}): void {
  imageTo3dFetchOverride = hooks?.fetchFn;
  imageTo3dExecOverride = hooks?.execFileFn;
  imageTo3dRunnerOverride = hooks?.runnerFn;
}

defineOp({
  name: 'blender_assemble',
  cli: ['blender', 'assemble'],
  summary: '多镜头 Blender 装配并可选混音、烧录 cues.json 电影级 ASS 字幕与拼接品牌片头片尾',
  description:
    '按字典序扫描已渲染镜头目录（.mp4 或含 scene.json/render-manifest.json/blender.mp4 的子目录），或读取有序 manifest JSON。直接复用 OnSet concat（拒绝分辨率/帧率不符，零重定时）、mediaprobe.mixProgram 与 brandbumper.stitchVideoWithBumpers；启用 --subtitles <cues.json|srt> 时自动按 16:9 / 9:16 / 3:4 安全区与 CJK/Latin 混排换行生成 ASS 字幕并烧录（--no-subtitles 可覆盖清单关闭字幕）。--dry-run 仅离线校验并输出执行计划。',
  examples: [
    'blender_assemble({"input":"./shots-manifest.json","out":"./film.mp4","subtitles":"./cues.json","dry_run":true})',
    'blender_assemble({"input":"./rendered-shots","out":"./film.mp4","res":"1080x1920","fps":30,"subtitles":"./cues.json","brand_intro":true,"brand_outro":true})',
  ],
  scopes: ['cli'],
  params: {
    input: { type: 'string', description: '已渲染镜头目录或装配清单 JSON', required: true, positional: 0 },
    out: { type: 'string', description: '输出成片 .mp4 路径', required: true },
    res: { type: 'string', description: '可选目标画布 WxH（例如 1920x1080 或 1080x1920）' },
    fps: { type: 'integer', description: '可选目标帧率（1..240）' },
    subtitles: { type: 'string', description: '可选 cues.json 或 .srt 字幕文件路径' },
    no_subtitles: { type: 'boolean', description: '显式跳过字幕生成与烧录（覆盖清单中的 subtitles）', default: false },
    ass_out: { type: 'string', description: '可选 ASS 字幕输出路径（缺省为 <out>.ass）' },
    safe_area: { type: 'string', description: '可选安全区覆盖 left,right,top,bottom 比例' },
    font_name: { type: 'string', description: '可选 ASS 字幕字体名（默认 Noto Sans CJK SC）' },
    font_size: { type: 'integer', description: '可选 ASS 字号（覆盖按画幅自动推导值）' },
    max_chars: { type: 'integer', description: '可选单行最大宽度单位（CJK 计 1，Latin 计 0.55）' },
    voice: { type: 'string', description: '可选人声音轨路径（经 mediaprobe.mixProgram 混音）' },
    music: { type: 'string', description: '可选整首主音乐路径（与 --voice 互斥）' },
    brand_intro: { type: 'boolean', description: '片头无损拼接 OnSet 品牌标识', default: false },
    brand_outro: { type: 'boolean', description: '片尾无损拼接 OnSet 品牌标识', default: false },
    dry_run: { type: 'boolean', description: '仅离线校验输入与字幕布局并输出计划，不调 FFmpeg', default: false },
  },
  run: async (p, { out, signal }) => {
    const dims = str(p.res) ? blender.parseResolution(str(p.res)) : undefined;
    const fps = isParamProvided(p, 'fps') ? num(p.fps) : undefined;
    const fontSize = isParamProvided(p, 'font_size') ? num(p.font_size) : undefined;
    const maxCharsPerLine = isParamProvided(p, 'max_chars') ? num(p.max_chars) : undefined;
    if (fps !== undefined && (!Number.isInteger(fps) || fps < 1 || fps > 240)) {
      throw new ExitError(1, '--fps 必须是 1..240 的整数');
    }
    if (fontSize !== undefined && (!Number.isInteger(fontSize) || fontSize < 8 || fontSize > 300)) {
      throw new ExitError(1, '--font-size 必须是 8..300 的整数');
    }
    if (maxCharsPerLine !== undefined && (!Number.isInteger(maxCharsPerLine) || maxCharsPerLine < 4)) {
      throw new ExitError(1, '--max-chars 必须是至少为 4 的整数');
    }
    const result = await blender.assembleBlenderShots({
      input: str(p.input),
      out: str(p.out),
      ...(dims ? { width: dims.width, height: dims.height } : {}),
      ...(fps !== undefined ? { fps } : {}),
      subtitles: str(p.subtitles) || undefined,
      noSubtitles: bool(p.no_subtitles),
      assOut: str(p.ass_out) || undefined,
      safeArea: str(p.safe_area) || undefined,
      fontName: str(p.font_name) || undefined,
      ...(fontSize !== undefined ? { fontSize } : {}),
      ...(maxCharsPerLine !== undefined ? { maxCharsPerLine } : {}),
      voice: str(p.voice) || undefined,
      primaryMusic: str(p.music) || undefined,
      brandIntro: bool(p.brand_intro),
      brandOutro: bool(p.brand_outro),
      dryRun: bool(p.dry_run),
      env: currentEnvironment(),
      signal,
    });
    if (result.dry_run) {
      out.write(
        `装配计划校验通过（dry-run）：${result.plan.shots.length} 镜，阶段=${result.plan.stages.join(' -> ')}，字幕=${result.plan.cue_count} 条\n`,
      );
      return { data: result };
    }
    out.write(`装配完成：${result.out}\n阶段：${result.stages.join(' -> ')}\n清单：${result.manifest_path}\n`);
    if (result.ass_path) out.write(`ASS 字幕：${result.ass_path}（${result.cue_count} 条）\n`);
    return { data: result };
  },
});

defineOp({
  name: 'blender_image_to_glb',
  cli: ['blender', 'image-to-3d'],
  summary: '通过可插拔 HTTP 服务或无壳本地 CLI 将图片生成并校验为 .glb，自动入库 blender lib',
  description:
    '零 GPL 依赖的可插拔 Image-to-3D 桥接：支持 --endpoint / ONSET_IMAGE3D_URL（multipart 或 JSON POST，兼容直接返回二进制 .glb 或 JSON glb_base64/glb_url）与 --cmd / ONSET_IMAGE3D_CMD（如本地 Hunyuan3D-2mini 封装脚本，先拆分 argv 再替换 {input}/{output}，绝不经过 shell）。生成后严格校验 glTF v2 魔数与长度，可选 --normalize 经无头 Blender 归一化尺度与朝向，并默认自动入库到内容寻址本地资产库（blender lib）。未配置后端时返回结构化部署指南（ok: false）。',
  examples: [
    'blender_image_to_glb({"image":"./chair.png","out":"./assets/chair.glb","endpoint":"http://127.0.0.1:8080/v1/image-to-3d","normalize":true})',
    'blender_image_to_glb({"image":"./vase.png","cmd":"python3 ./hunyuan3d_wrap.py --in {input} --out {output}","save_to_lib":true,"category":"props"})',
  ],
  scopes: ['cli'],
  params: {
    image: { type: 'string', description: '输入参考图片（.png/.jpg/.jpeg/.webp）', required: true, positional: 0 },
    out: { type: 'string', description: '可选输出 .glb 文件路径（缺省与图片同名）' },
    endpoint: { type: 'string', description: '可选 HTTP Image-to-3D 端点 URL（覆盖 ONSET_IMAGE3D_URL）' },
    cmd: { type: 'string', description: '可选本地 CLI 模板，含 {input} 与 {output}（覆盖 ONSET_IMAGE3D_CMD）' },
    request_format: {
      type: 'string',
      description: 'HTTP POST 请求体格式',
      enum: ['multipart', 'json'],
      default: 'multipart',
    },
    normalize: { type: 'boolean', description: '可选调用无头 Blender 对齐中心/地面与目标尺寸', default: false },
    target_size: { type: 'number', description: '归一化目标最大边长（米，默认 1.0）', default: 1.0 },
    save_to_lib: { type: 'boolean', description: '校验后自动入库到 blender lib 本地资产库', default: true },
    lib_dir: { type: 'string', description: '本地资产库工作目录', default: '.' },
    name: { type: 'string', description: '可选入库资产显示名（缺省取 .glb 文件名）' },
    category: { type: 'string', description: '入库资产分类', default: 'image-to-3d' },
    license: { type: 'string', description: '可选资产许可证标识' },
    tag: { type: 'strings', description: '可重复传入的资产检索标签' },
    timeout: { type: 'integer', description: '最长执行秒数（1..3600）', default: 180 },
  },
  run: async (p, { out, signal }) => {
    const timeoutS = num(p.timeout);
    if (!Number.isInteger(timeoutS) || timeoutS < 1 || timeoutS > 3600) {
      throw new ExitError(1, '--timeout 必须是 1..3600 秒的整数');
    }
    const result = await blender.runImageTo3d({
      image: str(p.image),
      out: str(p.out) || undefined,
      endpoint: str(p.endpoint) || undefined,
      cmd: str(p.cmd) || undefined,
      requestFormat: str(p.request_format) as blender.Image3dRequestFormat,
      normalize: bool(p.normalize),
      targetSizeMeters: num(p.target_size),
      saveToLib: bool(p.save_to_lib),
      libDir: str(p.lib_dir) || '.',
      name: str(p.name) || undefined,
      category: str(p.category) || 'image-to-3d',
      license: str(p.license) || undefined,
      tags: strs(p.tag),
      timeoutMs: timeoutS * 1000,
      env: currentEnvironment(),
      projectDir: process.cwd(),
      signal,
      fetchFn: imageTo3dFetchOverride,
      execFileFn: imageTo3dExecOverride,
      runnerFn: imageTo3dRunnerOverride,
    });
    if (!result.ok) {
      out.write(`${result.error}\n${result.setup_guide.summary}\n`);
      for (const opt of result.setup_guide.options) {
        out.write(`  - ${opt.env} / ${opt.flag}\n    示例：${opt.example}\n`);
      }
      out.write(`提示：${result.setup_guide.hunyuan3d_hint}\n`);
      return { data: result };
    }
    out.write(`GLB：${result.glb_path}（${result.bytes} 字节，glTF v${result.glb_validation.version}）\n`);
    out.write(`后端：${result.backend}；归一化：${result.normalized ? '是' : '否'}\n`);
    if (result.normalize_warning) out.write(`归一化跳过：${result.normalize_warning}\n`);
    if (result.library_entry) out.write(`已入库：${result.library_entry.id}\n`);
    return { data: result };
  },
});
