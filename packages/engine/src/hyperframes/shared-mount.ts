// Read-only project shared asset mount resolver and loopback static server with strict traversal/symlink guards.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

/** JSON-serialized `SharedMountConfig` passed to the HyperFrames preload hook (`render-hook.ts`). */
export const SharedMountsEnv = 'ONSET_HYPERFRAMES_SHARED_MOUNTS';

export interface SharedMount {
  /** URL mount alias under `/<name>/`, `/_shared/<name>/`, or `/hf-shared/<name>/`. */
  name: string;
  /** Canonical realpath of the mounted read-only directory. */
  realPath: string;
  /** Whether the mount came from explicit `--shared-dir` or project-root auto-detection. */
  source: 'explicit' | 'auto';
}

export interface SharedMountConfig {
  realSceneRoot: string;
  projectRoot: string;
  poolDir: string;
  mounts: SharedMount[];
}

export interface ResolvedMountedAsset {
  requestPath: string;
  realPath: string;
  mountSource: 'hf-ext' | 'shared' | 'scene';
}

export interface ResolveSharedMountsOptions {
  sharedDirs?: readonly string[];
  autoDetect?: boolean;
  cwd?: string;
}

export interface SharedAssetServer {
  readonly baseUrl: string;
  readonly config: SharedMountConfig;
  close(): Promise<void>;
}

const MOUNT_NAME_RE = /^[A-Za-z0-9._-]+$/;
const BLOCKED_SEGMENT_RE = /^(?:\.env(?:$|\.)|\.git$)/i;
const WINDOWS_DRIVE_PREFIX_RE = /^[A-Za-z]:[\\/]/;
const EXPLICIT_ALIAS_RE = /^([A-Za-z0-9._-]+)=(.+)$/;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.hdr': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.glsl': 'text/plain; charset=utf-8',
  '.vert': 'text/plain; charset=utf-8',
  '.frag': 'text/plain; charset=utf-8',
};

/** Return true when `candidate` is equal to or strictly inside `root` (path-segment safe). */
export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function isInsideAny(roots: readonly string[], candidate: string): boolean {
  return roots.some((root) => isInside(root, candidate));
}

function allowedRootsOf(config: SharedMountConfig): string[] {
  const roots = [config.realSceneRoot, ...config.mounts.map((m) => m.realPath)];
  if (config.poolDir !== '') roots.push(config.poolDir);
  return roots;
}

