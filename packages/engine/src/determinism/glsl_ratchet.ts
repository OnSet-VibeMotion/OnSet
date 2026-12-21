/**
 * GLSL 公共辅助函数去重棘轮守卫（Shader Ratchet，灵感源自 Apache-2.0 SunneV/Eteru-ThreeJS-VFX/ratchet.json）。
 *
 * 结合 Wave 4-C 的离线 `assets/runtime/shader-lib/`，扫描内置风格插件与 `assets/runtime/onset-fx/`
 * 中的自定义 GLSL 源码：
 * 1) 拦截重复拷贝公共 hash / noise / fbm / sRGB / tone-map / bayer / toon / fog 辅助函数；
 * 2) 拦截跨文件逐字重复粘贴的自定义 GLSL 辅助函数体；
 * 3) 对照棘轮基线 `shader-ratchet.json`：历史存量只允许减少、绝不允许增加，所有新增文件必须严格 0 违规。
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetsBase } from '../assets';
import { compareBytes } from '../gojson';
import { lineAtOffset } from './glsl_check';
import { defaultShaderLibDir, loadShaderLibrary, parseGlslItems, stripGlslComments } from './glsl_library';
import { type ExtractedShader, extractShadersFromText } from './glsl_scene';
import { goExt } from './gostd';
import { vendored } from './match';
import rawBaseline from './shader-ratchet.json';

export interface ShaderRatchetViolation {
  file: string;
  line: number;
  symbol: string;
  signature: string;
  canonicalTarget: string;
  reason: 'shader-lib-duplicate' | 'cross-file-duplicate';
}

export interface ShaderRatchetBaseline {
  schema_version: number;
  description: string;
  maxTotalViolations: number;
  maxCrossFileDuplicates: number;
  allowedByFile: Record<string, number>;
}

export interface ShaderRatchetScanResult {
  filesScanned: number;
  shadersScanned: number;
  totalViolations: number;
  crossFileDuplicates: number;
  countsByFile: Record<string, number>;
  violations: ShaderRatchetViolation[];
}

export interface ShaderRatchetReport extends ShaderRatchetScanResult {
  ok: boolean;
  regressions: string[];
}

export interface ShaderRatchetOptions {
  rootDir?: string;
  scanDirs?: readonly string[];
  libDir?: string;
}

/** 已知会被重复手写的 GLSL 工具别名 → 对应的公共 shader-lib 规范复用目标。 */
export const SHADER_RATCHET_ALIASES: Readonly<Record<string, string>> = {
  hash11: 'shader-lib/hash#hash12',
  hash21: 'shader-lib/hash#hash12',
  hash31: 'shader-lib/hash#hash33',
  hash3: 'shader-lib/hash#hash33',
  snoise: 'shader-lib/noise#simplexNoise2',
  noise2: 'shader-lib/noise#simplexNoise2',
  noise3: 'shader-lib/noise#simplexNoise3',
  valueNoise: 'shader-lib/noise#simplexNoise2',
  fbm: 'shader-lib/noise#fbm2',
  linearToSrgb: 'shader-lib/common#linearToSRGB',
  softToneMap: 'shader-lib/common#acesFilm',
  acesToneMap: 'shader-lib/common#acesFilm',
  toneMapACES: 'shader-lib/common#acesFilm',
};

const SHADER_FILE_EXTS = new Set(['.js', '.mjs', '.cjs', '.html', '.htm', '.glsl', '.vert', '.frag']);
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'three', 'shader-lib']);
const MAX_SCAN_FILE_BYTES = 256 * 1024;

function walkCandidateFiles(rootDir: string, scanDirs: readonly string[]): string[] {
  const out: string[] = [];
  const visit = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) visit(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SHADER_FILE_EXTS.has(goExt(entry.name).toLowerCase())) continue;
      out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  };
  for (const rel of scanDirs) visit(path.join(rootDir, rel));
  return out.sort(compareBytes);
}

function normalizeHelperBody(code: string): string {
  return stripGlslComments(code).replace(/\s+/g, ' ').trim();
}

function buildCanonicalLookup(libDir: string): Map<string, string> {
  const map = new Map<string, string>(Object.entries(SHADER_RATCHET_ALIASES));
  const lib = loadShaderLibrary(libDir);
  for (const item of lib.items) {
    if (item.kind === 'fn') {
      map.set(item.name, `shader-lib/${item.module}#${item.name}`);
    }
  }
  return map;
}

function extractShadersForRatchet(raw: string, ext: string): ExtractedShader[] {
  const base = extractShadersFromText(raw, ext);
  if (ext === '.glsl' || ext === '.vert' || ext === '.frag') return base;

  const seenLines = new Set(base.map((s) => s.line));
  const tagGlslRe = /\/\*\s*glsl\s*\*\/\s*`((?:\\[\s\S]|[^`])*)`/gi;
  for (const m of raw.matchAll(tagGlslRe)) {
    const bodyStart = m.index! + m[0].indexOf('`') + 1;
    const line = lineAtOffset(raw, bodyStart);
    if (seenLines.has(line)) continue;
    const src = m[1]!;
    if (parseGlslItems(src, 'common').some((it) => it.kind === 'fn')) {
      seenLines.add(line);
      base.push({
        source: src,
        line,
        stage: 'unknown',
        context: 'three',
        hasInterpolation: src.includes('${'),
      });
    }
  }
  return base;
}

