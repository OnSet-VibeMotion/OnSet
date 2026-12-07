/**
 * 离线 GLSL 着色器片段库解析与按需目录检索（MIT，灵感源自 gokayfem/shader-skills）。
 *
 * 从 `assets/runtime/shader-lib/` 按严格拓扑顺序加载已策展的离线 GLSL 模块，
 * 供依赖打包器（glsl_bundle.ts）与 shader3d-styles 按需查询，不灌入系统提示词。
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetsBase } from '../assets';

/** 拓扑模块顺序：靠后模块只允许依赖靠前模块，保证单遍声明顺序无前向引用错误。 */
export const SHADER_LIB_MODULES = [
  'common',
  'hash',
  'noise',
  'domain',
  'sdf',
  'atmosphere',
  'water',
  'toon',
  'dither',
] as const;

export type ShaderLibModule = (typeof SHADER_LIB_MODULES)[number];

export interface ShaderLibItem {
  kind: 'fn' | 'const' | 'struct' | 'define';
  name: string;
  module: ShaderLibModule;
  signature: string;
  key: string;
  summary: string;
  uses: string[];
  deps: string[];
  code: string;
}

export interface ShaderLibCatalogEntry {
  name: string;
  module: ShaderLibModule;
  kind: ShaderLibItem['kind'];
  signature: string;
  summary: string;
  uses: string[];
  deps: string[];
}

export interface ShaderLibrary {
  dir: string;
  modules: Record<string, string>;
  items: ShaderLibItem[];
  byName: Map<string, ShaderLibItem[]>;
  byModule: Map<string, ShaderLibItem[]>;
  catalog(): ShaderLibCatalogEntry[];
}

const QUALIFIERS = new Set(['in', 'out', 'inout', 'const', 'highp', 'mediump', 'lowp', 'flat', 'smooth']);
const GLSL_KEYWORDS = new Set([
  'float',
  'int',
  'uint',
  'bool',
  'void',
  'vec2',
  'vec3',
  'vec4',
  'ivec2',
  'ivec3',
  'ivec4',
  'uvec2',
  'uvec3',
  'uvec4',
  'bvec2',
  'bvec3',
  'bvec4',
  'mat2',
  'mat3',
  'mat4',
  'if',
  'else',
  'for',
  'while',
  'return',
  'break',
  'continue',
  'struct',
  'const',
  'in',
  'out',
  'inout',
  'true',
  'false',
  'uniform',
  'varying',
  'attribute',
  'precision',
  'highp',
  'mediump',
  'lowp',
  'discard',
]);

const FN_HEAD_RE = /^\s*((?:(?:highp|mediump|lowp)\s+)?[A-Za-z_]\w*)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{/;
const CONST_RE = /^\s*const\s+(?:(?:highp|mediump|lowp)\s+)?([A-Za-z_]\w*)\s+([A-Za-z_]\w*)\s*=/;
const STRUCT_RE = /^\s*struct\s+([A-Za-z_]\w*)/;
const DEFINE_RE = /^#\s*define\s+([A-Za-z_]\w*)/;
export const GLSL_IDENT_RE = /\b[A-Za-z_]\w*\b/g;

export function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
}

function paramTypes(params: string): string[] {
  const out: string[] = [];
  for (const raw of params.split(',')) {
    const toks = raw
      .trim()
      .split(/\s+/)
      .filter((t) => t && !QUALIFIERS.has(t));
    if (toks.length === 0 || (toks.length === 1 && toks[0] === 'void')) continue;
    out.push(toks.length === 1 ? toks[0]! : toks[toks.length - 2]!);
  }
  return out;
}

function makeItem(
  kind: ShaderLibItem['kind'],
  name: string,
  module: ShaderLibModule,
  signature: string,
  key: string,
  doc: string[],
  code: string,
): ShaderLibItem {
  const summaryParts: string[] = [];
  const uses: string[] = [];
  for (const line of doc) {
    if (line.startsWith('@use ')) {
      for (const u of line.slice(5).split(',')) {
        const trimmed = u.trim();
        if (trimmed) uses.push(trimmed);
      }
    } else if (!line.startsWith('@')) {
      summaryParts.push(line);
    }
  }
  return { kind, name, module, signature, key, summary: summaryParts.join(' ').trim(), uses, deps: [], code };
}