/** Find the enclosing OnSet project root for a scene directory (walks up at most 8 levels). */
export function findProjectRootForMount(realSceneDir: string): string {
  let dir = realSceneDir;
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'onset.conf')) || fs.existsSync(path.join(dir, 'onset.flow.json'))) {
      try {
        const realProject = fs.realpathSync(dir);
        return realSceneDir !== realProject && isInside(realProject, realSceneDir) ? realProject : '';
      } catch {
        return '';
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return '';
}

function findPoolDir(realProject: string): string {
  if (realProject === '') return '';
  try {
    const dotOnset = path.join(realProject, '.onset');
    const poolPath = path.join(dotOnset, 'resources');
    if (fs.lstatSync(dotOnset).isSymbolicLink() || fs.lstatSync(poolPath).isSymbolicLink()) return '';
    const realPool = fs.realpathSync(poolPath);
    return realPool !== realProject && isInside(realProject, realPool) ? realPool : '';
  } catch {
    return '';
  }
}

/** Parse `<path>` or `<alias>=<path>` without confusing Windows drive prefixes (`C:\...`). */
export function parseSharedDirSpec(raw: string): { name?: string; dirPath: string } {
  const trimmed = raw.trim();
  if (trimmed === '') throw new Error('--shared-dir path must not be empty');
  if (trimmed.startsWith('/') || WINDOWS_DRIVE_PREFIX_RE.test(trimmed)) {
    return { dirPath: trimmed };
  }
  const match = EXPLICIT_ALIAS_RE.exec(trimmed);
  if (match && !WINDOWS_DRIVE_PREFIX_RE.test(trimmed)) {
    return { name: match[1], dirPath: match[2]!.trim() };
  }
  return { dirPath: trimmed };
}

/** Resolve explicit `--shared-dir` mounts and auto-detected project-root `shared/`, `vendor/`, and `.onset/resources`. */
export function resolveSharedMounts(sceneDir: string, options: ResolveSharedMountsOptions = {}): SharedMountConfig {
  const realSceneRoot = fs.realpathSync(sceneDir);
  const cwd = options.cwd ?? process.cwd();
  const byName = new Map<string, SharedMount>();

  for (const rawSpec of options.sharedDirs ?? []) {
    const parsed = parseSharedDirSpec(rawSpec);
    const resolved = path.resolve(cwd, parsed.dirPath);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new Error(`--shared-dir does not exist: ${rawSpec}`);
    }
    if (!stat.isDirectory()) throw new Error(`--shared-dir is not a directory: ${rawSpec}`);
    const realPath = fs.realpathSync(resolved);
    const name = parsed.name ?? path.basename(realPath);
    if (!MOUNT_NAME_RE.test(name) || name === '.' || name === '..') {
      throw new Error(`Invalid shared mount name "${name}" for ${rawSpec}`);
    }
    const existing = byName.get(name);
    if (existing && existing.realPath !== realPath) {
      throw new Error(`Conflicting --shared-dir mount name "${name}": ${existing.realPath} vs ${realPath}`);
    }
    byName.set(name, { name, realPath, source: 'explicit' });
  }

  const projectRoot = options.autoDetect === false ? '' : findProjectRootForMount(realSceneRoot);
  let poolDir = '';
  if (projectRoot !== '') {
    poolDir = findPoolDir(projectRoot);
    for (const candidateName of ['shared', 'vendor']) {
      if (byName.has(candidateName)) continue;
      const candidatePath = path.join(projectRoot, candidateName);
      try {
        if (!fs.statSync(candidatePath).isDirectory()) continue;
        const realDir = fs.realpathSync(candidatePath);
        if (!isInside(projectRoot, realDir)) continue;
        byName.set(candidateName, { name: candidateName, realPath: realDir, source: 'auto' });
      } catch {
        // Optional directory absent or unreadable.
      }
    }
  }

  return {
    realSceneRoot,
    projectRoot,
    poolDir,
    mounts: [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  };
}

function hasUnsafeSegment(rawPath: string): boolean {
  const parts = rawPath.split('/');
  return parts.some((seg) => seg === '..' || BLOCKED_SEGMENT_RE.test(seg));
}

function verifyInsideRoots(baseRoot: string, relPath: string, allowedRoots: readonly string[]): string | null {
  if (relPath === '' || relPath.includes('\0') || relPath.includes('\\') || hasUnsafeSegment(relPath)) return null;
  const candidate = path.resolve(baseRoot, relPath);
  if (!isInside(baseRoot, candidate)) return null;
  const relParts = path.relative(baseRoot, candidate).split(path.sep).filter(Boolean);
  let walk = baseRoot;
  for (const part of relParts.slice(0, -1)) {
    walk = path.join(walk, part);
    try {
      if (fs.lstatSync(walk).isSymbolicLink()) {
        const realWalk = fs.realpathSync(walk);
        if (!isInsideAny(allowedRoots, realWalk)) return null;
      }
    } catch {
      return null;
    }
  }
  let real: string;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  if (BLOCKED_SEGMENT_RE.test(path.basename(real))) return null;
  if (!isInsideAny(allowedRoots, real)) return null;
  try {
    return fs.statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

function resolveHfExt(rest: string, allowedRoots: readonly string[]): ResolvedMountedAsset | null {
  if (rest === '' || rest.includes('\0') || rest.includes('\\') || hasUnsafeSegment(rest)) return null;
  const absCandidate =
    process.platform === 'win32' && /^[A-Za-z]\//.test(rest)
      ? `${rest[0]}:/${rest.slice(2)}`
      : '/' + rest.replace(/^\/+/, '');
  let real: string;
  try {
    real = fs.realpathSync(absCandidate);
  } catch {
    return null;
  }
  if (BLOCKED_SEGMENT_RE.test(path.basename(real))) return null;
  if (!isInsideAny(allowedRoots, real)) return null;
  try {
    return fs.statSync(real).isFile() ? { requestPath: rest, realPath: real, mountSource: 'hf-ext' } : null;
  } catch {
    return null;
  }
}

/** Resolve a request URL path against scene root, mounted read-only shared roots, and `.onset/resources`. */
export function resolveMountedAsset(config: SharedMountConfig, urlPath: string): ResolvedMountedAsset | null {
  const rawPathname = urlPath.split(/[?#]/)[0] ?? '/';
  if (rawPathname.includes('\0') || rawPathname.includes('\\') || hasUnsafeSegment(rawPathname)) return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  if (pathname.includes('\0') || pathname.includes('\\') || hasUnsafeSegment(pathname)) return null;
  const stripped = pathname.replace(/^\/+/, '');
  if (stripped === '') return null;
  const allowedRoots = allowedRootsOf(config);

  if (stripped.startsWith('hf-ext/')) {
    return resolveHfExt(stripped.slice('hf-ext/'.length), allowedRoots);
  }

  const slash = stripped.indexOf('/');
  if (slash > 0) {
    const first = stripped.slice(0, slash);
    const rest = stripped.slice(slash + 1);
    if (first === '_shared' || first === 'hf-shared') {
      const innerSlash = rest.indexOf('/');
      if (innerSlash <= 0) return null;
      const mountName = rest.slice(0, innerSlash);
      const rel = rest.slice(innerSlash + 1);
      const mount = config.mounts.find((m) => m.name === mountName);
      if (!mount) return null;
      const real = verifyInsideRoots(mount.realPath, rel, allowedRoots);
      return real ? { requestPath: rel, realPath: real, mountSource: 'shared' } : null;
    }
  }

  const sceneReal = verifyInsideRoots(config.realSceneRoot, stripped, allowedRoots);
  if (sceneReal) return { requestPath: stripped, realPath: sceneReal, mountSource: 'scene' };

  if (slash > 0) {
    const first = stripped.slice(0, slash);
    const rest = stripped.slice(slash + 1);
    const mount = config.mounts.find((m) => m.name === first);
    if (mount) {
      const real = verifyInsideRoots(mount.realPath, rest, allowedRoots);
      return real ? { requestPath: rest, realPath: real, mountSource: 'shared' } : null;
    }
  }
  return null;
}

/** TOCTOU-safe read: verify file identity on open fd and confirm realpath stays within allowed roots. */
export function readVerifiedMountedFile(config: SharedMountConfig, target: ResolvedMountedAsset): Buffer {
  const allowedRoots = allowedRootsOf(config);
  const expected = fs.statSync(target.realPath, { bigint: true });
  if (!expected.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'ENOENT' });
  const fd = fs.openSync(target.realPath, fs.constants.O_RDONLY);
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino) {
      throw Object.assign(new Error('file identity changed during open'), { code: 'EACCES' });
    }
    const rechecked = fs.realpathSync(target.realPath);
    if (!isInsideAny(allowedRoots, rechecked)) {
      throw Object.assign(new Error('file escaped allowed roots'), { code: 'EACCES' });
    }
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function mountedMimeType(requestPath: string): string {
  return MIME_TYPES[path.extname(requestPath).toLowerCase()] ?? 'application/octet-stream';
}

/** Start a loopback-only read-only HTTP server exposing scene files and mounted shared roots. */
export async function startSharedAssetServer(
  sceneDir: string,
  options: ResolveSharedMountsOptions = {},
): Promise<SharedAssetServer> {
  const config = resolveSharedMounts(sceneDir, options);
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    const target = resolveMountedAsset(config, req.url ?? '/');
    if (!target) {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = readVerifiedMountedFile(config, target);
      res.writeHead(200, {
        'Content-Type': mountedMimeType(target.requestPath),
        'Content-Length': String(body.length),
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') res.end();
      else res.end(body);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      const status = code === 'EACCES' || code === 'EPERM' ? 403 : code === 'ENOENT' ? 404 : 500;
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : `asset read error (${code ?? 'IO'})`);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Shared asset server failed to bind loopback port');
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    config,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
