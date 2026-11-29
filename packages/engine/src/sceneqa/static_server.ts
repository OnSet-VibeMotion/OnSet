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
      const pool = path.join(dir, '.onset', 'resources');
      try {
        return fs.realpathSync(pool);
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
  let pathname: string;
  try {
    pathname = decodeURIComponent(urlPath.split(/[?#]/)[0] ?? '/');
  } catch {
    return null;
  }
  if (pathname.includes('\0') || pathname.includes('\\')) return null;
  const cleaned = path.posix.normalize('/' + pathname).slice(1);
  if (cleaned === '' || cleaned === '..' || cleaned.startsWith('../')) return null;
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
  const allowed = isInside(realRoot, resolved) || (poolDir !== '' && isInside(poolDir, resolved));
  if (!allowed) return null;
  try {
    return fs.statSync(resolved).isFile() ? resolved : null;
  } catch {
    return null;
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
    const target = resolveServedFile(realRoot, poolDir, req.url ?? '/');
    if (!target) {
      res.writeHead(404).end();
      return;
    }
    const ext = path.extname(target).toLowerCase();
    const contentType = mimeTypes[ext] ?? 'application/octet-stream';
    const body = fs.readFileSync(target);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') res.end();
    else res.end(body);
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
