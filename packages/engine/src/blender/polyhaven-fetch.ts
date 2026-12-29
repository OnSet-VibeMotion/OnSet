/**
 * Bounded fetch lifecycle, streaming size enforcement, and cross-process manifest locking
 * for the Poly Haven CC0 client.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { abortReason } from '../procgroup';
import {
  assertAllowedPolyHavenUrl,
  DefaultPolyHavenMaxBytes,
  DefaultPolyHavenTimeoutMs,
  PolyHavenUserAgent,
  type SearchPolyHavenOptions,
} from './polyhaven-types';

const MaxRedirects = 3;
const ManifestLockStaleMs = 60_000;
const ManifestLockWaitMs = 15_000;

export type FetchLifecycleOptions = Pick<SearchPolyHavenOptions, 'fetchFn' | 'timeoutMs' | 'userAgent' | 'signal'>;

function toAbortError(signal: AbortSignal): Error {
  return abortReason(signal);
}

/** Race a promise against signal abort, cancelling response body if provided. */
export async function raceAbort<T>(promise: Promise<T>, signal: AbortSignal, onCancel?: () => void): Promise<T> {
  if (signal.aborted) {
    onCancel?.();
    throw toAbortError(signal);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      onCancel?.();
      reject(toAbortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function cancelBodyQuietly(response: Response, reason?: unknown): void {
  try {
    void response.body?.cancel(reason).catch(() => {});
  } catch {
    // Ignore locked/already-closed streams during cleanup.
  }
}

/**
 * Perform an allowlisted GET and execute `consume` (including full response body read)
 * inside the SAME timeout + AbortSignal lifecycle before clearing timers/listeners.
 */
export async function withAllowedResponse<T>(
  rawUrl: string,
  accept: string,
  opts: FetchLifecycleOptions,
  consume: (ctx: { response: Response; finalUrl: string; signal: AbortSignal }) => Promise<T>,
): Promise<T> {
  const impl = opts.fetchFn ?? ((input, init) => fetch(input, init));
  const ms = opts.timeoutMs ?? DefaultPolyHavenTimeoutMs;
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(opts.signal?.reason);
  if (opts.signal?.aborted) ctrl.abort(opts.signal.reason);
  else opts.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(new Error(`Poly Haven request timed out after ${ms}ms`)), ms);
  try {
    let url = assertAllowedPolyHavenUrl(rawUrl).toString();
    for (let i = 0; i <= MaxRedirects; i++) {
      if (ctrl.signal.aborted) throw toAbortError(ctrl.signal);
      const response = await raceAbort(
        impl(url, {
          method: 'GET',
          redirect: 'manual',
          signal: ctrl.signal,
          headers: { 'User-Agent': opts.userAgent ?? PolyHavenUserAgent, Accept: accept },
        }),
        ctrl.signal,
      );
      if (response.url) assertAllowedPolyHavenUrl(response.url);
      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location');
        cancelBodyQuietly(response);
        if (!loc || i === MaxRedirects) throw new Error(`Invalid or excessive Poly Haven redirect: ${url}`);
        url = assertAllowedPolyHavenUrl(new URL(loc, url).toString()).toString();
        continue;
      }
      if (!response.ok) {
        cancelBodyQuietly(response);
        throw new Error(`Poly Haven HTTP ${response.status} for ${url}`);
      }
      const finalUrl = response.url || url;
      try {
        return await consume({ response, finalUrl, signal: ctrl.signal });
      } catch (err) {
        cancelBodyQuietly(response, err);
        throw err;
      }
    }
    throw new Error(`Poly Haven redirect limit exceeded: ${rawUrl}`);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

/** Read and parse a JSON body using the bounded cancellable stream reader. */
export async function readJsonBounded(
  response: Response,
  signal: AbortSignal,
  finalUrl = response.url || 'polyhaven-json',
  maxBytes = DefaultPolyHavenMaxBytes,
): Promise<unknown> {
  const bytes = await readBytesBounded(response, maxBytes, signal, finalUrl);
  return JSON.parse(new TextDecoder().decode(bytes));
}

/**
 * Stream response bytes chunk-by-chunk, cancelling immediately if declared Content-Length
 * or cumulative received bytes exceed `maxBytes`, or if `signal` aborts/times out.
 */
export async function readBytesBounded(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
  finalUrl: string,
): Promise<Uint8Array> {
  const clRaw = response.headers.get('content-length')?.trim();
  if (clRaw && /^\d+$/.test(clRaw)) {
    const declared = Number(clRaw);
    if (Number.isFinite(declared) && declared > maxBytes) {
      cancelBodyQuietly(response);
      throw new Error(`Poly Haven download exceeds maxBytes: ${finalUrl}`);
    }
  }
  if (!response.body) {
    const buf = new Uint8Array(await raceAbort(response.arrayBuffer(), signal));
    if (buf.byteLength > maxBytes) throw new Error(`Poly Haven download exceeds maxBytes: ${finalUrl}`);
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const cancelReader = () => {
    try {
      void reader.cancel(signal.reason).catch(() => {});
    } catch {
      // Ignore already closed readers.
    }
  };
  try {
    for (;;) {
      const { done, value } = await raceAbort(reader.read(), signal, cancelReader);
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Poly Haven download exceeds maxBytes: ${finalUrl}`);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Reader already detached or cancelled.
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export function assertNotSymlink(file: string, label: string): void {
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())
    throw new Error(`${label} cannot be a symlink: ${file}`);
}

export function assertNoSymlinkAncestors(rootDir: string, targetPath: string): void {
  const rel = path.relative(rootDir, targetPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Poly Haven path escaped cacheDir: ${targetPath}`);
  let current = rootDir;
  for (const seg of rel.split(path.sep).filter(Boolean)) {
    current = path.join(current, seg);
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) {
      throw new Error(`Poly Haven cache entry cannot traverse symlink: ${current}`);
    }
  }
}

/**
 * Acquire a cross-process atomic lockfile (`wx` exclusive create with owner token)
 * so concurrent CLI/engine writers safely read-merge-write `manifest.json`.
 */
export async function withManifestLock<T>(
  lockPath: string,
  signal: AbortSignal | undefined,
  fn: () => T | Promise<T>,
): Promise<T> {
  const token = `${process.pid}:${crypto.randomUUID()}\n`;
  const deadline = Date.now() + ManifestLockWaitMs;
  for (;;) {
    if (fs.existsSync(lockPath) && fs.lstatSync(lockPath).isSymbolicLink()) {
      throw new Error(`manifest lock cannot be a symlink: ${lockPath}`);
    }
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try {
        fs.writeSync(fd, token);
      } finally {
        fs.closeSync(fd);
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    try {
      if (Date.now() - fs.statSync(lockPath).mtimeMs > ManifestLockStaleMs) {
        fs.rmSync(lockPath, { force: true });
        continue;
      }
    } catch {
      continue;
    }
    if (signal?.aborted) throw toAbortError(signal);
    if (Date.now() > deadline) throw new Error(`Timed out acquiring Poly Haven manifest lock: ${lockPath}`);
    try {
      await delay(20, undefined, { signal });
    } catch {
      throw toAbortError(signal!);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      if (fs.existsSync(lockPath) && fs.readFileSync(lockPath, 'utf8') === token) {
        fs.rmSync(lockPath, { force: true });
      }
    } catch {
      // Lock file already removed by stale recovery.
    }
  }
}
