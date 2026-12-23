/**
 * 电影级动态帧接缝桥接引擎（FFmpeg 执行唯一入口，严守 mediaprobe 单一边界）。
 *
 * 彻底淘汰旧版单张静帧 PNG `colorchannelmixer=aa=0.5` 静态重影：
 * 1) 从前镜 A 抽取尾部真实动态 k 帧，从后镜 B 抽取头部真实动态 k 帧（严格满足 k < min(A, B) / 3）；
 * 2) 在 2k 帧窗口上合成确定性电影级动态转场桥接片段（whip_pan / dof_push / occlusion_sweep /
 *    soft_dissolve / match_cut_fallback 及显式 opt-in 风格化原语）；
 * 3) 将桥接前 k 帧 [0..k-1] 回嵌为 A 的尾部、后 k 帧 [k..2k-1] 回嵌为 B 的头部，
 *    配合 `-frames:v totalFrames -fps_mode passthrough` 严格保证 sum(scene.frames) == master.frames，
 *    零重定时、零音画字幕漂移。
 */
import fs from 'node:fs';
import path from 'node:path';
import { formatFixed } from './gofmt';
import { commandError } from './run';
import type { Toolchain } from './toolchain';

export type TransitionBridgePrimitive =
  | 'whip_pan'
  | 'dof_push'
  | 'occlusion_sweep'
  | 'soft_dissolve'
  | 'match_cut_fallback'
  | 'stylized_page_turn'
  | 'stylized_cube'
  | 'stylized_pixelize'
  | 'stylized_ripple'
  | 'stylized_blinds'
  | 'stylized_iris';

export interface BridgeTargetSpec {
  widthPx: number;
  heightPx: number;
  fps: number;
  pixelFormat: string;
}

export interface SynthesizeBridgeOptions {
  fromPath: string;
  toPath: string;
  fromFrames: number;
  toFrames: number;
  halfWindowFrames: number;
  primitive: TransitionBridgePrimitive;
  target: BridgeTargetSpec;
  destPath: string;
  signal?: AbortSignal;
}

export interface ClipBridgeSlice {
  bridgePath: string;
  halfWindowFrames: number;
}

