// Node preload hook (`--require`) injecting GPU Chrome flags and read-only shared mounts into HyperFrames CLI.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const renderHookFileName = 'onset-render-hook.cjs';

/**
 * Pure CommonJS preload script loaded with `node --require` before HyperFrames starts.
 * - Rewrites Chrome headless launch flags when `ONSET_HYPERFRAMES_GPU_BACKEND` is set.
 * - Serves `/hf-ext/`, `/_shared/`, `/hf-shared/`, top-level mount aliases, and allowed
 *   scene symlinks from read-only mounted roots when `ONSET_HYPERFRAMES_SHARED_MOUNTS` is set.
 */
export const renderHookScript = `'use strict';
const cp = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');

let patched = false;
const gpuBackend = process.env.ONSET_HYPERFRAMES_GPU_BACKEND || '';
const gpuArgsRaw = process.env.ONSET_HYPERFRAMES_CHROME_GPU_ARGS || '';
const sharedMountsRaw = process.env.ONSET_HYPERFRAMES_SHARED_MOUNTS || '';

if (gpuBackend && gpuArgsRaw) {
  let targetGpuArgs = [];
  try {
    const parsed = JSON.parse(gpuArgsRaw);
    if (Array.isArray(parsed)) targetGpuArgs = parsed.filter((x) => typeof x === 'string');
  } catch { targetGpuArgs = []; }
  const browserRe = /(?:chrome|chromium|headless-shell|msedge|onset-browser)/i;
  const exactStrip = new Set([
    '--disable-gpu', '--disable-gpu-compositing', '--disable-software-rasterizer',
    '--enable-unsafe-swiftshader', '--enable-gpu-rasterization', '--disable-gpu-watchdog',
  ]);
  const norm = (p) => { const r = path.resolve(String(p)); return process.platform === 'win32' ? r.toLowerCase() : r; };
  const knownBrowsers = new Set(
    [process.env.HYPERFRAMES_BROWSER_PATH, process.env.ONSET_BOOT_BROWSER].filter(Boolean).map(norm),
  );
  const isBrowserCall = (file, args, options) => {
    if (typeof file !== 'string' || file === '') return false;
    if (args.length === 1 && args[0] === '--version') return false;
    if (options && options.env && options.env.ONSET_BROWSER_MODE === '1') return true;
    if (knownBrowsers.has(norm(file))) return true;
    return browserRe.test(path.basename(file));
  };
  const rewriteArgs = (existing) => {
    const out = [];
    let featureIdx = -1;
    const features = [];
    for (const arg of existing) {
      if (exactStrip.has(arg) || arg.startsWith('--use-gl=') || arg.startsWith('--use-angle=') || arg.startsWith('--use-vulkan=')) continue;
      if (arg.startsWith('--enable-features=')) {
        for (const item of arg.slice('--enable-features='.length).split(',').map((s) => s.trim()).filter(Boolean)) {
          if (gpuBackend === 'off' && item === 'Vulkan') continue;
          if (!features.includes(item)) features.push(item);
        }
        if (featureIdx < 0) { featureIdx = out.length; out.push(''); }
        continue;
      }
      out.push(arg);
    }
    if (featureIdx >= 0) {
      if (gpuBackend === 'vulkan' && !features.includes('Vulkan')) features.push('Vulkan');
      if (features.length > 0) out[featureIdx] = '--enable-features=' + features.join(',');
      else out.splice(featureIdx, 1);
    }
    const seen = new Set(out);
    for (const flag of targetGpuArgs) {
      if (flag === '--enable-features=Vulkan' && featureIdx >= 0) continue;
      if (!seen.has(flag)) { seen.add(flag); out.push(flag); }
    }
    return out;
  };
  const origSpawn = cp.spawn;
  cp.spawn = function spawn(file, maybeArgs, maybeOptions) {
    if (Array.isArray(maybeArgs) && isBrowserCall(file, maybeArgs, maybeOptions)) {
      return origSpawn.call(this, file, rewriteArgs(maybeArgs), maybeOptions);
    }
    return origSpawn.apply(this, arguments);
  };
  for (const name of ['spawnSync', 'execFile', 'execFileSync']) {
    const orig = cp[name];
    cp[name] = function (file) {
      const rest = Array.prototype.slice.call(arguments, 1);
      if (Array.isArray(rest[0])) {
        const opts = rest.length > 1 && rest[1] && typeof rest[1] === 'object' ? rest[1] : undefined;
        if (isBrowserCall(file, rest[0], opts)) {
          return orig.call(this, file, rewriteArgs(rest[0]), ...rest.slice(1));
        }
      }
      return orig.apply(this, arguments);
    };
  }
  patched = true;
}

if (sharedMountsRaw) {
  let mountCfg = null;
  try {
    const parsed = JSON.parse(sharedMountsRaw);
    if (parsed && typeof parsed.realSceneRoot === 'string' && Array.isArray(parsed.mounts)) mountCfg = parsed;
  } catch { mountCfg = null; }
  if (mountCfg && (mountCfg.mounts.length > 0 || mountCfg.poolDir)) {
    const blockedRe = /^(?:\\.env(?:$|\\.)|\\.git$)/i;
    const mime = {
      '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
      '.cjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
      '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
      '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
      '.hdr': 'application/octet-stream', '.bin': 'application/octet-stream',
      '.glsl': 'text/plain; charset=utf-8', '.vert': 'text/plain; charset=utf-8', '.frag': 'text/plain; charset=utf-8',
    };
    const isInside = (root, candidate) => {
      const rel = path.relative(root, candidate);
      return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
    };
    const allowedRoots = [mountCfg.realSceneRoot, ...mountCfg.mounts.map((m) => m.realPath)];
    if (mountCfg.poolDir) allowedRoots.push(mountCfg.poolDir);
    const inAny = (target) => allowedRoots.some((r) => isInside(r, target));
    const unsafeSeg = (s) => s.split('/').some((seg) => seg === '..' || blockedRe.test(seg));
    const verifyBase = (baseRoot, relPath) => {
      if (!relPath || relPath.includes('\\0') || relPath.includes('\\\\') || unsafeSeg(relPath)) return null;
      const cand = path.resolve(baseRoot, relPath);
      if (!isInside(baseRoot, cand)) return null;
      const parts = path.relative(baseRoot, cand).split(path.sep).filter(Boolean);
      let walk = baseRoot;
      for (const part of parts.slice(0, -1)) {
        walk = path.join(walk, part);
        try { if (fs.lstatSync(walk).isSymbolicLink() && !inAny(fs.realpathSync(walk))) return null; } catch { return null; }
      }
      try {
        const real = fs.realpathSync(cand);
        if (blockedRe.test(path.basename(real)) || !inAny(real) || !fs.statSync(real).isFile()) return null;
        return real;
      } catch { return null; }
    };
    const hasSymlinkAlong = (baseRoot, relPath) => {
      const cand = path.resolve(baseRoot, relPath);
      if (!isInside(baseRoot, cand)) return false;
      const parts = path.relative(baseRoot, cand).split(path.sep).filter(Boolean);
      let walk = baseRoot;
      for (const part of parts) {
        walk = path.join(walk, part);
        try {
          if (fs.lstatSync(walk).isSymbolicLink()) return true;
        } catch { return false; }
      }
      return false;
    };
    const resolveReq = (urlPath) => {
      const raw = String(urlPath || '/').split(/[?#]/)[0] || '/';
      if (raw.includes('\\0') || raw.includes('\\\\') || unsafeSeg(raw)) return { deny: true };
      let decoded;
      try { decoded = decodeURIComponent(raw); } catch { return { deny: true }; }
      if (decoded.includes('\\0') || decoded.includes('\\\\') || unsafeSeg(decoded)) return { deny: true };
      const stripped = decoded.replace(/^\\/+/, '');
      if (!stripped) return null;
      if (stripped.startsWith('hf-ext/')) {
        const rest = stripped.slice('hf-ext/'.length);
        if (!rest || unsafeSeg(rest)) return { deny: true };
        const abs = process.platform === 'win32' && /^[A-Za-z]\\//.test(rest) ? rest[0] + ':/' + rest.slice(2) : '/' + rest.replace(/^\\/+/, '');
        try {
          const real = fs.realpathSync(abs);
          if (blockedRe.test(path.basename(real)) || !inAny(real) || !fs.statSync(real).isFile()) return { deny: true };
          return { real, requestPath: rest };
        } catch { return { deny: true }; }
      }
      const slash = stripped.indexOf('/');
      if (slash > 0) {
        const first = stripped.slice(0, slash);
        const rest = stripped.slice(slash + 1);
        if (first === '_shared' || first === 'hf-shared') {
          const inner = rest.indexOf('/');
          if (inner <= 0) return { deny: true };
          const mount = mountCfg.mounts.find((m) => m.name === rest.slice(0, inner));
          if (!mount) return { deny: true };
          const rel = rest.slice(inner + 1);
          const real = verifyBase(mount.realPath, rel);
          return real ? { real, requestPath: rel } : { deny: true };
        }
      }
      const sceneCand = path.resolve(mountCfg.realSceneRoot, stripped);
      if (hasSymlinkAlong(mountCfg.realSceneRoot, stripped)) {
        const real = verifyBase(mountCfg.realSceneRoot, stripped);
        return real ? { real, requestPath: stripped } : { deny: true };
      }
      try {
        if (fs.statSync(sceneCand).isFile()) return null;
      } catch { /* fall through to shared mount alias lookup */ }
      if (slash > 0) {
        const first = stripped.slice(0, slash);
        const rest = stripped.slice(slash + 1);
        const mount = mountCfg.mounts.find((m) => m.name === first);
        if (mount) {
          const real = verifyBase(mount.realPath, rest);
          return real ? { real, requestPath: rest } : { deny: true };
        }
      }
      return null;
    };
    const serveTarget = (req, res, target) => {
      if (target.deny) { res.writeHead(404).end(); return true; }
      try {
        const expected = fs.statSync(target.real, { bigint: true });
        if (!expected.isFile()) { res.writeHead(404).end(); return true; }
        const fd = fs.openSync(target.real, fs.constants.O_RDONLY);
        try {
          const opened = fs.fstatSync(fd, { bigint: true });
          if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino) {
            res.writeHead(403).end(); return true;
          }
          if (!inAny(fs.realpathSync(target.real))) { res.writeHead(403).end(); return true; }
          const body = fs.readFileSync(fd);
          const ext = path.extname(target.requestPath).toLowerCase();
          res.writeHead(200, {
            'Content-Type': mime[ext] || 'application/octet-stream',
            'Content-Length': String(body.length),
            'Cache-Control': 'no-store',
          });
          if (req.method === 'HEAD') res.end(); else res.end(body);
          return true;
        } finally { fs.closeSync(fd); }
      } catch { res.writeHead(404).end(); return true; }
    };
    const origCreateServer = http.createServer;
    http.createServer = function createServer() {
      const server = origCreateServer.apply(this, arguments);
      const origEmit = server.emit;
      server.emit = function emit(event, req, res) {
        if (event === 'request' && req && res && (req.method === 'GET' || req.method === 'HEAD')) {
          const target = resolveReq(req.url);
          if (target) { serveTarget(req, res, target); return true; }
        }
        return origEmit.apply(this, arguments);
      };
      return server;
    };
    patched = true;
  }
}

if (patched) syncBuiltinESMExports();
`;

function writeIfChanged(file: string, body: string): void {
  let existing = '';
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch {
    existing = '';
  }
  if (existing === body) return;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, body, { mode: 0o644 });
  fs.renameSync(tmp, file);
}

/** Write the preload hook into `dir` (falling back to `os.tmpdir()` if `dir` is not writable). */
export function writeRenderHook(dir: string): string {
  const candidates = [path.join(dir, renderHookFileName), path.join(os.tmpdir(), renderHookFileName)];
  let lastErr: unknown;
  for (const file of candidates) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeIfChanged(file, renderHookScript);
      return file;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
