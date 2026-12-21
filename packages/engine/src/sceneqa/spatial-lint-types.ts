/**
 * 免浏览器 3D 空间静态预检（spatial-lint）的类型定义与匹配正则常量。
 */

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