/** 将 GLSL 源码切分为顶层函数/常量/结构体/宏条目，保留紧邻上方的 `///` 文档注释。 */
export function parseGlslItems(src: string, module: ShaderLibModule): ShaderLibItem[] {
  const items: ShaderLibItem[] = [];
  let doc: string[] = [];
  let i = 0;
  const n = src.length;

  while (i < n) {
    const c = src[i]!;
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
      i++;
      continue;
    }
    if (src.startsWith('//', i)) {
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? n : end;
      if (src.startsWith('///', i)) doc.push(src.slice(i + 3, stop).trim());
      i = stop;
      continue;
    }
    if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === '#') {
      let end = i;
      while (end < n) {
        const nl = src.indexOf('\n', end);
        const stop = nl < 0 ? n : nl;
        if (stop > 0 && src[stop - 1] === '\\') {
          end = stop + 1;
          continue;
        }
        end = stop;
        break;
      }
      const text = src.slice(i, end).trim();
      const dm = DEFINE_RE.exec(text);
      if (dm) items.push(makeItem('define', dm[1]!, module, text, dm[1]!, doc, text));
      doc = [];
      i = end;
      continue;
    }

    const start = i;
    let depth = 0;
    let j = i;
    while (j < n) {
      if (src.startsWith('//', j)) {
        const nl = src.indexOf('\n', j);
        j = nl < 0 ? n : nl;
        continue;
      }
      if (src.startsWith('/*', j)) {
        const e = src.indexOf('*/', j + 2);
        j = e < 0 ? n : e + 2;
        continue;
      }
      const ch = src[j]!;
      if (ch === '{' || ch === '(' || ch === '[') {
        depth++;
      } else if (ch === '}' || ch === ')' || ch === ']') {
        depth--;
        if (ch === '}' && depth === 0) {
          let k = j + 1;
          while (k < n && (src[k] === ' ' || src[k] === '\t')) k++;
          if (k < n && src[k] === ';') j = k;
          break;
        }
      } else if (ch === ';' && depth === 0) {
        break;
      }
      j++;
    }

    const text = src.slice(start, j + 1).trim();
    i = j + 1;

    const sm = STRUCT_RE.exec(text);
    const cm = CONST_RE.exec(text);
    const fm = FN_HEAD_RE.exec(text);
    if (sm) {
      items.push(makeItem('struct', sm[1]!, module, `struct ${sm[1]!}`, sm[1]!, doc, text));
    } else if (cm) {
      items.push(makeItem('const', cm[2]!, module, `const ${cm[1]!} ${cm[2]!}`, cm[2]!, doc, text));
    } else if (fm && fm[1] !== 'return' && fm[1] !== 'else') {
      const ret = fm[1]!;
      const name = fm[2]!;
      const params = fm[3]!.replace(/\s+/g, ' ').trim();
      items.push(
        makeItem(
          'fn',
          name,
          module,
          `${ret} ${name}(${params})`,
          `${name}(${paramTypes(params).join(',')})`,
          doc,
          text,
        ),
      );
    }
    doc = [];
  }

  return items;
}

export function defaultShaderLibDir(): string {
  return path.join(assetsBase(), 'assets', 'runtime', 'shader-lib');
}

const libraryCache = new Map<string, ShaderLibrary>();

/** 加载离线 GLSL 片段库（按目录路径内存缓存）。 */
export function loadShaderLibrary(libDir = defaultShaderLibDir()): ShaderLibrary {
  const resolved = path.resolve(libDir);
  const cached = libraryCache.get(resolved);
  if (cached) return cached;

  const modules: Record<string, string> = {};
  const items: ShaderLibItem[] = [];
  const byName = new Map<string, ShaderLibItem[]>();
  const byModule = new Map<string, ShaderLibItem[]>();

  for (const mod of SHADER_LIB_MODULES) {
    const file = path.join(resolved, `${mod}.glsl`);
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    modules[mod] = raw
      .split('\n')
      .filter((l) => l.startsWith('//!'))
      .map((l) => l.slice(3).trim())
      .join(' ');
    const parsed = parseGlslItems(raw, mod);
    byModule.set(mod, parsed);
    for (const item of parsed) {
      items.push(item);
      const list = byName.get(item.name);
      if (list) list.push(item);
      else byName.set(item.name, [item]);
    }
  }

  for (const item of items) {
    const stripped = stripGlslComments(item.code);
    const deps = new Set<string>();
    for (const m of stripped.matchAll(GLSL_IDENT_RE)) {
      const id = m[0];
      if (id === item.name || GLSL_KEYWORDS.has(id)) continue;
      if (byName.has(id)) deps.add(id);
    }
    item.deps = [...deps].sort();
  }

  const lib: ShaderLibrary = {
    dir: resolved,
    modules,
    items,
    byName,
    byModule,
    catalog: () =>
      items.map(({ name, module, kind, signature, summary, uses, deps }) => ({
        name,
        module,
        kind,
        signature,
        summary,
        uses: [...uses],
        deps: [...deps],
      })),
  };

  libraryCache.set(resolved, lib);
  return lib;
}

/** 按关键词检索离线 GLSL 片段库（匹配函数名、模块名、说明或 @use 标签）。 */
export function searchShaderLibrary(query: string, libDir?: string): ShaderLibCatalogEntry[] {
  const lib = loadShaderLibrary(libDir);
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (terms.length === 0) return lib.catalog();
  return lib.catalog().filter((entry) => {
    const hay = `${entry.name} ${entry.module} ${entry.summary} ${entry.uses.join(' ')}`.toLowerCase();
    return terms.every((term) => hay.includes(term));
  });
}
