/**
 * Clean-room contracts for the optional `quickagent-lab/quick3d` pure-Rust CLI.
 *
 * Design attribution: quickagent-lab/quick3d (Apache-2.0). This module contains
 * zero upstream source; it only defines OnSet's detect/invoke bridge and the
 * 13 semantic face selectors the build command forwards.
 */

export const QUICK3D_ENV_VAR = 'ONSET_QUICK3D_BIN';
export const QUICK3D_REPOSITORY = 'https://github.com/quickagent-lab/quick3d';
export const QUICK3D_LICENSE = 'Apache-2.0';
export const QUICK3D_DEFAULT_PROBE_TIMEOUT_MS = 5_000;
export const QUICK3D_DEFAULT_BUILD_TIMEOUT_MS = 60_000;
export const QUICK3D_MIN_TIMEOUT_MS = 50;
export const QUICK3D_MAX_TIMEOUT_MS = 3_600_000;

/** Deterministic semantic face selectors forwarded to `quick3d build --selector`. */
export const QUICK3D_FACE_SELECTORS = [
  'top',
  'bottom',
  'front',
  'back',
  'left',
  'right',
  'outer_rim',
  'inner_rim',
  'sharp_edges',
  'flat_faces',
  'curved_faces',
  'interior',
  'exterior',
] as const;
export type Quick3dFaceSelector = (typeof QUICK3D_FACE_SELECTORS)[number];

export const QUICK3D_OUTPUT_EXTENSIONS = ['.glb', '.obj', '.exr'] as const;

export type Quick3dEnv = Record<string, string | undefined>;

export interface Quick3dExecOptions {
  env?: Quick3dEnv;
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxBuffer?: number;
}

export interface Quick3dExecResult {
  stdout: string;
  stderr: string;
  code?: number;
  timedOut?: boolean;
  error?: string;
}

export type Quick3dExecFn = (
  executable: string,
  args: readonly string[],
  options: Quick3dExecOptions,
) => Promise<Quick3dExecResult>;

/** Structured setup card returned when the optional `quick3d` binary is absent. */
export interface Quick3dSetupGuidance {
  present: false;
  license: typeof QUICK3D_LICENSE;
  repository: typeof QUICK3D_REPOSITORY;
  envVar: typeof QUICK3D_ENV_VAR;
  binary: 'quick3d';
  commands: ['check', 'build'];
  selectors: readonly Quick3dFaceSelector[];
  outputs: readonly ['.glb', '.obj', '.exr'];
  steps: string[];
}

export interface Quick3dBinaryCheck {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
}

export interface Quick3dProbeOptions {
  env?: Quick3dEnv;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  signal?: AbortSignal;
  execFileFn?: Quick3dExecFn;
  existsSyncFn?: (file: string) => boolean;
  /** When true (default), an installed binary is also invoked as `quick3d check`. */
  runCheck?: boolean;
}

export interface Quick3dProbeResult {
  ok: true;
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  source: 'env' | 'path' | null;
  installHint: string;
  /** Null once the binary is installed; the full setup card when it is absent. */
  setup: Quick3dSetupGuidance | null;
  selectors: readonly Quick3dFaceSelector[];
  binaryCheck: Quick3dBinaryCheck | null;
}

export interface Quick3dBuildOptions {
  inputPath: string;
  outGlbPath?: string;
  outObjPath?: string;
  outExrPath?: string;
  /** Omitted or empty selects all 13 selectors, in canonical order. */
  selectors?: readonly string[];
  /** Deterministic build seed forwarded as `--seed`. Default 1. */
  seed?: number;
  verifyDeterminism?: boolean;
  timeoutMs?: number;
  workDir?: string;
  env?: Quick3dEnv;
  platform?: NodeJS.Platform;
  binaryPath?: string;
  extraArgs?: readonly string[];
  signal?: AbortSignal;
  execFileFn?: Quick3dExecFn;
  existsSyncFn?: (file: string) => boolean;
}

