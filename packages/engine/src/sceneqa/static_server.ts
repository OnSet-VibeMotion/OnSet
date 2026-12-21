// 仅监听 127.0.0.1 随机端口的镜头只读静态服务，严格防目录逃逸并兼容项目 .onset/resources 共享软链池。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const mimeTypes: Record<string, string> = {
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
};

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

function findResourcesPool(realSceneDir: string): string {
  let dir = realSceneDir;
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'onset.conf'))) {
      try {
        const realProject = fs.realpathSync(dir);
        const dotOnset = path.join(realProject, '.onset');
        const poolPath = path.join(dotOnset, 'resources');
        if (fs.lstatSync(dotOnset).isSymbolicLink() || fs.lstatSync(poolPath).isSymbolicLink()) return '';
        const realPool = fs.realpathSync(poolPath);
        return realPool !== realProject && isInside(realProject, realPool) ? realPool : '';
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

export interface StaticSceneServer {
  readonly baseUrl: string;
  close(): Promise<void>;
}

/**
 * 解析请求路径对应的本地文件，严格防目录逃逸与未受管符号链接越界。
 * 允许项目内 .onset/resources 共享内容池的相对软链接。
 */
export function resolveServedFile(realRoot: string, poolDir: string, urlPath: string): string | null {
  const resolved = resolveServedTarget(realRoot, poolDir, urlPath);
  return resolved ? resolved.realPath : null;
}

interface ResolvedTarget {
  /** 已规范化的相对请求路径（用于决定 MIME 扩展名，避免无扩展名的内容池文件丢掉 .js 类型）。 */
  requestPath: string;
  /** 通过根目录边界与父目录防逃逸校验后的真实文件路径。 */
  realPath: string;
}

function isBlockedEnvSegment(segment: string): boolean {
  return /^\.env($|\.)/i.test(segment);
}

function resolveServedTarget(realRoot: string, poolDir: string, urlPath: string): ResolvedTarget | null {
  let pathname: string;
  try {
    pathname = decodeURIComponent(urlPath.split(/[?#]/)[0] ?? '/');
  } catch {
    return null;
  }
  if (pathname.includes('\0') || pathname.includes('\\')) return null;
  const cleaned = path.posix.normalize('/' + pathname).slice(1);
  if (cleaned === '' || cleaned === '..' || cleaned.startsWith('../')) return null;
  if (cleaned.split('/').some(isBlockedEnvSegment)) return null;
  const candidate = path.resolve(realRoot, cleaned);
  if (!isInside(realRoot, candidate)) return null;
  // 中间目录段不得经符号链接逃出镜头目录。
  let walk = realRoot;
  const parts = path.relative(realRoot, candidate).split(path.sep);
  for (const part of parts.slice(0, -1)) {
    walk = path.join(walk, part);
    try {
      if (fs.lstatSync(walk).isSymbolicLink()) return null;
    } catch {
      return null;
    }
  }
  let resolved: string;
  try {
    resolved = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  if (isBlockedEnvSegment(path.basename(resolved))) return null;
  const allowed = isInside(realRoot, resolved) || (poolDir !== '' && isInside(poolDir, resolved));
  if (!allowed) return null;
  try {
    return fs.statSync(resolved).isFile() ? { requestPath: cleaned, realPath: resolved } : null;
  } catch {
    return null;
  }
}

/** 打开已授权文件、在同一句柄上复核常规文件身份并读出字节，消除校验后二次按路径打开。 */
function readVerifiedFile(realRoot: string, poolDir: string, target: ResolvedTarget): Buffer {
  const expected = fs.statSync(target.realPath, { bigint: true });
  if (!expected.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'ENOENT' });
  const fd = fs.openSync(target.realPath, fs.constants.O_RDONLY);
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino) {
      throw Object.assign(new Error('file identity changed during open'), { code: 'EACCES' });
    }
    const rechecked = fs.realpathSync(target.realPath);
    if (!isInside(realRoot, rechecked) && !(poolDir !== '' && isInside(poolDir, rechecked))) {
      throw Object.assign(new Error('file escaped allowed roots'), { code: 'EACCES' });
    }
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** 启动仅监听 127.0.0.1 随机端口的只读静态服务。 */
export async function startSceneStaticServer(sceneDir: string): Promise<StaticSceneServer> {
  const realRoot = fs.realpathSync(sceneDir);
  const poolDir = findResourcesPool(realRoot);
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    const target = resolveServedTarget(realRoot, poolDir, req.url ?? '/');
    if (!target) {
      res.writeHead(404).end();
      return;
    }
    const ext = path.extname(target.requestPath).toLowerCase();
    const contentType = mimeTypes[ext] ?? 'application/octet-stream';
    try {
      const body = readVerifiedFile(realRoot, poolDir, target);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': String(body.length),
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') res.end();
      else res.end(body);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      const status = code === 'EACCES' || code === 'EPERM' ? 403 : code === 'ENOENT' ? 404 : 500;
      const message = err instanceof Error ? err.message : String(err);
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : `static read error (${code ?? 'IO'}): ${message}`);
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
    throw new Error('静态预览服务未能绑定本地端口');
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
