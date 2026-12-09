/**
 * 内置插件「火柴人动画风格库（MIT）」（stickman-styles）：
 * 登记 6 套 100% 离线确定性火柴人风格（原生适配 16:9 与 9:16）：
 * - minimal-handdrawn（极简手绘火柴人 · B1）
 * - colorful-handdrawn（彩色手绘简笔故事 · B2）
 * - retro-tv-crt（复古电视悬疑简笔 · B3）
 * - survival-drama（求生短剧火柴人 · B4）
 * - character-explainer（角色解说分栏火柴人 · B5）
 * - live-sketch（实时逐笔手绘火柴人 · B9）
 */
import type { BuiltinPlugin } from '../../plugin/types';
import { stickmanSource } from './source';

export { renderAttributionMD, renderSkillMD, renderStyleJSON, renderStyleMD } from './render';
export { stickmanSource } from './source';
export * from './stickman';

export const stickmanStyles: BuiltinPlugin = {
  id: 'stickman-styles',
  apply(ctx) {
    ctx.filmStyleSource(stickmanSource);
  },
};
