/**
 * 内置插件「Pixelcore 动态像素光影（MIT）」（pixelcore-styles）：
 * 登记源自 MIT 许可项目 xikhar/pixelcore（v0.2.0）的 2 套离线 WebGL2 延迟二维光照像素整片风格
 * （lit-diorama 像素光影微缩 + pixel-stage 像素叙事舞台），零 Three.js、零 CDN，
 * 通过 runtimeAssets 自动共享到镜头目录，并提供轻量色板量化与背景光照刚性自检工具。
 */
import type { BuiltinPlugin } from '../../plugin/types';
import { pixelcoreSource } from './source';

export * from './pixelcore';
export * from './qa';
export { renderAttributionMD, renderSkillMD, renderStyleJSON, renderStyleMD } from './render';
export { pixelcoreSource } from './source';

export const pixelcoreStyles: BuiltinPlugin = {
  id: 'pixelcore-styles',
  apply(ctx) {
    ctx.filmStyleSource(pixelcoreSource);
  },
};
