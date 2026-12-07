/**
 * 渲染前静态单份 GLSL 着色器检查器（纯 TypeScript，<50ms，零 GPU 依赖，独立于 rules.ts）。
 *
 * 在启动无头 Chromium 前拦截 Agent 编写 GLSL 时最高频的编译错误：
 * - 括号/花括号/方括号不匹配（glsl-unbalanced-delimiters）
 * - 原生 WebGL / RawShaderMaterial 片元着色器缺失 precision 限定符（glsl-missing-precision）
 * - 缺失 void main() 入口（glsl-missing-main）
 * - 片元着色器未写入 gl_FragColor / gl_FragData / out 变量（glsl-missing-frag-output）
 * - 顶层重复函数签名或重复 uniform/varying/in/out/const 定义（glsl-duplicate-symbol）
 * - 使用了未声明的标准 uniform / varying（glsl-undeclared-symbol）
 * - smoothstep(a, b, x) 字面量边值满足 a >= b（glsl-invalid-smoothstep）
 * - 未打包的 #include <shader-lib/...> 指令残留（glsl-unresolved-include）
 */
import { parseGlslItems, stripGlslComments } from './glsl_library';
import { goTrimSpace } from './gostd';

export type GlslStage = 'vertex' | 'fragment' | 'unknown';
export type GlslContext = 'three' | 'raw';

export interface GlslIssue {
  file: string;
  line: number;
  rule: string;
  severity: 'error' | 'warn';
  message: string;
  snippet: string;
}

export interface GlslCheckOptions {
  file?: string;
  lineOffset?: number;
  stage?: GlslStage;
  context?: GlslContext;
  /** 是否要求完整可执行着色器（检查 main() 与片元输出；默认 true）。 */
  complete?: boolean;
  /** 源码内含 JS 模板插值 `${...}` 时放宽无法静态判定的符号声明检查。 */
  hasInterpolation?: boolean;
}

const STANDARD_UNIFORMS = new Set([
  'uTime',
  'u_time',
  'iTime',
  'uResolution',
  'u_resolution',
  'iResolution',
  'uMouse',
  'u_mouse',
  'uTexture',
  'u_texture',
  'uColor',
  'u_color',
  'uProgress',
  'u_progress',
  'uOpacity',
  'u_opacity',
  'uSeed',
  'u_seed',
  'uLightDir',
]);

const STANDARD_VARYINGS = new Set([
  'vUv',
  'v_uv',
  'vNormal',
  'v_normal',
  'vPosition',
  'vWorldPos',
  'vViewPos',
  'vViewNormal',
  'vColor',
  'vLocalPos',
  'vAo',
]);

const GLSL_TYPES =
  '(?:float|int|uint|bool|vec[234]|ivec[234]|uvec[234]|bvec[234]|mat[234](?:x[234])?|sampler(?:2D|Cube|3D|2DArray|2DShadow))';
const DECL_STORAGE_RE = new RegExp(
  `^\\s*(?:layout\\s*\\([^)]*\\)\\s*)?(?:flat\\s+|smooth\\s+|centroid\\s+)?(uniform|varying|attribute|in|out|const)\\s+(?:(?:highp|mediump|lowp)\\s+)?${GLSL_TYPES}\\s+([^;]+);`,
);
const LOCAL_DECL_RE = new RegExp(`\\b(?:(?:highp|mediump|lowp|const)\\s+)?${GLSL_TYPES}\\s+([A-Za-z_]\\w*)`, 'g');
const PARAM_DECL_RE = new RegExp(
  `\\b(?:(?:in|out|inout|const|highp|mediump|lowp)\\s+)*${GLSL_TYPES}\\s+([A-Za-z_]\\w*)`,
  'g',
);
const PRECISION_FLOAT_RE = /\bprecision\s+(?:highp|mediump|lowp)\s+float\s*;/;
const VERSION_300_RE = /^\s*#\s*version\s+300\s+es\b/m;
const MAIN_FN_RE = /\bvoid\s+main\s*\(\s*(?:void\s*)?\)\s*\{/;
const MAIN_IMAGE_RE = /\bvoid\s+mainImage\s*\(/;
const SMOOTHSTEP_LIT_RE =
  /\bsmoothstep\s*\(\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)[fF]?\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)[fF]?\s*,/g;
const SHADER_LIB_INCLUDE_RE = /^\s*#\s*include\s+[<"]((?:\.?\/)?shader-lib\/[^>"]+|[^>"]+\.glsl)[>"]/gm;

export function lineAtOffset(text: string, offset: number): number {
  let line = 1;
  const lim = Math.min(offset, text.length);
  for (let i = 0; i < lim; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

export function snippetAtLine(lines: string[], lineOneBased: number): string {
  const raw = goTrimSpace(lines[Math.max(0, Math.min(lines.length - 1, lineOneBased - 1))] ?? '');
  return raw.length > 120 ? raw.slice(0, 120) + '…' : raw;
}

export function inferGlslStage(code: string): GlslStage {
  if (/\bgl_Position\b/.test(code)) return 'vertex';
  if (/\bgl_FragColor\b|\bgl_FragData\b|\bgl_FragCoord\b|\bmainImage\b/.test(code)) return 'fragment';
  if (/^\s*(?:layout\s*\([^)]*\)\s*)?out\s+vec4\s+/m.test(code)) return 'fragment';
  return 'unknown';
}

function checkDelimiters(code: string, rawLines: string[], file: string, lineOffset: number, out: GlslIssue[]): void {
  const stack: Array<{ ch: string; offset: number }> = [];
  const pairs: Record<string, string> = { '{': '}', '(': ')', '[': ']' };
  const expectedOpen: Record<string, string> = { '}': '{', ')': '(', ']': '[' };
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push({ ch, offset: i });
    } else if (ch === '}' || ch === ')' || ch === ']') {
      const top = stack.pop();
      if (!top || top.ch !== expectedOpen[ch]) {
        const l = lineAtOffset(code, i);
        out.push({
          file,
          line: lineOffset + l - 1,
          rule: 'glsl-unbalanced-delimiters',
          severity: 'error',
          message: top
            ? `GLSL 括号不匹配：期望 "${pairs[top.ch]}"，实际遇到 "${ch}"`
            : `GLSL 出现多余的闭合符号 "${ch}"`,
          snippet: snippetAtLine(rawLines, l),
        });
        return;
      }
    }
  }
  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1]!;
    const l = lineAtOffset(code, unclosed.offset);
    out.push({
      file,
      line: lineOffset + l - 1,
      rule: 'glsl-unbalanced-delimiters',
      severity: 'error',
      message: `GLSL 存在未闭合的 "${unclosed.ch}"`,
      snippet: snippetAtLine(rawLines, l),
    });
  }
}

