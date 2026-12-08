/**
 * 轻量级离线 GLSL 依赖打包器（MIT，灵感源自 gokayfem/shader-skills）。
 *
 * - 支持显式 `#include <shader-lib/noise>` / `#include "sdf"` / `#include <shader-lib/fbm2>`；
 * - 同时自动解析源码调用的库函数并递归收集传递依赖，按模块拓扑序内联为单份自包含 GLSL（零重复定义）；
 * - 自动保留 Three.js 标准内置 chunk（如 `#include <colorspace_fragment>`）与 GLSL 顶部 `#version`/`precision`。
 */
import {
  GLSL_IDENT_RE,
  loadShaderLibrary,
  parseGlslItems,
  type ShaderLibModule,
  stripGlslComments,
} from './glsl_library';

export interface GlslBundleOptions {
  /** 可选自定义 shader-lib 目录（默认使用内置 assets/runtime/shader-lib）。 */
  libDir?: string;
  /** 是否保留函数上方的一行摘要注释（默认 true）。 */
  keepDocs?: boolean;
  /** 无法解析 `#include <shader-lib/...>` 时是否抛错（默认 true）。 */
  strictIncludes?: boolean;
}

export interface GlslBundleResult {
  code: string;
  includedModules: ShaderLibModule[];
  includedSymbols: string[];
  unresolvedIncludes: string[];
}

const INCLUDE_LINE_RE = /^([ \t]*)#\s*include\s+[<"]([^>"]+)[>"][ \t]*$/;

function normalizeIncludeTarget(raw: string): string {
  return raw
    .trim()
    .replace(/^\.?\//, '')
    .replace(/^shader-lib\//, '')
    .replace(/\.glsl$/i, '');
}

/**
 * 解析 `#include` 指令与隐式符号调用，将离线 shader-lib 传递依赖打包进单份自包含 GLSL 字符串。
 */
export function bundleGlsl(userSource: string, options: GlslBundleOptions = {}): GlslBundleResult {
  const lib = loadShaderLibrary(options.libDir);
  const keepDocs = options.keepDocs !== false;
  const strictIncludes = options.strictIncludes !== false;

  const lines = userSource.split('\n');
  const keptLines: string[] = [];
  const requestedNames = new Set<string>();
  const unresolvedIncludes: string[] = [];

  for (const line of lines) {
    const m = INCLUDE_LINE_RE.exec(line);
    if (!m) {
      keptLines.push(line);
      continue;
    }
    const rawTarget = m[2]!.trim();
    const hasLibPrefix = /^(?:\.?\/)?shader-lib\//i.test(rawTarget) || /\.glsl$/i.test(rawTarget);
    const target = normalizeIncludeTarget(rawTarget);
    const modItems = lib.byModule.get(target);
    if (modItems && (hasLibPrefix || !rawTarget.includes('_'))) {
      for (const it of modItems) requestedNames.add(it.name);
      continue;
    }
    if (lib.byName.has(target)) {
      requestedNames.add(target);
      continue;
    }
    if (hasLibPrefix) {
      unresolvedIncludes.push(rawTarget);
      if (strictIncludes) {
        throw new Error(`无法解析离线着色器库依赖：#include <${rawTarget}>（不在 assets/runtime/shader-lib/ 中）`);
      }
      continue;
    }
    keptLines.push(line);
  }

  const cleanedUser = keptLines.join('\n');
  const userDefined = new Set(parseGlslItems(cleanedUser, 'common').map((it) => it.name));

  const strippedUser = stripGlslComments(cleanedUser);
  for (const m of strippedUser.matchAll(GLSL_IDENT_RE)) {
    const id = m[0];
    if (!userDefined.has(id) && lib.byName.has(id)) {
      requestedNames.add(id);
    }
  }

  const needed = new Set<string>();
  const stack = [...requestedNames].filter((n) => !userDefined.has(n));
  while (stack.length > 0) {
    const name = stack.pop()!;
    if (needed.has(name) || userDefined.has(name)) continue;
    needed.add(name);
    for (const item of lib.byName.get(name) ?? []) {
      for (const dep of item.deps) {
        if (!needed.has(dep) && !userDefined.has(dep)) stack.push(dep);
      }
    }
  }

  const ordered = lib.items.filter((it) => needed.has(it.name));
  if (ordered.length === 0) {
    return { code: cleanedUser, includedModules: [], includedSymbols: [], unresolvedIncludes };
  }

  const includedModules: ShaderLibModule[] = [];
  const includedSymbols: string[] = [];
  const chunks: string[] = ['// ---- OnSet offline shader-lib (MIT, adapted from gokayfem/shader-skills) ----'];
  let currentMod: ShaderLibModule | null = null;
  for (const item of ordered) {
    if (item.module !== currentMod) {
      currentMod = item.module;
      includedModules.push(currentMod);
      chunks.push(`// [${currentMod}]`);
    }
    includedSymbols.push(item.name);
    if (keepDocs && item.summary && item.kind === 'fn') {
      chunks.push(`// ${item.summary}\n${item.code}`);
    } else {
      chunks.push(item.code);
    }
  }
  chunks.push('// ---- user shader ----');
  const libBlock = chunks.join('\n');

  const outLines = cleanedUser.split('\n');
  let insertAt = 0;
  let condDepth = 0;
  while (insertAt < outLines.length) {
    const trimmed = outLines[insertAt]!.trim();
    if (trimmed === '' || trimmed.startsWith('//')) {
      insertAt++;
      continue;
    }
    const dir = /^#\s*(\w+)/.exec(trimmed);
    if (dir) {
      const w = dir[1]!;
      if (w === 'if' || w === 'ifdef' || w === 'ifndef') condDepth++;
      else if (w === 'endif' && condDepth > 0) condDepth--;
      if (condDepth === 0 && (w === 'version' || w === 'extension' || w === 'define')) {
        insertAt++;
        continue;
      }
    }
    if (condDepth === 0 && /^precision\s+(?:highp|mediump|lowp)\s+(?:float|int|sampler\w*)\s*;/.test(trimmed)) {
      insertAt++;
      continue;
    }
    break;
  }

  const head = outLines.slice(0, insertAt).join('\n').trimEnd();
  const tail = outLines.slice(insertAt).join('\n').trimStart();
  const merged = head ? `${head}\n\n${libBlock}\n\n${tail}` : `${libBlock}\n\n${tail}`;
  return { code: merged, includedModules, includedSymbols, unresolvedIncludes };
}
