/**
 * 镜头直出操作：scene_encode（直接编码镜头现有 HTML 合成，不调用 AI 模型）。
 * 同时导出运动模糊参数构造与校验辅助函数，供 scene_run / scene_run_all 复用。
 */
import os from 'node:os';
import * as config from '@onset/engine/config';
import * as envutil from '@onset/engine/envutil';
import * as motionblur from '@onset/engine/motionblur';
import * as scene from '@onset/engine/scene';
import * as schedule from '@onset/engine/schedule';
import { currentEnvironment, validateTolerance } from './cli';
import { bool, num, str } from './ops/common';
import { defineOp, ParamError, type ParamSpec } from './ops/op';

/** 构造运动模糊 CLI/工具参数定义；core op 传 cliOnly=true 以保持顶层紧凑 MCP Schema 零增量。 */
export function motionBlurParams(cliOnly = false): Record<string, ParamSpec> {
  return {
    motion_blur: {
      type: 'string',
      description: '物理快门线性光运动模糊模式（off | auto | 4x | 8x，默认 off；auto 按帧间亮度 MAD 自适应超采样）',
      default: 'off',
      enum: [...motionblur.MotionBlurModes],
      ...(cliOnly ? { cliOnly: true } : {}),
    },
    shutter_angle: {
      type: 'number',
      description: '物理快门角度（度，(0, 360]，默认 180° 对应 0.5/fps 居中曝光窗口）',
      default: motionblur.DefaultShutterAngle,
      ...(cliOnly ? { cliOnly: true } : {}),
    },
  };
}

/** 解析并校验 scene_* 操作的运动模糊参数；mode=off 时返回 undefined（走原默认路径）。 */
export function parseSceneMotionBlur(p: Record<string, unknown>): motionblur.MotionBlurConfig | undefined {
  try {
    const mode = motionblur.parseMotionBlurMode(str(p.motion_blur) || 'off');
    const rawAngle = p.shutter_angle === undefined ? motionblur.DefaultShutterAngle : num(p.shutter_angle);
    const shutterAngle = motionblur.validateShutterAngle(rawAngle);
    return mode === 'off' ? undefined : { mode, shutterAngle };
  } catch (err) {
    throw new ParamError((err as Error).message);
  }
}

function parseCaptureModeParam(raw: string): scene.CaptureMode {
  try {
    return scene.parseCaptureMode(raw);
  } catch (err) {
    throw new ParamError((err as Error).message);
  }
}

function parseKeyframesParam(raw: string): number[] | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parts = trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) throw new ParamError('keyframes 不能为空');
  return parts.map((tok) => {
    const val = Number(tok);
    if (!Number.isFinite(val) || val < 0) {
      throw new ParamError(`keyframes 包含无效时间戳：${tok}（需要非负有限秒数）`);
    }
    return val;
  });
}

/** 共用半分辨率 ultrafast 预览执行器（scene_encode --preview 与 scene_run --preview 共用）。 */
export async function runScenePreviewData(
  s: scene.Scene,
  cfg: config.Config,
  unsafe: boolean,
  out: scene.Writer,
  signal?: AbortSignal,
  previewOpts?: scene.EncodeScenePreviewOptions,
): Promise<Record<string, unknown>> {
  const budget = schedule.renderBudget(os.availableParallelism(), schedule.systemMemory(), os.freemem(), 1, 1);
  const res = await scene.encodeScenePreview(
    scene.withRenderWorkers(s, budget.workers),
    cfg,
    envutil.isUnsafe(unsafe),
    currentEnvironment(),
    out,
    signal,
    false,
    previewOpts,
  );
  return {
    scene: s.id,
    output: res.output,
    preview: true,
    width_px: res.widthPx,
    height_px: res.heightPx,
    fps: res.fps,
    frames: res.frames,
    preset: res.preset,
    method: res.method,
    ...(res.sheet ? { sheet: res.sheet } : {}),
  };
}