function parseDeclaredNames(declList: string): string[] {
  const names: string[] = [];
  for (const part of declList.split(',')) {
    const cleaned = part.replace(/=[\s\S]*$/, '').trim();
    const m = /^([A-Za-z_]\w*)/.exec(cleaned);
    if (m) names.push(m[1]!);
  }
  return names;
}

/** 静态检查单份 GLSL 源码，返回全部错误与警告。 */
export function checkGlslSource(source: string, opts: GlslCheckOptions = {}): GlslIssue[] {
  const file = opts.file ?? '<inline.glsl>';
  const lineOffset = opts.lineOffset ?? 1;
  const stage = opts.stage ?? inferGlslStage(source);
  const context = opts.context ?? 'raw';
  const complete = opts.complete !== false;
  const hasInterpolation = Boolean(opts.hasInterpolation);

  const rawLines = source.split('\n');
  const code = stripGlslComments(source);
  const issues: GlslIssue[] = [];

  checkDelimiters(code, rawLines, file, lineOffset, issues);

  for (const m of code.matchAll(SHADER_LIB_INCLUDE_RE)) {
    const l = lineAtOffset(code, m.index!);
    issues.push({
      file,
      line: lineOffset + l - 1,
      rule: 'glsl-unresolved-include',
      severity: 'error',
      message: `着色器包含未内联打包的 #include <${m[1]!}>，请先经 bundleGlsl() 展开依赖`,
      snippet: snippetAtLine(rawLines, l),
    });
  }

  if (stage === 'fragment' && context === 'raw' && !PRECISION_FLOAT_RE.test(code)) {
    issues.push({
      file,
      line: lineOffset,
      rule: 'glsl-missing-precision',
      severity: 'error',
      message: 'WebGL 片元着色器缺少浮点精度声明（例如 precision highp float;）',
      snippet: snippetAtLine(rawLines, 1),
    });
  }

  const declared = new Set<string>();
  const seenTopVar = new Set<string>();
  const fragOutVars = new Set<string>();
  const codeLines = code.split('\n');
  let braceDepth = 0;
  let condDepth = 0;

  for (let idx = 0; idx < codeLines.length; idx++) {
    const line = codeLines[idx]!;
    const dir = /^\s*#\s*(\w+)/.exec(line);
    if (dir) {
      const w = dir[1]!;
      if (w === 'if' || w === 'ifdef' || w === 'ifndef') condDepth++;
      else if (w === 'endif' && condDepth > 0) condDepth--;
      else if (w === 'define') {
        const dm = /^\s*#\s*define\s+([A-Za-z_]\w*)/.exec(line);
        if (dm) declared.add(dm[1]!);
      }
      continue;
    }

    if (braceDepth === 0) {
      const dm = DECL_STORAGE_RE.exec(line);
      if (dm) {
        const storage = dm[1]!;
        for (const name of parseDeclaredNames(dm[2]!)) {
          declared.add(name);
          if (storage === 'out') fragOutVars.add(name);
          if (condDepth === 0) {
            if (seenTopVar.has(name)) {
              issues.push({
                file,
                line: lineOffset + idx,
                rule: 'glsl-duplicate-symbol',
                severity: 'error',
                message: `GLSL 重复声明了顶层符号 "${name}"`,
                snippet: snippetAtLine(rawLines, idx + 1),
              });
            } else {
              seenTopVar.add(name);
            }
          }
        }
      }
    }

    for (let k = 0; k < line.length; k++) {
      if (line[k] === '{') braceDepth++;
      else if (line[k] === '}' && braceDepth > 0) braceDepth--;
    }
  }

  const fnKeys = new Set<string>();
  for (const item of parseGlslItems(source, 'common')) {
    declared.add(item.name);
    if (item.kind === 'fn') {
      if (fnKeys.has(item.key)) {
        const at = code.indexOf(item.name);
        const l = at >= 0 ? lineAtOffset(code, at) : 1;
        issues.push({
          file,
          line: lineOffset + l - 1,
          rule: 'glsl-duplicate-symbol',
          severity: 'error',
          message: `GLSL 重复定义了函数 "${item.key}"`,
          snippet: snippetAtLine(rawLines, l),
        });
      } else {
        fnKeys.add(item.key);
      }
    }
  }

  if (complete) {
    const hasMain = MAIN_FN_RE.test(code) || MAIN_IMAGE_RE.test(code);
    if (!hasMain) {
      issues.push({
        file,
        line: lineOffset,
        rule: 'glsl-missing-main',
        severity: 'error',
        message: 'GLSL 着色器缺少 void main() 入口函数',
        snippet: snippetAtLine(rawLines, 1),
      });
    } else if (stage === 'fragment' && !MAIN_IMAGE_RE.test(code)) {
      const isEs3 = VERSION_300_RE.test(code);
      const writesFragColor = /\bgl_FragColor\s*=|\bgl_FragData\s*\[/.test(code);
      const writesOutVar = [...fragOutVars].some((v) => new RegExp(`\\b${v}(?:\\.[rgbaxyzw]+)?\\s*=`).test(code));
      const hasDiscardOnly = /\bdiscard\s*;/.test(code);
      if (
        (isEs3 && !writesOutVar && !hasDiscardOnly) ||
        (!isEs3 && !writesFragColor && !writesOutVar && !hasDiscardOnly)
      ) {
        issues.push({
          file,
          line: lineOffset,
          rule: 'glsl-missing-frag-output',
          severity: 'error',
          message: isEs3
            ? 'GLSL ES 3.00 片元着色器未向声明的 out vec4 输出变量写入颜色'
            : '片元着色器未写入 gl_FragColor（或 out 颜色变量）',
          snippet: snippetAtLine(rawLines, 1),
        });
      }
    }
  }

  if (!hasInterpolation) {
    for (const m of code.matchAll(LOCAL_DECL_RE)) declared.add(m[1]!);
    for (const m of code.matchAll(PARAM_DECL_RE)) declared.add(m[1]!);
    const reportedUndef = new Set<string>();
    for (const m of code.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
      const name = m[1]!;
      if (declared.has(name) || reportedUndef.has(name)) continue;
      if (!STANDARD_UNIFORMS.has(name) && !STANDARD_VARYINGS.has(name)) continue;
      const idx = m.index!;
      if (idx > 0 && code[idx - 1] === '.') continue;
      reportedUndef.add(name);
      const l = lineAtOffset(code, idx);
      const kind = STANDARD_UNIFORMS.has(name) ? 'uniform' : 'varying / in';
      issues.push({
        file,
        line: lineOffset + l - 1,
        rule: 'glsl-undeclared-symbol',
        severity: 'error',
        message: `GLSL 使用了未声明的标准 ${kind} 变量 "${name}"`,
        snippet: snippetAtLine(rawLines, l),
      });
    }
  }

  for (const m of code.matchAll(SMOOTHSTEP_LIT_RE)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a >= b) {
      const l = lineAtOffset(code, m.index!);
      issues.push({
        file,
        line: lineOffset + l - 1,
        rule: 'glsl-invalid-smoothstep',
        severity: 'error',
        message: `smoothstep 边界非法（${m[1]} >= ${m[2]}），GLSL 规范要求 edge0 < edge1`,
        snippet: snippetAtLine(rawLines, l),
      });
    }
  }

  return issues;
}

/** 将单条 GLSL 静态检查问题格式化为面向渲染器与 CLI 的可读说明。 */
export function formatGlslIssue(issue: GlslIssue): string {
  return `GLSL 静态检查：${issue.file}:${issue.line} [${issue.rule}] ${issue.message}${issue.snippet ? `：${issue.snippet}` : ''}`;
}
