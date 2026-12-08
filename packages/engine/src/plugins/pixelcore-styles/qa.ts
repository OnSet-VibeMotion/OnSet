/**
 * Pixelcore 场景轻量自检入口（色板量化 + 远景光照刚性），不改动核心 MCP 工具表（compact core MCP 预算 +0 B）。
 */
import { checkPaletteFit, type PaletteFitOptions, type PaletteFitResult, type RGBAImage } from './qa-palette';
import {
  type BackgroundStabilityOptions,
  type BackgroundStabilityResult,
  checkBackgroundLightStability,
} from './qa-stability';

export * from './qa-palette';
export * from './qa-stability';

export interface PixelcoreSceneQAResult {
  ok: boolean;
  palette: PaletteFitResult;
  stability: BackgroundStabilityResult | null;
  findings: string[];
}

/** 组合运行 Pixelcore 场景的两项核心 QA 检查：色板量化贴合度与可选的背景光照稳定性。 */
export function checkPixelcoreSceneQA(opts: {
  frame: RGBAImage;
  palette?: PaletteFitOptions;
  stability?: BackgroundStabilityOptions;
}): PixelcoreSceneQAResult {
  const palette = checkPaletteFit(opts.frame, opts.palette);
  const stability = opts.stability ? checkBackgroundLightStability(opts.stability) : null;
  const findings = [...palette.findings, ...(stability ? stability.findings : [])];
  const stabilityOk = stability === null || stability.pass !== false;
  return {
    ok: palette.ok && stabilityOk,
    palette,
    stability,
    findings,
  };
}
