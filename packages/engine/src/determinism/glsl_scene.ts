/**
 * 镜头级 GLSL 着色器提取与静态扫描：
 * - 自动从镜头 HTML/JS/MJS/GLSL 源码中抽取 Three.js ShaderMaterial、RawShaderMaterial、
 *   gl.shaderSource、`/* glsl *\/` 模板字面量与 `<script type="x-shader/...">`；
 * - 检测 JS 侧将 `Date.now` / `performance.now` / `Math.random` 喂给 shader uniform 的非确定性模式；
 * - 跳过第三方库目录（与 determinism.scan 使用同一份 vendored 判定）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { compareBytes } from '../gojson';
import {
  checkGlslSource,
  type GlslContext,
  type GlslIssue,
  type GlslStage,
  inferGlslStage,
  lineAtOffset,
  snippetAtLine,
} from './glsl_check';
import { goExt } from './gostd';
import { vendored } from './match';
import { findEntries } from './report';
import { AllowMarker } from './rules';
import { scan } from './scan';

export interface GlslSceneReport {
  ok: boolean;
  files: string[];
  shaders_checked: number;
  errors: GlslIssue[];
  warnings: GlslIssue[];
}

export interface GlslSceneOptions {
  files?: readonly string[];
}

export interface ExtractedShader {
  source: string;
  line: number;
  stage: GlslStage;
  context: GlslContext;
  hasInterpolation: boolean;
}

const NONDET_EXPR_SRC = '(?:Date\\.now\\s*\\(|performance\\.now\\s*\\(|new\\s+Date\\s*\\(\\s*\\)|Math\\.random\\s*\\()';
const NONDET_UNIFORM_RES = [
  new RegExp(`\\buniforms(?:\\.[A-Za-z_$][\\w$]*|\\[['"][^'"]+['"]\\])\\.value\\s*=[^;\\n]*${NONDET_EXPR_SRC}`),
  new RegExp(`\\buniform[1-4][fi]v?\\s*\\([^\\n;]*${NONDET_EXPR_SRC}`),
  new RegExp(`\\.setTime\\s*\\([^\\n;]*${NONDET_EXPR_SRC}`),
  new RegExp(`\\b(?:uTime|u_time|iTime|uSeed|u_seed)\\s*:\\s*\\{[^}\\n]*value\\s*:[^}\\n]*${NONDET_EXPR_SRC}`),
];

export function extractShadersFromText(raw: string, ext: string): ExtractedShader[] {
  const out: ExtractedShader[] = [];
  if (ext === '.glsl' || ext === '.vert' || ext === '.frag') {
    const stage: GlslStage = ext === '.vert' ? 'vertex' : ext === '.frag' ? 'fragment' : inferGlslStage(raw);
    out.push({ source: raw, line: 1, stage, context: 'raw', hasInterpolation: false });
    return out;
  }

  const seenRanges: Array<[number, number]> = [];
  const overlaps = (start: number, end: number) => seenRanges.some(([s, e]) => start < e && end > s);

  if (ext === '.html' || ext === '.htm') {
    const tagRe = /<script\b([^>]*type\s*=\s*["']x-shader\/x-(vertex|fragment)["'][^>]*)>([\s\S]*?)<\/script>/gi;
    for (const m of raw.matchAll(tagRe)) {
      const start = m.index! + m[0].indexOf('>') + 1;
      const end = start + m[3]!.length;
      if (overlaps(start, end)) continue;
      seenRanges.push([start, end]);
      out.push({
        source: m[3]!,
        line: lineAtOffset(raw, start),
        stage: m[2]!.toLowerCase() === 'vertex' ? 'vertex' : 'fragment',
        context: 'raw',
        hasInterpolation: false,
      });
    }
  }

  const propRe = /\b(vertexShader|fragmentShader)\s*:\s*(?:\/\*[\s\S]*?\*\/\s*)?`((?:\\[\s\S]|[^`])*)`/g;
  for (const m of raw.matchAll(propRe)) {
    const bodyStart = m.index! + m[0].indexOf('`') + 1;
    const bodyEnd = bodyStart + m[2]!.length;
    if (overlaps(bodyStart, bodyEnd)) continue;
    seenRanges.push([bodyStart, bodyEnd]);
    const before = raw.slice(Math.max(0, m.index! - 600), m.index!);
    const rawIdx = before.lastIndexOf('RawShaderMaterial');
    const shaderIdx = before.lastIndexOf('ShaderMaterial');
    const context: GlslContext = rawIdx > shaderIdx ? 'raw' : 'three';
    out.push({
      source: m[2]!,
      line: lineAtOffset(raw, bodyStart),
      stage: m[1] === 'vertexShader' ? 'vertex' : 'fragment',
      context,
      hasInterpolation: m[2]!.includes('${'),
    });
  }

  const glSrcRe = /\.shaderSource\s*\([^,]+,\s*(?:\/\*[\s\S]*?\*\/\s*)?`((?:\\[\s\S]|[^`])*)`\s*\)/g;
  for (const m of raw.matchAll(glSrcRe)) {
    const bodyStart = m.index! + m[0].indexOf('`') + 1;
    const bodyEnd = bodyStart + m[1]!.length;
    if (overlaps(bodyStart, bodyEnd)) continue;
    seenRanges.push([bodyStart, bodyEnd]);
    out.push({
      source: m[1]!,
      line: lineAtOffset(raw, bodyStart),
      stage: inferGlslStage(m[1]!),
      context: 'raw',
      hasInterpolation: m[1]!.includes('${'),
    });
  }

  const tagGlslRe = /\/\*\s*glsl\s*\*\/\s*`((?:\\[\s\S]|[^`])*)`/gi;
  for (const m of raw.matchAll(tagGlslRe)) {
    const bodyStart = m.index! + m[0].indexOf('`') + 1;
    const bodyEnd = bodyStart + m[1]!.length;
    if (overlaps(bodyStart, bodyEnd)) continue;
    const src = m[1]!;
    if (!/\bvoid\s+main\b|\bgl_Position\b|\bgl_FragColor\b/.test(src)) continue;
    seenRanges.push([bodyStart, bodyEnd]);
    out.push({
      source: src,
      line: lineAtOffset(raw, bodyStart),
      stage: inferGlslStage(src),
      context: 'three',
      hasInterpolation: src.includes('${'),
    });
  }

  return out;
}

function checkNondeterministicUniforms(raw: string, rel: string, out: GlslIssue[]): void {
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.includes(AllowMarker)) continue;
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    if (NONDET_UNIFORM_RES.some((re) => re.test(line))) {
      out.push({
        file: rel,
        line: i + 1,
        rule: 'glsl-nondeterministic-uniform',
        severity: 'error',
        message:
          '向着色器 uniform 传入了非确定性时钟/随机数（Date.now / performance.now / Math.random）；请改用 hf-seek 时间与固定种子',
        snippet: snippetAtLine(lines, i + 1),
      });
    }
  }
}

/** 扫描整个镜头目录内的全部 GLSL 着色器与 uniform 绑定。 */
export function checkSceneGlsl(dir: string, options: GlslSceneOptions = {}): GlslSceneReport {
  const root = path.resolve(dir);
  const files = options.files
    ? [...options.files].sort(compareBytes)
    : findEntries(root).length > 0
      ? scan(root).files
      : [];

  const errors: GlslIssue[] = [];
  const warnings: GlslIssue[] = [];
  let shadersChecked = 0;

  for (const rel of files) {
    const ext = goExt(rel).toLowerCase();
    if (!['.html', '.htm', '.js', '.mjs', '.cjs', '.glsl', '.vert', '.frag'].includes(ext)) continue;
    const full = path.join(root, rel);
    let raw = '';
    try {
      raw = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    if ((ext === '.js' || ext === '.mjs' || ext === '.cjs') && vendored(rel, raw)) continue;

    if (ext !== '.glsl' && ext !== '.vert' && ext !== '.frag') {
      checkNondeterministicUniforms(raw, rel, errors);
    }

    const extracted = extractShadersFromText(raw, ext);
    for (const sh of extracted) {
      shadersChecked++;
      const found = checkGlslSource(sh.source, {
        file: rel,
        lineOffset: sh.line,
        stage: sh.stage,
        context: sh.context,
        hasInterpolation: sh.hasInterpolation,
      });
      for (const issue of found) {
        if (issue.severity === 'error') errors.push(issue);
        else warnings.push(issue);
      }
    }
  }

  return { ok: errors.length === 0, files, shaders_checked: shadersChecked, errors, warnings };
}
