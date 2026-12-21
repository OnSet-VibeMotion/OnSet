/**
 * 内置插件「模拟胶片与故障后处理（MIT）」（analog-fx-styles）：
 * 登记 4 套离线 WebGL 2 多 Pass GLSL 模拟视频后处理与转场风格（复古记录带、赛博 CRT 终端、胶片叙事、故障切换开场），
 * 内置 8 个物理建模滤镜与声明式滤镜链 DSL 解析器 + 机器可读 filters.json 参数目录，带确定性 Canvas 2D 回退，
 * 零 Three.js、零 CDN、不增加任何 CompactCoreOps 工具（+0 B 紧凑 MCP 预算）。
 */
import type { BuiltinPlugin } from '../../plugin/types';
import { analogFxSource } from './source';

export * from './analog_fx';
export * from './dsl';
export * from './filters';
export { renderAttributionMD, renderSkillMD, renderStyleJSON, renderStyleMD } from './render';
export { analogFxSource } from './source';

export const analogFxStyles: BuiltinPlugin = {
  id: 'analog-fx-styles',
  apply(ctx) {
    ctx.filmStyleSource(analogFxSource);
  },
};
