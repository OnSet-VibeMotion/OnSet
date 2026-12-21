/**
 * 免浏览器 3D 空间静态预检（spatial-lint）的类型定义、脚本提取、依赖展开与词法剥离工具。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as determinism from '../determinism';

export const SpatialLintSchemaVersion = 1;
export const SpatialLintIgnoreMarker = 'spatial-lint-ignore';

export type SpatialLintSeverity = 'error' | 'warn';

export interface SpatialLintDiagnostic {
  rule: string;
  severity: SpatialLintSeverity;
  file: string;
  line: number;
  message: string;
  snippet?: string;
  suggestion: string;
}

export interface SpatialLintMetrics {
  primitive_count: number;
  custom_geometry_count: number;
  group_count: number;
  material_variety: number;
  light_count: number;
  has_camera: boolean;
  has_ground_anchor: boolean;
  primitive_ratio: number;
}

export interface SpatialLintReport {
  schema_version: number;
  target: string;
  is_three_scene: boolean;
  ok: boolean;
  elapsed_ms: number;
  files_checked: string[];
  metrics: SpatialLintMetrics;
  errors: SpatialLintDiagnostic[];
  warnings: SpatialLintDiagnostic[];
  diagnostics: SpatialLintDiagnostic[];
}

export interface SpatialLintOptions {
  /** 触发原始几何汤警告的最少裸几何体数量，默认 6。 */
  primitiveSoupWarnCount?: number;
  /** 触发原始几何汤阻断的最少裸几何体数量（且无分组/材质单一），默认 10。 */
  primitiveSoupErrorCount?: number;
}

export interface ExtractedScript {
  file: string;
  rawLines: string[];
  codeWithStrings: string;
  codeOnly: string;
}

