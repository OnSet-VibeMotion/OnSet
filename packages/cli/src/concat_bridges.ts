/**
 * 电影级动态帧接缝桥接的 CLI 参数解析与片段合成/回嵌调度辅助模块（保持 media.ts 精简 ≤ 400 行）。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as concat from '@onset/engine/concat';
import type * as mediaprobe from '@onset/engine/mediaprobe';
import type { PlannedSeamBridge } from './concat_receipt';
import { bool, num, str } from './ops/common';
import { isParamProvided, ParamError, type ParamSpec, type ParamValues } from './ops/op';

/** 挂在 concat 上的 CLI 专用电影级转场参数（cliOnly: true，确保紧凑 MCP Core Schema 零增量）。 */
export const ConcatTransitionCliParams: Record<string, ParamSpec> = {
  seam_transition: {
    type: 'string',
    enum: concat.SeamTransitionModes,
    default: 'auto',
    cliOnly: true,
    description: '电影级接缝动态转场模式（auto / dissolve / none）',
  },
  seam_duration: {
    type: 'number',
    cliOnly: true,
    description: '电影级接缝动态桥接总时长（秒，0.08–1.50；默认按原语调优或 0.30s）',
  },
  allow_stylized_transitions: {
    type: 'boolean',
    default: false,
    cliOnly: true,
    description: '显式放行镜头 motion_effects 声明的风格化转场（140/139/141/019/138/017）',
  },
};

export interface ResolvedConcatTransitionOptions {
  seamTransition: concat.SeamTransitionMode;
  seamDurationSeconds?: number;
  allowStylizedTransitions: boolean;
}

export function resolveConcatTransitionOptions(p: ParamValues): ResolvedConcatTransitionOptions {
  const rawMode = isParamProvided(p, 'seam_transition') ? str(p.seam_transition).trim().toLowerCase() : 'auto';
  if (!concat.isSeamTransitionMode(rawMode)) {
    throw new ParamError(
      `不支持的 --seam-transition 取值：${rawMode}（可选：${concat.SeamTransitionModes.join(' / ')}）`,
    );
  }
  let seamDurationSeconds: number | undefined;
  if (isParamProvided(p, 'seam_duration')) {
    const val = num(p.seam_duration);
    if (!Number.isFinite(val) || val < concat.MinSeamDurationSeconds || val > concat.MaxSeamDurationSeconds) {
      throw new ParamError(
        `--seam-duration 必须在 ${concat.MinSeamDurationSeconds} 到 ${concat.MaxSeamDurationSeconds} 秒之间`,
      );
    }
    seamDurationSeconds = val;
  }
  return {
    seamTransition: rawMode,
    seamDurationSeconds,
    allowStylizedTransitions: bool(p.allow_stylized_transitions),
  };
}

/**
 * 为全部需桥接的交界在独立本轮临时目录中合成按交界序号命名的 2k 帧动态桥接片段（零碰撞、并发隔离），
 * 并逐镜回嵌或规范化，输出可直接 -c copy 拼接的路径表。
 */
export async function buildBridgedClipPaths(opts: {
  inputs: readonly concat.Input[];
  bridges: readonly PlannedSeamBridge[];
  needsNormalize: ReadonlySet<string>;
  destinations: string;
  target: concat.Target;
  runner: concat.Runner;
  framesOf: (input: concat.Input) => number;
  signal?: AbortSignal;
}): Promise<string[]> {
  const { inputs, bridges, needsNormalize, destinations, target, runner, framesOf, signal } = opts;
  const inputById = new Map(inputs.map((x) => [x.id, x]));
  const clipSlices = new Map<string, { head?: concat.SeamBlend; tail?: concat.SeamBlend }>();
  let bridgeRunDir: string | null = null;

  try {
    if (bridges.length > 0) {
      fs.mkdirSync(destinations, { recursive: true });
      bridgeRunDir = fs.mkdtempSync(path.join(destinations, '.seams-run-'));
    }

    for (let idx = 0; idx < bridges.length; idx++) {
      const bridge = bridges[idx]!;
      const a = inputById.get(bridge.from)!;
      const b = inputById.get(bridge.to)!;
      const prim = bridge.decision.transition_primitive as mediaprobe.TransitionBridgePrimitive;
      const k = bridge.decision.half_window_frames;
      const bridgePath = path.join(bridgeRunDir!, `bridge-${String(idx).padStart(4, '0')}-${prim}.mp4`);
      await runner.synthesizeSeamBridge(
        {
          fromPath: a.path,
          toPath: b.path,
          fromFrames: bridge.fromFrames,
          toFrames: bridge.toFrames,
          halfWindowFrames: k,
          primitive: prim,
          destPath: bridgePath,
        },
        target,
        signal,
      );
      const slice: concat.SeamBlend = { bridgePath, halfWindowFrames: k };
      clipSlices.set(bridge.from, { ...clipSlices.get(bridge.from), tail: slice });
      clipSlices.set(bridge.to, { ...clipSlices.get(bridge.to), head: slice });
    }

    const paths: string[] = [];
    for (const input of inputs) {
      const slices = clipSlices.get(input.id);
      if (slices) {
        const dest = path.join(destinations, `${input.id}.mp4`);
        await runner.smoothSeams(input.path, dest, target, { ...slices, totalFrames: framesOf(input) }, signal);
        paths.push(dest);
        continue;
      }
      if (!needsNormalize.has(input.id)) {
        paths.push(input.path);
        continue;
      }
      const dest = path.join(destinations, `${input.id}.mp4`);
      await runner.normalize(input.path, dest, target, signal);
      paths.push(dest);
    }
    return paths;
  } finally {
    if (bridgeRunDir) fs.rmSync(bridgeRunDir, { recursive: true, force: true });
  }
}