export interface Quick3dBuildResult {
  ok: true;
  inputPath: string;
  glbPath?: string;
  objPath?: string;
  exrPath?: string;
  selectors: Quick3dFaceSelector[];
  seed: number;
  sha256: string;
  outputSha256: Record<string, string>;
  deterministicVerified: boolean;
  elapsedMs: number;
  binaryPath: string;
  version: string | null;
  warnings: string[];
}

export class Quick3dPathError extends Error {
  override name = 'Quick3dPathError';
}

export class Quick3dBuildError extends Error {
  override name = 'Quick3dBuildError';
  readonly code?: number;
  readonly setup?: Quick3dSetupGuidance;
  constructor(message: string, code?: number, setup?: Quick3dSetupGuidance) {
    super(message);
    this.code = code;
    this.setup = setup;
  }
}

export class Quick3dDeterminismError extends Quick3dBuildError {
  override name = 'Quick3dDeterminismError';
  readonly firstSha256: string;
  readonly secondSha256: string;
  readonly filePath: string;
  constructor(firstSha256: string, secondSha256: string, filePath: string) {
    super(
      `quick3d 确定性校验失败：两次构建的 SHA-256 不一致（first=${firstSha256}, second=${secondSha256}, file=${filePath}）`,
      1,
    );
    this.firstSha256 = firstSha256;
    this.secondSha256 = secondSha256;
    this.filePath = filePath;
  }
}

export function quick3dInstallHint(platform: NodeJS.Platform = process.platform): string {
  const os = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : 'Linux';
  return (
    `未检测到可选的 quick3d 纯 Rust CLI（${os}）。` +
    `请从 ${QUICK3D_REPOSITORY}（${QUICK3D_LICENSE}）安装预编译二进制，或运行 \`cargo install quick3d\`，` +
    `也可将 ${QUICK3D_ENV_VAR} 设为 quick3d 可执行文件的绝对路径。` +
    `未安装不影响 onset cad bvh-lint 与其他 OnSet 工作流。`
  );
}

export function quick3dSetupGuidance(platform: NodeJS.Platform = process.platform): Quick3dSetupGuidance {
  return {
    present: false,
    license: QUICK3D_LICENSE,
    repository: QUICK3D_REPOSITORY,
    envVar: QUICK3D_ENV_VAR,
    binary: 'quick3d',
    commands: ['check', 'build'],
    selectors: QUICK3D_FACE_SELECTORS,
    outputs: ['.glb', '.obj', '.exr'],
    steps: [
      quick3dInstallHint(platform),
      '安装后执行 `quick3d --version` 与 `quick3d check` 确认 CLI 可用。',
      '构建命令：quick3d build --input <mesh.obj|glb|gltf> --seed 1 --selector <name> --out-glb <out.glb> --out-obj <out.obj> --out-exr <out.exr>',
      `语义面选择器共 ${QUICK3D_FACE_SELECTORS.length} 个，按此顺序传递：${QUICK3D_FACE_SELECTORS.join(', ')}。`,
    ],
  };
}

const SELECTOR_SET = new Set<string>(QUICK3D_FACE_SELECTORS);

/** Canonical selector order. Empty input means all 13 selectors. */
export function normalizeFaceSelectors(input?: readonly string[]): Quick3dFaceSelector[] {
  if (!input || input.length === 0) return [...QUICK3D_FACE_SELECTORS];
  const wanted = new Set<string>();
  for (const raw of input) {
    for (const part of String(raw).split(',')) {
      const name = part.trim();
      if (name) wanted.add(name);
    }
  }
  if (wanted.size === 0) return [...QUICK3D_FACE_SELECTORS];
  const unknown = [...wanted].filter((name) => !SELECTOR_SET.has(name));
  if (unknown.length > 0) {
    throw new Quick3dBuildError(
      `未知 quick3d 语义面选择器：${unknown.join(', ')}。可选：${QUICK3D_FACE_SELECTORS.join(', ')}`,
    );
  }
  return QUICK3D_FACE_SELECTORS.filter((name) => wanted.has(name));
}
