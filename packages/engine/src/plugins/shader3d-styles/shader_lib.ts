/**
 * Shader 3D 风格插件的按需离线 GLSL 片段目录与打包辅助接口（MIT，源自 gokayfem/shader-skills）。
 *
 * 刻意按需检索、绝不向系统提示词灌入全量函数正文，也不向 CompactCoreOps 注入新工具（0 字节增量）。
 */
import {
  bundleGlsl,
  type GlslBundleOptions,
  type GlslBundleResult,
  loadShaderLibrary,
  SHADER_LIB_MODULES,
  type ShaderLibCatalogEntry,
  type ShaderLibModule,
  searchShaderLibrary,
} from '../../determinism';

export { SHADER_LIB_MODULES, type ShaderLibCatalogEntry, type ShaderLibModule };

/** 返回离线 shader-lib 的按需结构化目录（函数名、模块、签名、用途与依赖）。 */
export function listShaderLibCatalog(moduleFilter?: ShaderLibModule): ShaderLibCatalogEntry[] {
  const all = loadShaderLibrary().catalog();
  return moduleFilter ? all.filter((entry) => entry.module === moduleFilter) : all;
}

/** 按关键词（函数名、模块名或 @use 标签）检索离线 GLSL 片段。 */
export function searchShaderLib(query: string): ShaderLibCatalogEntry[] {
  return searchShaderLibrary(query);
}

/** 将使用 `#include <shader-lib/...>` 或调用离线库函数的 GLSL 源码打包为自包含单份着色器。 */
export function bundleShaderCode(source: string, options?: GlslBundleOptions): GlslBundleResult {
  return bundleGlsl(source, options);
}
