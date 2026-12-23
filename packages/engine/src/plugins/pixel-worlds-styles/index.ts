/**
 * 内置插件「像素微缩浮岛（MIT）」（pixel-worlds-styles）：
 * 登记源自 aimrdy/pixel-worlds（MIT）清洁室重写的 2 套离线 3D 浮岛立方体风格
 * （diorama-cel-3d 赛璐璐墨线 + diorama-pixel-3d 真像素量化），通过公共离线池
 * 自动挂载 three@0.187.0 与 onset-fx，随风格目录附带 diorama-kit.js 离线辅助运行时。
 */
import type { BuiltinPlugin } from '../../plugin/types';
import { pixelWorldsSource } from './source';

export * from './pixel_worlds';
export { renderAttributionMD, renderSkillMD, renderStyleJSON, renderStyleMD } from './render';
export { pixelWorldsSource } from './source';

export const pixelWorldsStyles: BuiltinPlugin = {
  id: 'pixel-worlds-styles',
  apply(ctx) {
    ctx.filmStyleSource(pixelWorldsSource);
  },
};
