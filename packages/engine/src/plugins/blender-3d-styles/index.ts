/** Built-in curated MIT Blender styles; no Blender import or MCP operation is required. */
import type { BuiltinPlugin } from '../../plugin/types';
import { blender3DSource } from './source';

export * from './blender_3d';
export { renderAttributionMD, renderSkillMD, renderStyleJSON, renderStyleMD } from './render';
export { blender3DSource } from './source';

export const blender3DStyles: BuiltinPlugin = {
  id: 'blender-3d-styles',
  apply(ctx) {
    ctx.filmStyleSource(blender3DSource);
  },
};