/** 扫描指定目录中的自定义 GLSL 着色器，统计重复定义的公共辅助函数与跨文件重复片段。 */
export function scanShaderRatchet(options: ShaderRatchetOptions = {}): ShaderRatchetScanResult {
  const rootDir = path.resolve(options.rootDir ?? assetsBase());
  const scanDirs = options.scanDirs ?? ['assets/runtime/onset-fx', 'assets/plugins'];
  const libDir = options.libDir ?? defaultShaderLibDir();
  const canonicalByName = buildCanonicalLookup(libDir);
  const files = walkCandidateFiles(rootDir, scanDirs);

  const violations: ShaderRatchetViolation[] = [];
  const countsByFile: Record<string, number> = {};
  const seenBodies = new Map<string, { file: string; symbol: string }>();
  let filesScanned = 0;
  let shadersScanned = 0;
  let crossFileDuplicates = 0;

  for (const rel of files) {
    const full = path.join(rootDir, rel);
    const stat = fs.statSync(full);
    if (stat.size > MAX_SCAN_FILE_BYTES) continue;
    const raw = fs.readFileSync(full, 'utf8');
    const ext = goExt(rel).toLowerCase();
    if ((ext === '.js' || ext === '.mjs' || ext === '.cjs') && vendored(rel, raw)) continue;

    filesScanned++;
    const shaders = extractShadersForRatchet(raw, ext);
    for (const sh of shaders) {
      shadersScanned++;
      const items = parseGlslItems(sh.source, 'common');
      for (const item of items) {
        if (item.kind !== 'fn' || item.name === 'main' || item.name === 'mainImage') continue;
        const canonical = canonicalByName.get(item.name);
        if (canonical) {
          violations.push({
            file: rel,
            line: sh.line,
            symbol: item.name,
            signature: item.signature,
            canonicalTarget: canonical,
            reason: 'shader-lib-duplicate',
          });
          countsByFile[rel] = (countsByFile[rel] ?? 0) + 1;
          continue;
        }
        const normBody = normalizeHelperBody(item.code);
        if (normBody.length >= 80) {
          const prior = seenBodies.get(normBody);
          if (prior && prior.file !== rel) {
            crossFileDuplicates++;
            violations.push({
              file: rel,
              line: sh.line,
              symbol: item.name,
              signature: item.signature,
              canonicalTarget: `${prior.file}#${prior.symbol}`,
              reason: 'cross-file-duplicate',
            });
            countsByFile[rel] = (countsByFile[rel] ?? 0) + 1;
          } else if (!prior) {
            seenBodies.set(normBody, { file: rel, symbol: item.name });
          }
        }
      }
    }
  }

  return {
    filesScanned,
    shadersScanned,
    totalViolations: violations.length,
    crossFileDuplicates,
    countsByFile,
    violations,
  };
}

/** 加载仓库提交的默认 GLSL 去重棘轮基线（shader-ratchet.json）。 */
export function loadShaderRatchetBaseline(): ShaderRatchetBaseline {
  const base = rawBaseline as ShaderRatchetBaseline;
  return {
    ...base,
    allowedByFile: { ...base.allowedByFile },
  };
}

/** 对照棘轮基线校验仓库 GLSL 重复度：禁止任何存量回升或新增文件引入重复辅助实现。 */
export function checkShaderRatchet(
  baseline: ShaderRatchetBaseline = loadShaderRatchetBaseline(),
  options: ShaderRatchetOptions = {},
): ShaderRatchetReport {
  const scan = scanShaderRatchet(options);
  const regressions: string[] = [];

  if (scan.totalViolations > baseline.maxTotalViolations) {
    regressions.push(
      `GLSL 重复辅助函数总数超出棘轮上限：当前 ${scan.totalViolations} > 基线 ${baseline.maxTotalViolations}（请优先复用 assets/runtime/shader-lib/）`,
    );
  }
  if (scan.crossFileDuplicates > baseline.maxCrossFileDuplicates) {
    regressions.push(
      `跨文件重复 GLSL 辅助片段超出棘轮上限：当前 ${scan.crossFileDuplicates} > 基线 ${baseline.maxCrossFileDuplicates}`,
    );
  }

  for (const [file, count] of Object.entries(scan.countsByFile).sort(([a], [b]) => compareBytes(a, b))) {
    const allowed = baseline.allowedByFile[file] ?? 0;
    if (count > allowed) {
      const details = scan.violations
        .filter((v) => v.file === file)
        .map((v) => `${v.symbol} → 复用 ${v.canonicalTarget}`)
        .join('；');
      regressions.push(`文件 ${file} 的 GLSL 重复辅助数超出棘轮基线（当前 ${count} > 允许 ${allowed}）：${details}`);
    }
  }

  return {
    ...scan,
    ok: regressions.length === 0,
    regressions,
  };
}