export const THREE_DETECT_RE =
  /\bTHREE\s*\.\s*(?:Scene|WebGLRenderer|PerspectiveCamera|OrthographicCamera|Mesh|BoxGeometry|SphereGeometry)\b|from\s+['"][^'"]*three(?:\.module)?(?:\.js)?['"]|\bnew\s+(?:PerspectiveCamera|OrthographicCamera|WebGLRenderer)\s*\(/;
export const PRIMITIVE_GEO_RE =
  /\bnew\s+(?:THREE\s*\.\s*)?(?:Box|Sphere|Cylinder|Cone|Plane|Torus|TorusKnot|Circle|Ring|Dodecahedron|Icosahedron|Octahedron|Tetrahedron|Capsule)(?:Buffer)?Geometry\s*\(/g;
export const CUSTOM_GEO_RE =
  /\b(?:GLTFLoader|OBJLoader|FBXLoader|STLLoader|ColladaLoader|ExtrudeGeometry|LatheGeometry|TubeGeometry|ShapeGeometry|TextGeometry|InstancedMesh)\b|\.setAttribute\s*\(\s*['"]position['"]/g;
export const GROUP_RE = /\bnew\s+(?:THREE\s*\.\s*)?Group\s*\(/g;
export const LIT_MATERIAL_RE =
  /\bnew\s+(?:THREE\s*\.\s*)?(?:MeshStandardMaterial|MeshPhysicalMaterial|MeshLambertMaterial|MeshPhongMaterial|MeshToonMaterial)\s*\(/g;
export const ALL_MATERIAL_RE =
  /\bnew\s+(?:THREE\s*\.\s*)?(?:MeshStandardMaterial|MeshPhysicalMaterial|MeshLambertMaterial|MeshPhongMaterial|MeshToonMaterial|MeshBasicMaterial|MeshMatcapMaterial|ShaderMaterial|RawShaderMaterial|PointsMaterial|LineBasicMaterial)\s*\(/g;
export const LIGHT_OR_ENV_RE =
  /\bnew\s+(?:THREE\s*\.\s*)?(?:AmbientLight|DirectionalLight|PointLight|SpotLight|HemisphereLight|RectAreaLight|LightProbe|PMREMGenerator|RoomEnvironment|RGBELoader|EXRLoader)\b|\.\s*environment\s*=/g;
export const GROUND_ANCHOR_RE =
  /\b(?:GridHelper|AxesHelper|PolarGridHelper|ShadowMaterial|ContactShadows)\b|\breceiveShadow\s*=\s*true\b|\b(?:ground|floor|stage|pedestal|terrain|backdrop|table|platform|plinth)\b/i;
export const CAMERA_CTOR_RE = /\bnew\s+(?:THREE\s*\.\s*)?(PerspectiveCamera|OrthographicCamera)\s*\(([^)]*)\)/g;
export const POS_SET_RE = /([A-Za-z_$][\w$.]*)\.position\.set\s*\(\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*([^)]+)\s*\)/g;
export const LOOK_AT_RE = /([A-Za-z_$][\w$.]*)\.lookAt\s*\(\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*([^)]+)\s*\)/g;
export const POS_AXIS_RE = /([A-Za-z_$][\w$.]*)\.position\.([xyz])\s*=\s*([^;\n,)]+)/g;
export const NAN_LITERAL_RE = /\.(?:position|rotation|scale|lookAt|fov|near|far)\b[^\n;]*\b(?:NaN|Infinity)\b/g;
export const RANDOM_RE = /\bMath\s*\.\s*random\s*\(\s*\)/g;
export const UNBOUNDED_LOOP_RE = /\b(?:while\s*\(\s*(?:true|1)\s*\)|for\s*\(\s*;\s*;\s*\))\s*\{/g;
export const RAF_RE = /\brequestAnimationFrame\s*\(/g;
export const EXTERNAL_NET_RE =
  /\b(?:fetch|WebSocket|EventSource)\s*\(\s*['"]https?:\/\/|\.\s*load\s*\(\s*['"]https?:\/\//g;

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'new',
  'else',
  'do',
  'yield',
  'await',
]);
const REGEX_PRECEDING_PUNCT = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '!',
  '&',
  '|',
  '?',
  '+',
  '-',
  '*',
  '%',
  '^',
  '~',
  '<',
  '>',
]);

/** 剥离 JS 注释与正则字面量并保留换行以维持精确行号；可选同时清空字符串内容。 */
export function stripJs(source: string, stripStrings: boolean): string {
  const out: string[] = [];
  let i = 0;
  const n = source.length;
  let lastSigChar = '';
  let lastWord = '';

  while (i < n) {
    const ch = source[i]!;
    const next = i + 1 < n ? source[i + 1] : '';
    if (ch === '/' && next === '/') {
      out.push('  ');
      i += 2;
      while (i < n && source[i] !== '\n') {
        out.push(' ');
        i++;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out.push('  ');
      i += 2;
      while (i < n) {
        if (source[i] === '*' && source[i + 1] === '/') {
          out.push('  ');
          i += 2;
          break;
        }
        out.push(source[i] === '\n' ? '\n' : ' ');
        i++;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out.push(stripStrings ? ' ' : quote);
      i++;
      while (i < n) {
        const c = source[i]!;
        if (c === '\\' && i + 1 < n) {
          out.push(stripStrings ? '  ' : c + source[i + 1]!);
          i += 2;
          continue;
        }
        if (c === quote) {
          out.push(stripStrings ? ' ' : quote);
          i++;
          break;
        }
        out.push(c === '\n' ? '\n' : stripStrings ? ' ' : c);
        i++;
      }
      lastSigChar = quote;
      lastWord = '';
      continue;
    }
    if (
      ch === '/' &&
      (lastSigChar === '' || REGEX_PRECEDING_PUNCT.has(lastSigChar) || REGEX_PRECEDING_KEYWORDS.has(lastWord))
    ) {
      // 消费正则字面量（尊重转义与 [...] 字符类），防止 /"/ 把后续代码误吞成字符串。
      out.push(stripStrings ? ' ' : '/');
      i++;
      let inClass = false;
      while (i < n && source[i] !== '\n') {
        const c = source[i]!;
        if (c === '\\' && i + 1 < n && source[i + 1] !== '\n') {
          out.push(stripStrings ? '  ' : c + source[i + 1]!);
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          out.push(stripStrings ? ' ' : '/');
          i++;
          while (i < n && /[a-z]/i.test(source[i]!)) {
            out.push(stripStrings ? ' ' : source[i]!);
            i++;
          }
          break;
        }
        out.push(stripStrings ? ' ' : c);
        i++;
      }
      lastSigChar = '/';
      lastWord = '';
      continue;
    }

    out.push(ch);
    if (/[A-Za-z0-9_$]/.test(ch)) {
      lastWord = /[A-Za-z0-9_$]/.test(lastSigChar) ? lastWord + ch : ch;
      lastSigChar = ch;
    } else if (!/\s/.test(ch)) {
      lastSigChar = ch;
      lastWord = '';
    }
    i++;
  }
  return out.join('');
}

/** 按原位置屏蔽 HTML 注释（保留换行），防止注释内的 `<script>` 误触发检测。 */
export function maskHtmlComments(raw: string): string {
  return raw.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '));
}

export function lineAt(source: string, offset: number): number {
  let line = 1;
  const end = Math.min(offset, source.length);
  for (let i = 0; i < end; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

export function extractScripts(file: string, raw: string): ExtractedScript {
  const ext = path.extname(file).toLowerCase();
  const rawLines = raw.split('\n');
  if (ext !== '.html' && ext !== '.htm') {
    return { file, rawLines, codeWithStrings: stripJs(raw, false), codeOnly: stripJs(raw, true) };
  }
  const unCommented = maskHtmlComments(raw);
  const mask: string[] = unCommented.split('').map((c) => (c === '\n' ? '\n' : ' '));
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const m of unCommented.matchAll(scriptRe)) {
    const attrs = m[1] ?? '';
    const body = m[2] ?? '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const typeMatch = /\btype\s*=\s*['"]([^'"]+)['"]/i.exec(attrs);
    const kind = typeMatch ? typeMatch[1]!.trim().toLowerCase() : '';
    if (kind && kind !== 'module' && kind !== 'text/javascript' && kind !== 'application/javascript') continue;
    const openEnd = m.index! + m[0].indexOf('>') + 1;
    for (let i = 0; i < body.length; i++) mask[openEnd + i] = body[i]!;
  }
  const combined = mask.join('');
  return { file, rawLines, codeWithStrings: stripJs(combined, false), codeOnly: stripJs(combined, true) };
}

function isVendoredScript(relPath: string, content: string): boolean {
  const norm = relPath.replace(/\\/g, '/').toLowerCase();
  if (/(?:^|\/)(?:vendor|vendors|lib|libs|third_party|node_modules)\//.test(norm)) return true;
  if (/\.(?:min|bundle|umd)\.(?:m?js|cjs)$/.test(norm)) return true;
  const head = content.slice(0, 400);
  if (/^\/\*[\s\S]*?(?:MIT License|Apache License|Copyright \(c\)|@license)/i.test(head)) return true;
  return false;
}

function resolveLocalScriptRef(rootDir: string, fromFile: string, ref: string): string | null {
  const clean = ref.trim().split(/[?#]/)[0] ?? '';
  if (!clean || /^(?:https?:|data:|blob:|mailto:|\/\/)/i.test(clean)) return null;
  const abs = path.resolve(path.dirname(fromFile), clean);
  const rel = path.relative(rootDir, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const ext = path.extname(abs).toLowerCase();
  if (!['.js', '.mjs', '.cjs', '.ts'].includes(ext)) return null;
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  return abs;
}

/** 从单个 HTML 文件出发展开其同目录本地 `<script src>` 与 ES `import` 场景脚本（跳过第三方库）。 */
export function collectHtmlEntryFiles(htmlAbsPath: string): Array<{ file: string; content: string }> {
  const rootDir = path.dirname(htmlAbsPath);
  const seen = new Set<string>();
  const queue: string[] = [htmlAbsPath];
  const out: Array<{ file: string; content: string }> = [];

  while (queue.length > 0) {
    const abs = queue.shift()!;
    if (seen.has(abs)) continue;
    seen.add(abs);
    const rel = path.relative(rootDir, abs).split(path.sep).join('/');
    const content = fs.readFileSync(abs, 'utf8');
    const ext = path.extname(abs).toLowerCase();

    if (ext !== '.html' && ext !== '.htm' && isVendoredScript(rel, content)) continue;
    out.push({ file: rel, content });

    if (ext === '.html' || ext === '.htm') {
      const cleaned = maskHtmlComments(content);
      for (const m of cleaned.matchAll(/<script\b([^>]*)>/gi)) {
        const src = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(m[1] ?? '');
        const ref = src ? (src[1] ?? src[2] ?? src[3] ?? '') : '';
        const next = resolveLocalScriptRef(rootDir, abs, ref);
        if (next && !seen.has(next)) queue.push(next);
      }
      const inline = extractScripts(rel, content).codeWithStrings;
      for (const m of inline.matchAll(/\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g)) {
        const next = resolveLocalScriptRef(rootDir, abs, m[1] ?? '');
        if (next && !seen.has(next)) queue.push(next);
      }
    } else {
      const stripped = stripJs(content, false);
      for (const m of stripped.matchAll(/\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g)) {
        const next = resolveLocalScriptRef(rootDir, abs, m[1] ?? '');
        if (next && !seen.has(next)) queue.push(next);
      }
    }
  }
  return out;
}

export function isLineExempt(lines: string[], line: number): boolean {
  const text = lines[line - 1] ?? '';
  return text.includes(determinism.AllowMarker) || text.includes(SpatialLintIgnoreMarker);
}

export function snippetOf(lines: string[], line: number): string {
  const text = (lines[line - 1] ?? '').trim();
  return text.length > 120 ? text.slice(0, 120) + '…' : text;
}

export function parseNumericLiteral(expr: string): number | null {
  const clean = expr.trim();
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(clean) ? Number(clean) : null;
}

export function findBlockHasExit(code: string, braceStart: number): boolean {
  let depth = 0;
  let end = code.length;
  for (let i = braceStart; i < code.length; i++) {
    const c = code[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  return /\b(?:break|return|throw)\b/.test(code.slice(braceStart, end));
}

export function emptySpatialMetrics(): SpatialLintMetrics {
  return {
    primitive_count: 0,
    custom_geometry_count: 0,
    group_count: 0,
    material_variety: 0,
    light_count: 0,
    has_camera: false,
    has_ground_anchor: false,
    primitive_ratio: 0,
  };
}