export interface SpliceClipBridgesOptions {
  sourcePath: string;
  destPath: string;
  totalFrames: number;
  target: BridgeTargetSpec;
  head?: ClipBridgeSlice;
  tail?: ClipBridgeSlice;
  signal?: AbortSignal;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function stylizedXfadeName(primitive: TransitionBridgePrimitive): string | null {
  switch (primitive) {
    case 'stylized_page_turn':
      return 'diagtl';
    case 'stylized_cube':
      return 'squeezeh';
    case 'stylized_pixelize':
      return 'pixelize';
    case 'stylized_ripple':
      return 'radial';
    case 'stylized_blinds':
      return 'hlslice';
    case 'stylized_iris':
      return 'circleopen';
    default:
      return null;
  }
}

/** 构造确定性 2k 帧电影级动态转场桥接 filter_complex（纯函数，便于单测验证无廉价默认滤镜）。 */
export function buildBridgeFilterGraph(opts: {
  fromFrames: number;
  toFrames: number;
  halfWindowFrames: number;
  primitive: TransitionBridgePrimitive;
  target: BridgeTargetSpec;
}): string {
  const k = Math.trunc(opts.halfWindowFrames);
  const total = 2 * k;
  const { widthPx: W, heightPx: H, fps, pixelFormat } = opts.target;
  const durationStr = formatFixed(total / fps, 6);
  const tailStart = opts.fromFrames - k;

  // 前镜 A 真实动态尾 k 帧（覆盖桥接前 k 帧），后 k 帧平滑延续末帧淡出；
  // 后镜 B 真实动态头 k 帧（覆盖桥接后 k 帧），前 k 帧平滑延续首帧切入。
  // 显式 settb=1/${fps} 统一两侧时间基，避免不同封装/编码器（如 1/15360 vs 1/90000）导致 xfade 失败。
  const baseFilters: string[] = [
    `[0:v]trim=start_frame=${tailStart}:end_frame=${opts.fromFrames},setpts=PTS-STARTPTS,tpad=stop=${k}:stop_mode=clone,trim=end_frame=${total},settb=1/${fps},setpts=N,scale=${W}:${H},setsar=1,format=yuv420p[a]`,
    `[1:v]trim=start_frame=0:end_frame=${k},setpts=PTS-STARTPTS,tpad=start=${k}:start_mode=clone,trim=end_frame=${total},settb=1/${fps},setpts=N,scale=${W}:${H},setsar=1,format=yuv420p[b]`,
  ];

  const stylized = stylizedXfadeName(opts.primitive);
  if (stylized) {
    baseFilters.push(
      `[a][b]xfade=transition=${stylized}:duration=${durationStr}:offset=0,trim=end_frame=${total},settb=1/${fps},setpts=N,format=${pixelFormat}[out]`,
    );
    return baseFilters.join(';');
  }

  switch (opts.primitive) {
    case 'whip_pan': {
      // 有动机的甩镜平移：slideleft 方向滑移 + 钟形水平方向动态模糊（中点达峰、首尾归零）。
      const sigmaX = clamp(Math.round(W * 0.06), 12, 64);
      baseFilters.push(
        `[a][b]xfade=transition=slideleft:duration=${durationStr}:offset=0,trim=end_frame=${total},settb=1/${fps},setpts=N,split=2[sharp][toblur]`,
        `[toblur]gblur=sigma=${sigmaX}:sigmaV=0.01,format=rgba,fade=t=in:s=0:n=${k}:alpha=1,fade=t=out:s=${k}:n=${k}:alpha=1[blur]`,
        '[sharp]format=rgba[base]',
        `[base][blur]overlay=shortest=1:eof_action=pass,format=${pixelFormat}[out]`,
      );
      return baseFilters.join(';');
    }

    case 'dof_push': {
      // 3D 推进穿越 / 景深呼吸拉焦：zoomin 连续推进 + 钟形光学柔焦（中点失焦、出点清晰回焦，绝不用 circleopen）。
      const dofSigma = clamp(Math.round(Math.min(W, H) * 0.016), 3, 24);
      baseFilters.push(
        `[a][b]xfade=transition=zoomin:duration=${durationStr}:offset=0,trim=end_frame=${total},settb=1/${fps},setpts=N,split=2[sharp][toblur]`,
        `[toblur]gblur=sigma=${dofSigma},format=rgba,fade=t=in:s=0:n=${k}:alpha=1,fade=t=out:s=${k}:n=${k}:alpha=1[blur]`,
        '[sharp]format=rgba[base]',
        `[base][blur]overlay=shortest=1:eof_action=pass,format=${pixelFormat}[out]`,
      );
      return baseFilters.join(';');
    }

    case 'occlusion_sweep': {
      // 柔边前景遮挡 / 暖色体积光扫过：宽羽化 smoothleft + 低分辨率双线性放大暖色体积光带（高速无锯齿）。
      const denom = Math.max(1, total - 1);
      baseFilters.push(
        `[a][b]xfade=transition=smoothleft:duration=${durationStr}:offset=0,trim=end_frame=${total},settb=1/${fps},setpts=N,format=rgba[base]`,
        `color=c=black:s=64x1:r=${fps}:d=${durationStr},format=rgba,geq=r=255:g=232:b=196:a='clip(150*sin(PI*N/${denom})*exp(-pow((X/W-(1-N/${denom}))/0.18,2)),0,255)',scale=${W}:${H}:flags=bilinear,trim=end_frame=${total},settb=1/${fps},setpts=N[glare]`,
        `[base][glare]overlay=shortest=1:eof_action=pass,format=${pixelFormat}[out]`,
      );
      return baseFilters.join(';');
    }

    case 'soft_dissolve':
    case 'match_cut_fallback':
    default: {
      // 真实动态帧柔化叠化：双方真实动态帧在 2k 窗口内平滑交叉溶解（绝非单 PNG 静态重影）。
      baseFilters.push(
        `[a][b]xfade=transition=fade:duration=${durationStr}:offset=0,trim=end_frame=${total},settb=1/${fps},setpts=N,format=${pixelFormat}[out]`,
      );
      return baseFilters.join(';');
    }
  }
}

/** 合成单个交界的确定性 2k 帧电影级动态转场桥接片段。 */
export async function synthesizeTransitionBridge(t: Toolchain, opts: SynthesizeBridgeOptions): Promise<void> {
  const k = Math.trunc(opts.halfWindowFrames);
  const { widthPx, heightPx, fps, pixelFormat } = opts.target;
  if (!(fps > 0) || !(widthPx > 0) || !(heightPx > 0)) {
    throw new Error('合成接缝桥接需要合法的目标分辨率与帧率');
  }
  const minFrames = Math.min(Math.trunc(opts.fromFrames), Math.trunc(opts.toFrames));
  if (k < 1 || k >= minFrames / 3) {
    throw new Error(
      `桥接半窗口 k=${k} 超出安全上界（必须满足 1 <= k < min(${opts.fromFrames}, ${opts.toFrames}) / 3）`,
    );
  }
  fs.mkdirSync(path.dirname(opts.destPath), { recursive: true });
  const filterGraph = buildBridgeFilterGraph({
    fromFrames: Math.trunc(opts.fromFrames),
    toFrames: Math.trunc(opts.toFrames),
    halfWindowFrames: k,
    primitive: opts.primitive,
    target: opts.target,
  });
  const total = 2 * k;
  const ran = await t.runAsync(
    t.ffmpegPath(),
    [
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-i',
      opts.fromPath,
      '-i',
      opts.toPath,
      '-filter_complex',
      filterGraph,
      '-map',
      '[out]',
      '-frames:v',
      String(total),
      '-c:v',
      'libx264',
      '-crf',
      '14',
      '-pix_fmt',
      pixelFormat,
      '-fps_mode',
      'passthrough',
      '-an',
      '-movflags',
      '+faststart',
      opts.destPath,
    ],
    { signal: opts.signal, captureStderr: true },
  );
  if (ran.error) {
    throw new Error(`合成电影级转场桥接失败（${opts.primitive}）：${commandError(ran)}`);
  }
}

/**
 * 将已合成的桥接片段回嵌到单个镜头片段的首尾：
 * - 若有 head 桥接（来自上一交界），取桥接后半段 [kHead .. 2*kHead - 1] 替换片头 kHead 帧；
 * - 中间主体 [kHead .. totalFrames - kTail - 1] 原样保留；
 * - 若有 tail 桥接（去往下一交界），取桥接前半段 [0 .. kTail - 1] 替换片尾 kTail 帧；
 * - 严格保持输出帧数 === totalFrames，同时按 target 规范化编码。
 */
export async function spliceClipWithBridges(t: Toolchain, opts: SpliceClipBridgesOptions): Promise<void> {
  const { totalFrames, target, head, tail } = opts;
  if (!head && !tail) throw new Error('没有需要回嵌的接缝桥接片段');
  if (!(target.fps > 0)) throw new Error('回嵌接缝桥接需要合法的帧率');
  const kHead = head ? Math.trunc(head.halfWindowFrames) : 0;
  const kTail = tail ? Math.trunc(tail.halfWindowFrames) : 0;
  if (kHead < 0 || kTail < 0 || kHead + kTail >= totalFrames) {
    throw new Error(`回嵌桥接帧数（head=${kHead}, tail=${kTail}）超过镜头总帧数 ${totalFrames}`);
  }

  fs.mkdirSync(path.dirname(opts.destPath), { recursive: true });
  const args: string[] = ['-v', 'error', '-nostdin', '-y', '-i', opts.sourcePath];
  const filters: string[] = [];
  const concatInputs: string[] = [];
  let inputIdx = 1;

  if (head && kHead > 0) {
    args.push('-i', head.bridgePath);
    filters.push(
      `[${inputIdx}:v]trim=start_frame=${kHead}:end_frame=${2 * kHead},settb=1/${target.fps},setpts=N,scale=${target.widthPx}:${target.heightPx},setsar=1,format=${target.pixelFormat}[seg_head]`,
    );
    concatInputs.push('[seg_head]');
    inputIdx++;
  }

  const bodyEnd = totalFrames - kTail;
  filters.push(
    `[0:v]trim=start_frame=${kHead}:end_frame=${bodyEnd},settb=1/${target.fps},setpts=N,scale=${target.widthPx}:${target.heightPx},setsar=1,format=${target.pixelFormat}[seg_body]`,
  );
  concatInputs.push('[seg_body]');

  if (tail && kTail > 0) {
    args.push('-i', tail.bridgePath);
    filters.push(
      `[${inputIdx}:v]trim=start_frame=0:end_frame=${kTail},settb=1/${target.fps},setpts=N,scale=${target.widthPx}:${target.heightPx},setsar=1,format=${target.pixelFormat}[seg_tail]`,
    );
    concatInputs.push('[seg_tail]');
    inputIdx++;
  }

  filters.push(`${concatInputs.join('')}concat=n=${concatInputs.length}:v=1:a=0,format=${target.pixelFormat}[out]`);
  args.push(
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[out]',
    '-frames:v',
    String(totalFrames),
    '-c:v',
    'libx264',
    '-pix_fmt',
    target.pixelFormat,
    '-fps_mode',
    'passthrough',
    '-an',
    '-movflags',
    '+faststart',
    opts.destPath,
  );

  const ran = await t.runAsync(t.ffmpegPath(), args, { signal: opts.signal, captureStderr: true });
  if (ran.error) {
    throw new Error(`回嵌接缝桥接失败：${opts.sourcePath}（${commandError(ran)}）`);
  }
}
