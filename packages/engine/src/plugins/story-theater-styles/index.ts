/**
 * 内置插件「故事剧场风格库（MIT）」（story-theater-styles）：
 * 登记 4 套面向故事叙事与连载剧场的 100% 离线确定性风格：
 * - voxel-theater-3d（方块体素剧场 3D）
 * - clay-stopmotion-3d（粘土定格微缩 3D）
 * - noir-comic-2d（黑白悬疑漫剧 2D）
 * - watercolor-storybook-2d（水彩手绘绘本 2D）
 */
import type { BuiltinPlugin } from '../../plugin/types';
import { storyTheaterSource } from './source';

export { renderAttributionMD, renderSkillMD, renderStyleJSON, renderStyleMD } from './render';
export { storyTheaterSource } from './source';
export * from './story_theater';

export const storyTheaterStyles: BuiltinPlugin = {
  id: 'story-theater-styles',
  apply(ctx) {
    ctx.filmStyleSource(storyTheaterSource);
  },
};
