/**
 * 镜头直出操作：scene_encode（直接编码镜头现有 HTML 合成，不调用 AI 模型）。
 */
import os from 'node:os';
import * as config from '@onset/engine/config';
import * as envutil from '@onset/engine/envutil';
import * as scene from '@onset/engine/scene';
import * as schedule from '@onset/engine/schedule';
import { currentEnvironment, validateTolerance } from './cli';
import { bool, num, str } from './ops/common';
import { defineOp } from './ops/op';

/** 共用半分辨率 ultrafast 预览执行器（scene_encode --preview 与 scene_run --preview 共用）。 */
export async function runScenePreviewData(
  s: scene.Scene,
  cfg: config.Config,
  unsafe: boolean,
  out: scene.Writer,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const budget = schedule.renderBudget(os.availableParallelism(), schedule.systemMemory(), os.freemem(), 1, 1);
  const res = await scene.encodeScenePreview(
    scene.withRenderWorkers(s, budget.workers),
    cfg,
    envutil.isUnsafe(unsafe),
    currentEnvironment(),
    out,
    signal,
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
  };
}

defineOp({
  name: 'scene_encode',
  cli: ['scene', 'encode'],
  summary: '直接从镜头现有的 HTML 合成重新出片（不调用模型）',
  description: `用固定版本的 HyperFrames CLI 把镜头目录里已有的 index.html 直接编码成 MP4，不启动 AI 渲染器、不消耗模型 token。

完成后按镜头契约校验画幅、帧率、帧数、无音轨与确定性，并刷新 .onset-render.json 里的产物摘要。
传入 preview=true 时改走半分辨率 ultrafast 预览路径（.onset/preview/<产物>.preview.mp4），不覆盖正式高清产物与缓存。`,
  examples: [
    'scene_encode({"scene": "scenes/scene-001"})',
    'scene_encode({"scene": "scenes/scene-001", "preview": true})',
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
  },
  run: async (p, { out, signal, unsafe }) => {
    const tolerance = num(p.duration_tolerance);
    validateTolerance(tolerance);
    const preview = bool(p.preview);
    const cfg = config.load('.', null);
    let s = scene.load(str(p.scene));
    if (preview) return { data: await runScenePreviewData(s, cfg, unsafe, out, signal) };
    const budget = schedule.renderBudget(os.availableParallelism(), schedule.systemMemory(), os.freemem(), 1, 1);
    s = scene.withRenderWorkers(s, budget.workers);
    await scene.encodeScene(s, cfg, envutil.isUnsafe(unsafe), currentEnvironment(), out, tolerance, signal);
    return { data: { scene: s.id, output: scene.outputPath(s), preview: false } };
  },
});
