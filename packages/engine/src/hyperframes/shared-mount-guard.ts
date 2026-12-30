// Path boundary, blocked-segment, and fd-bound TOCTOU verification helpers for shared asset mounts.
import fs from 'node:fs';
import path from 'node:path';

export const BLOCKED_SEGMENT_RE = /^(?:\.env(?:$|\.)|\.git$)/i;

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

export function isInsideAny(roots: readonly string[], candidate: string): boolean {
  return roots.some((root) => isInside(root, candidate));
}

export function hasUnsafeSegment(rawPath: string): boolean {
  return rawPath.split('/').some((seg) => seg === '..' || BLOCKED_SEGMENT_RE.test(seg));
}

/** Reject any path whose resolved directory or file segments include `.git`, `.env`, or `.env.*`. */
export function hasBlockedRealSegment(realPath: string): boolean {
  return realPath.split(/[\\/]+/).some((seg) => seg !== '' && BLOCKED_SEGMENT_RE.test(seg));
}

export function verifyInsideRoots(baseRoot: string, relPath: string, allowedRoots: readonly string[]): string | null {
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
        if (hasBlockedRealSegment(realWalk) || !isInsideAny(allowedRoots, realWalk)) return null;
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
  if (hasBlockedRealSegment(real)) return null;
  if (!isInsideAny(allowedRoots, real)) return null;
  try {
    return fs.statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

function verifyNoSymlinkChain(root: string, targetPath: string, opened: fs.BigIntStats): boolean {
  if (!isInside(root, targetPath)) return false;
  const parts = path.relative(root, targetPath).split(path.sep).filter(Boolean);
  if (parts.length === 0) return false;
  let walk = root;
  for (let i = 0; i < parts.length; i++) {
    walk = path.join(walk, parts[i]!);
    let st: fs.BigIntStats;
    try {
      st = fs.lstatSync(walk, { bigint: true });
    } catch {
      return false;
    }
    if (st.isSymbolicLink()) return false;
    if (i === parts.length - 1 && (!st.isFile() || st.dev !== opened.dev || st.ino !== opened.ino)) return false;
  }
  return true;
}

/**
 * Open and read a resolved asset while binding boundary validation directly to the open fd:
 * - Uses `lstatSync` + `O_NOFOLLOW` so leaf symlink swaps fail immediately with `ELOOP`/`EACCES`.
 * - Verifies `fd` identity (`dev`/`ino`) and all directory segments against `allowedRoots`.
 * - On Linux, resolves `/proc/self/fd/<fd>` directly from the kernel to defeat directory-swap races.
 */
export function readFileWithinRoots(realPath: string, allowedRoots: readonly string[]): Buffer {
  if (hasBlockedRealSegment(realPath)) {
    throw Object.assign(new Error('blocked sensitive path segment'), { code: 'EACCES' });
  }
  const expected = fs.lstatSync(realPath, { bigint: true });
  if (expected.isSymbolicLink() || !expected.isFile()) {
    throw Object.assign(new Error('not a regular non-symlink file'), { code: 'EACCES' });
  }
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(realPath, openFlags);
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino) {
      throw Object.assign(new Error('file identity changed during open'), { code: 'EACCES' });
    }
    if (process.platform === 'linux') {
      const fdPath = fs.readlinkSync(`/proc/self/fd/${fd}`);
      if (fdPath.endsWith(' (deleted)') || hasBlockedRealSegment(fdPath) || !isInsideAny(allowedRoots, fdPath)) {
        throw Object.assign(new Error('opened fd escaped allowed roots'), { code: 'EACCES' });
      }
    }
    if (!allowedRoots.some((root) => verifyNoSymlinkChain(root, realPath, opened))) {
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
