/**
 * 免浏览器 3D 空间静态预检（spatial-lint）的类型定义、脚本提取与词法剥离工具。
 */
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

/** 剥离 JS 注释并保留换行以维持精确行号；可选同时清空字符串内容。 */
export function stripJs(source: string, stripStrings: boolean): string {
  const out: string[] = [];
  let i = 0;
  const n = source.length;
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
      continue;
    }
    out.push(ch);
    i++;
  }
  return out.join('');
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
  const mask: string[] = raw.split('').map((c) => (c === '\n' ? '\n' : ' '));
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const m of raw.matchAll(scriptRe)) {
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
