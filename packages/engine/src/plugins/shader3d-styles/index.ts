/**
 * 内置插件「Shader 3D 离线风格库（MIT）」（shader3d-styles）：
 * 登记 2 套高辨识度离线 3D 着色器风格（cel-diorama-3d 日系赛璐璐微缩 3D、
 * iso-lowpoly-dither-3d 等距低多边形抖动 3D），通过公共离线池自动挂载 three@0.187.0 与 onset-fx。
 */
import type { BuiltinPlugin } from '../../plugin/types';
import { shader3dSource } from './source';

export { renderAttributionMD, renderSkillMD, renderStyleJSON, renderStyleMD } from './render';
export {
  bundleShaderCode,
  listShaderLibCatalog,
  SHADER_LIB_MODULES,
  type ShaderLibCatalogEntry,
  type ShaderLibModule,
  searchShaderLib,
} from './shader_lib';
export * from './shader3d';
export { shader3dSource } from './source';
export {
  listVfxPrimitives,
  VFX_PRIMITIVE_CATALOG,
  VFX_PRIMITIVE_KINDS,
  type VfxPresetSpec,
  type VfxPrimitiveCatalogEntry,
  type VfxPrimitiveKind,
  validateVfxSpec,
} from './vfx_presets';

export const shader3dStyles: BuiltinPlugin = {
  id: 'shader3d-styles',
  apply(ctx) {
    ctx.filmStyleSource(shader3dSource);
  },
};