defineOp({
  name: 'scene_encode',
  cli: ['scene', 'encode'],
  summary: '直接从镜头现有的 HTML 合成重新出片（不调用模型）',
  description: `用固定版本的 HyperFrames CLI 把镜头目录里已有的 index.html 直接编码成 MP4，不启动 AI 渲染器、不消耗模型 token。

完成后按镜头契约校验画幅、帧率、帧数、无音轨与确定性，并刷新 .onset-render.json 里的产物摘要。
传入 preview=true 时改走半分辨率 ultrafast 预览路径（.onset/preview/<产物>.preview.mp4），不覆盖正式高清产物与缓存。
传入 motion_blur="auto"|"4x"|"8x" 时改走确定性 CDP + IEC 61966-2-1 线性光物理快门超采样路径（默认 180° 快门；auto 仅对高速运动帧超采样，静止/慢速帧保持 1 采样）。`,
  examples: [
    'scene_encode({"scene": "scenes/scene-001"})',
    'scene_encode({"scene": "scenes/scene-001", "preview": true})',
    'scene_encode({"scene": "scenes/scene-001", "motion_blur": "auto", "shutter_angle": 180})',
  ],
  params: {
    scene: { type: 'string', description: '镜头目录', required: true, positional: 0 },
    duration_tolerance: {
      type: 'number',
      description: '产物时长与 duration_seconds 的允许偏差（秒），有限非负数',
      default: 0.15,
    },
    preview: {
      type: 'boolean',
      description:
        '半分辨率 ultrafast 快速预览模式（输出到 .onset/preview/<产物>.preview.mp4，不覆盖正式高清产物与缓存）',
      default: false,
    },
    ...motionBlurParams(false),
    capture: {
      type: 'string',
      description: '帧捕获模式：auto（WebGL 适用时优先直读）| webgl | cdp',
      default: 'auto',
      enum: [...scene.CaptureModes],
      cliOnly: true,
    },
    keyframes: {
      type: 'string',
      description: '逗号分隔的预览关键帧时间戳（秒，如 0,1.5,3），直接生成联系表而不编码 MP4',
      default: '',
      cliOnly: true,
    },
    sheet: {
      type: 'string',
      description: '关键帧联系表输出路径（.jpg/.png，需配合 keyframes 使用）',
      default: '',
      cliOnly: true,
    },
  },
  run: async (p, { out, signal, unsafe }) => {
    const tolerance = num(p.duration_tolerance);
    validateTolerance(tolerance);
    const preview = bool(p.preview);
    const motionBlur = parseSceneMotionBlur(p);
    const captureMode = parseCaptureModeParam(str(p.capture) || 'auto');
    const keyframes = parseKeyframesParam(str(p.keyframes));
    const sheet = str(p.sheet).trim();
    if (sheet && !keyframes) {
      throw new ParamError('sheet 参数需配合 keyframes 一起使用');
    }
    if ((preview || keyframes) && motionBlur) {
      throw new ParamError(
        '快速预览模式（preview=true / keyframes）固定使用 1 采样（motion_blur=off），不能同时开启运动模糊',
      );
    }
    const cfg = config.load('.', null);
    let s = scene.load(str(p.scene));
    if (preview || keyframes) {
      return {
        data: await runScenePreviewData(s, cfg, unsafe, out, signal, {
          captureMode,
          keyframes,
          ...(sheet ? { sheet } : {}),
        }),
      };
    }
    const budget = schedule.renderBudget(os.availableParallelism(), schedule.systemMemory(), os.freemem(), 1, 1);
    s = scene.withRenderWorkers(s, budget.workers);
    const res = await scene.encodeScene(
      s,
      cfg,
      envutil.isUnsafe(unsafe),
      currentEnvironment(),
      out,
      tolerance,
      signal,
      {
        motionBlur,
        captureMode,
      },
    );
    const mbStats = res && 'motionBlur' in res ? res.motionBlur : undefined;
    return {
      data: {
        scene: s.id,
        output: scene.outputPath(s),
        preview: false,
        ...(mbStats ? { motion_blur: mbStats } : {}),
      },
    };
  },
});
