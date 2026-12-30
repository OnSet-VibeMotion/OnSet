// Node preload hook (`--require`) injecting GPU Chrome flags and read-only shared mounts into HyperFrames CLI.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite } from '../fsutil';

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
    const hasBlockedReal = (p) => String(p).split(/[\\\\/]+/).some((seg) => seg !== '' && blockedRe.test(seg));
    const verifyBase = (baseRoot, relPath) => {
      if (!relPath || relPath.includes('\\0') || relPath.includes('\\\\') || unsafeSeg(relPath)) return null;
      const cand = path.resolve(baseRoot, relPath);
      if (!isInside(baseRoot, cand)) return null;
      const parts = path.relative(baseRoot, cand).split(path.sep).filter(Boolean);
      let walk = baseRoot;
      for (const part of parts.slice(0, -1)) {
        walk = path.join(walk, part);
        try {
          if (fs.lstatSync(walk).isSymbolicLink()) {
            const realWalk = fs.realpathSync(walk);
            if (hasBlockedReal(realWalk) || !inAny(realWalk)) return null;
          }
        } catch { return null; }
      }
      try {
        const real = fs.realpathSync(cand);
        if (hasBlockedReal(real) || !inAny(real) || !fs.statSync(real).isFile()) return null;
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
          if (hasBlockedReal(real) || !inAny(real) || !fs.statSync(real).isFile()) return { deny: true };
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
    const noSymlinkChain = (root, targetPath, opened) => {
      if (!isInside(root, targetPath)) return false;
      const parts = path.relative(root, targetPath).split(path.sep).filter(Boolean);
      if (parts.length === 0) return false;
      let walk = root;
      for (let i = 0; i < parts.length; i++) {
        walk = path.join(walk, parts[i]);
        let st;
        try { st = fs.lstatSync(walk, { bigint: true }); } catch { return false; }
        if (st.isSymbolicLink()) return false;
        if (i === parts.length - 1 && (!st.isFile() || st.dev !== opened.dev || st.ino !== opened.ino)) return false;
      }
      return true;
    };
    const serveTarget = (req, res, target) => {
      if (target.deny) { res.writeHead(404).end(); return true; }
      try {
        if (hasBlockedReal(target.real)) { res.writeHead(403).end(); return true; }
        const expected = fs.lstatSync(target.real, { bigint: true });
        if (expected.isSymbolicLink() || !expected.isFile()) { res.writeHead(403).end(); return true; }
        const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
        const fd = fs.openSync(target.real, openFlags);
        try {
          const opened = fs.fstatSync(fd, { bigint: true });
          if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino) {
            res.writeHead(403).end(); return true;
          }
          if (process.platform === 'linux') {
            const fdPath = fs.readlinkSync('/proc/self/fd/' + fd);
            if (fdPath.endsWith(' (deleted)') || hasBlockedReal(fdPath) || !inAny(fdPath)) {
              res.writeHead(403).end(); return true;
            }
          }
          if (!allowedRoots.some((root) => noSymlinkChain(root, target.real, opened))) {
            res.writeHead(403).end(); return true;
          }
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
      } catch (err) {
        const code = err && err.code;
        res.writeHead(code === 'ELOOP' || code === 'EACCES' || code === 'EPERM' ? 403 : 404).end();
        return true;
      }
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

let privateTempHookDir = '';

function writeHookIfChanged(file: string, mode: number): void {
  try {
    const st = fs.lstatSync(file);
    if (!st.isSymbolicLink() && st.isFile() && fs.readFileSync(file, 'utf8') === renderHookScript) return;
  } catch {
    // Missing or unreadable; replace atomically below.
  }
  atomicWrite(file, renderHookScript, mode);
}

function ensurePrivateTempHookPath(): string {
  if (privateTempHookDir !== '') {
    try {
      const st = fs.lstatSync(privateTempHookDir);
      const uidOk = typeof process.getuid !== 'function' || st.uid === process.getuid();
      const modeOk = process.platform === 'win32' || (st.mode & 0o077) === 0;
      if (!st.isSymbolicLink() && st.isDirectory() && uidOk && modeOk) {
        return path.join(privateTempHookDir, renderHookFileName);
      }
    } catch {
      // Recreate below if removed.
    }
    privateTempHookDir = '';
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-render-hook-'));
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Best-effort on Windows filesystems.
  }
  privateTempHookDir = dir;
  return path.join(dir, renderHookFileName);
}

/** Write the preload hook into `dir`, falling back to a private 0700 temp directory when `dir` is not writable. */
export function writeRenderHook(dir: string): string {
  const primary = path.join(dir, renderHookFileName);
  try {
    fs.mkdirSync(dir, { recursive: true });
    writeHookIfChanged(primary, 0o644);
    return primary;
  } catch {
    const fallback = ensurePrivateTempHookPath();
    atomicWrite(fallback, renderHookScript, 0o600);
    return fallback;
  }
}
